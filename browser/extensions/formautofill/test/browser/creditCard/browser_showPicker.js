/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_setup(async function () {
  // head.js can stub this.
  FormAutofillUtils.getOSAuthEnabled.returns?.(false);
  await setStorage(TEST_CREDIT_CARD_1, TEST_CREDIT_CARD_2);
  registerCleanupFunction(removeAllRecords);
});

add_task(async function test_first_row_with_the_keyboard() {
  await BrowserTestUtils.withNewTab(
    { gBrowser, url: CREDITCARD_FORM_URL },
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#cc-exp-month");
      await closePopup(browser);

      await runAndWaitForAutocompletePopupOpen(browser, () =>
        SpecialPowers.spawn(browser, [], () => {
          const doc = content.document;
          const datalist = doc.createElement("datalist");
          datalist.id = "cards";
          doc.body.append(datalist);
          const input = doc.querySelector("#cc-number");
          input.setAttribute("list", "cards");

          doc.notifyUserGestureActivation();
          input.showPicker();
          Assert.notEqual(doc.activeElement, input, "the field has no focus");
        })
      );

      const popup = browser.autoCompletePopup;
      Assert.equal(popup.selectedIndex, -1, "no saved card is preselected");
      EventUtils.synthesizeKey("KEY_ArrowDown");
      await TestUtils.waitForCondition(
        () => popup.selectedIndex == 0,
        "the first arrow key selects the first card"
      );

      const filled = TestUtils.topicObserved("formautofill-autofill-complete");
      EventUtils.synthesizeKey("KEY_Enter");
      await filled;
      await SpecialPowers.spawn(browser, [], () => {
        Assert.ok(
          content.document.querySelector("#cc-number").value,
          "the card number is filled"
        );
      });
    }
  );
});
