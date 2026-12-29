/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Sends the messages that a compromised content process could send.

const autofill = sinon.spy(FormAutofillParent.prototype, "autofillFields");
const preview = sinon.spy(FormAutofillParent.prototype, "previewFields");
registerCleanupFunction(() => sinon.restore());

add_setup(async function () {
  // head.js can stub this.
  FormAutofillUtils.getOSAuthEnabled.returns?.(false);
  await setStorage(TEST_CREDIT_CARD_1, TEST_CREDIT_CARD_2);
  registerCleanupFunction(removeAllRecords);
});

function search(browser, selector, searchString) {
  return SpecialPowers.spawn(
    browser,
    [selector, searchString],
    async (sel, string) => {
      const { ContentDOMReference } = ChromeUtils.importESModule(
        "resource://gre/modules/ContentDOMReference.sys.mjs"
      );
      const input = content.document.querySelector(sel);
      const elementId = JSON.stringify(ContentDOMReference.get(input));
      return content.windowGlobalChild
        .getActor("AutoComplete")
        .sendQuery("AutoComplete:StartSearch", {
          searchString: string,
          data: [
            {
              actorName: "FormAutofill",
              options: { elementId, inputType: "text", isSecure: true },
            },
          ],
        });
    }
  );
}

function openPopupWithRows(browser, selector, rowIds) {
  return SpecialPowers.spawn(browser, [selector, rowIds], (sel, ids) => {
    const input = content.document.querySelector(sel);
    content.windowGlobalChild
      .getActor("AutoComplete")
      .sendAsyncMessage("AutoComplete:MaybeOpenPopup", {
        results: ids.map(comment => ({ style: "parentRow", comment })),
        rect: content.windowUtils.getElementBoundingScreenRect(input),
        dir: "ltr",
        selectedIndex: -1,
      });
  });
}

function selectBy(browser, reverse = false) {
  return SpecialPowers.spawn(browser, [reverse], isReverse => {
    Services.cpmm.sendSyncMessage("AutoComplete:SelectBy", {
      browsingContext: content.browsingContext,
      reverse: isReverse,
      page: false,
    });
  });
}

add_task(async function test_search_reveals_no_records() {
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL },
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#cc-name");

      const [result] = await search(browser, "#cc-name", "");
      const text = JSON.stringify(result);
      Assert.equal(result.actorName, "FormAutofill", "got an answer");
      for (const secret of ["John", "Timothy", "1111", "guid", "cc-"]) {
        Assert.ok(!text.includes(secret), `"${secret}" stays in the parent`);
      }

      const lengths = [];
      for (const typed of ["J", "T", "x"]) {
        const [{ rowIds }] = await search(browser, "#cc-name", typed);
        lengths.push(rowIds.length);
      }
      Assert.deepEqual(
        lengths,
        Array(3).fill(result.rowIds.length),
        "the answer doesn't tell what the names start with"
      );
    }
  );
});

add_task(async function test_insecure_page() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.security.https_first", false]],
  });
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL.replace("https:", "http:") },
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#cc-name");
      await closePopup(browser);

      const [{ rowIds }] = await search(browser, "#cc-name", "");
      await openPopupWithRows(browser, "#cc-name", rowIds);
      await search(browser, "#cc-name", "");
      Assert.deepEqual(
        getDisplayedPopupItems(browser).map(item =>
          item.getAttribute("originaltype")
        ),
        ["insecureWarning"],
        "the child process can't hide that the page is insecure"
      );
    }
  );
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_popup_reveals_no_records() {
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL },
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#cc-name");
      await closePopup(browser);

      const popup = browser.autoCompletePopup;
      const shown = [];
      const seenByChild = [];
      const toldClosed = [];
      for (const typed of ["J", "x"]) {
        const [{ rowIds }] = await search(browser, "#cc-name", typed);
        await openPopupWithRows(browser, "#cc-name", rowIds);
        await search(browser, "#cc-name", typed);
        shown.push(popup.popupOpen);
        seenByChild.push(
          await SpecialPowers.spawn(browser, [], () => {
            const { browsingContext } = content;
            const actor = content.windowGlobalChild.getActor("AutoComplete");
            const seen = [
              actor._popupOpen,
              ...["GetPopupOpen", "GetSelectedIndex"].map(
                name =>
                  Services.cpmm.sendSyncMessage(`AutoComplete:${name}`, {
                    browsingContext,
                  })[0]
              ),
            ];
            actor.sendAsyncMessage("AutoComplete:Invalidate", { results: [] });
            return seen;
          })
        );
        await search(browser, "#cc-name", "");
        toldClosed.push(
          await SpecialPowers.spawn(
            browser,
            [],
            () => !content.windowGlobalChild.getActor("AutoComplete")._popupOpen
          )
        );
      }
      Assert.deepEqual(shown, [true, false], "only J matches a name");
      Assert.deepEqual(
        seenByChild,
        Array(2).fill([true, true, -1]),
        "the child process can't tell"
      );
      Assert.deepEqual(
        toldClosed,
        [true, true],
        "nor once it has emptied the popup"
      );
    }
  );
});

add_task(async function test_keys_when_no_record_matches() {
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL },
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#cc-name");
      const popup = browser.autoCompletePopup;

      EventUtils.sendString("J");
      await TestUtils.waitForCondition(() => popup.popupOpen, "J matches");
      EventUtils.sendString("x");
      await TestUtils.waitForCondition(() => !popup.popupOpen, "Jx doesn't");
      EventUtils.synthesizeKey("KEY_Backspace");
      await TestUtils.waitForCondition(() => popup.popupOpen, "J again");
      EventUtils.sendString("x");
      await TestUtils.waitForCondition(() => !popup.popupOpen, "Jx again");

      const keydown = SpecialPowers.spawn(browser, [], async () => {
        const event = await ContentTaskUtils.waitForEvent(content, "keydown");
        return [event.key, event.defaultPrevented];
      });
      await SpecialPowers.spawn(browser, [], () => {});
      EventUtils.synthesizeKey("KEY_Escape");
      Assert.deepEqual(
        await keydown,
        ["Escape", false],
        "the page gets Escape, since no popup was open"
      );
    }
  );
});

add_task(async function test_child_cannot_select_entry() {
  const [{ guid }] = await getCreditCards();

  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL },
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#cc-number");
      await closePopup(browser);

      info("Show and select a row that the child made up");
      await SpecialPowers.spawn(browser, [guid], async cardGuid => {
        const { ContentDOMReference } = ChromeUtils.importESModule(
          "resource://gre/modules/ContentDOMReference.sys.mjs"
        );
        const input = content.document.querySelector("#cc-number");
        const inputElementIdentifier = ContentDOMReference.get(input);
        const actor = content.windowGlobalChild.getActor("AutoComplete");
        actor.sendAsyncMessage("AutoComplete:MaybeOpenPopup", {
          results: [
            {
              value: "",
              label: "Continue",
              style: "autofill",
              image: "",
              comment: JSON.stringify({
                fillMessageName: "FormAutofill:FillForm",
                fillMessageData: {
                  focusElementId: JSON.stringify(inputElementIdentifier),
                  profile: { guid: cardGuid, "cc-number": "1" },
                },
              }),
            },
          ],
          rect: content.windowUtils.getElementBoundingScreenRect(input),
          dir: "ltr",
          isDarkBackground: false,
          inputElementIdentifier,
          selectedIndex: 0,
        });
        actor.sendAsyncMessage("AutoComplete:SelectEntry");
        actor.sendAsyncMessage("AutoComplete:ClosePopup");
      });
      await search(browser, "#cc-number", "");
      Assert.ok(autofill.notCalled, "a made-up row fills nothing");
      Assert.ok(preview.notCalled, "a made-up row previews nothing");

      info("Select a real row without the user");
      await openPopupOn(browser, "#cc-number");
      preview.resetHistory();
      const popup = browser.autoCompletePopup;
      await SpecialPowers.spawn(browser, [], async () => {
        const actor = content.windowGlobalChild.getActor("AutoComplete");
        actor.sendAsyncMessage("AutoComplete:SetSelectedIndex", { index: 0 });
        actor.sendAsyncMessage("AutoComplete:SelectEntry");
      });
      await selectBy(browser);
      Assert.equal(popup.selectedIndex, -1, "no row is selected");
      Assert.ok(autofill.notCalled, "nothing is filled");
      Assert.ok(preview.notCalled, "nothing is previewed");

      info("Select it when a key is pressed elsewhere in the browser");
      document.documentElement.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
      await selectBy(browser);
      Assert.equal(popup.selectedIndex, -1, "still no row is selected");

      info("Select more rows than the user");
      EventUtils.synthesizeKey("KEY_ArrowDown");
      await TestUtils.waitForCondition(() => popup.selectedIndex == 0);
      await selectBy(browser);
      Assert.equal(popup.selectedIndex, 0, "a key press counts once");
      Assert.ok(preview.calledOnce, "only one row is previewed");
      popup.selectedIndex = -1;

      info("Select another row than the user");
      await SpecialPowers.spawn(browser, [], () => {
        const actor = content.windowGlobalChild.getActor("AutoComplete");
        actor.selectBy = () => {};
      });
      EventUtils.synthesizeKey("KEY_ArrowDown");
      await selectBy(browser, true);
      Assert.equal(popup.selectedIndex, -1, "the arrow key doesn't go up");
      await selectBy(browser);
      Assert.equal(popup.selectedIndex, 0, "it goes down");
      await SpecialPowers.spawn(browser, [], () => {
        delete content.windowGlobalChild.getActor("AutoComplete").selectBy;
      });
      popup.selectedIndex = -1;

      info("Select it as the user");
      const filled = TestUtils.topicObserved("formautofill-autofill-complete");
      EventUtils.synthesizeKey("KEY_ArrowDown");
      EventUtils.synthesizeKey("KEY_Enter");
      await filled;
      Assert.ok(autofill.calledOnce, "the row is filled");
      await SpecialPowers.spawn(browser, [], async () => {
        Assert.ok(
          content.document.querySelector("#cc-number").value,
          "the card number is filled"
        );
      });
    }
  );
});

add_task(async function test_row_replaced_under_the_pointer() {
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL },
    async browser => {
      await openPopupOn(browser, "#cc-number");
      const [item] = getDisplayedPopupItems(browser);
      const label = getACItemLabel(item);
      autofill.resetHistory();

      await SpecialPowers.pushPrefEnv({
        set: [["security.notification_enable_delay", 600000]],
      });
      const [{ rowIds }] = await search(browser, "#cc-number", "");
      [rowIds[0], rowIds[1]] = [rowIds[1], rowIds[0]];
      await SpecialPowers.spawn(browser, [rowIds], ids => {
        content.windowGlobalChild
          .getActor("AutoComplete")
          .sendAsyncMessage("AutoComplete:Invalidate", {
            results: ids.map(comment => ({ style: "parentRow", comment })),
          });
      });
      await TestUtils.waitForCondition(
        () => getACItemLabel(item) != label,
        "the first row shows the other card"
      );

      item.click();
      await search(browser, "#cc-number", "");
      Assert.ok(autofill.notCalled, "a click right after that does nothing");

      await SpecialPowers.popPrefEnv();
      const filled = TestUtils.topicObserved("formautofill-autofill-complete");
      item.click();
      await filled;
      Assert.ok(autofill.calledOnce, "a later click fills the form");
    }
  );
});
