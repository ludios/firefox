/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Sends the messages that a compromised content process could send.

const PAGE = "https://example.com/document-builder.sjs?html=";
const FORM =
  "<form><input id=name autocomplete=name><input id=email autocomplete=email>" +
  "<input id=city autocomplete=address-level2></form>";

function getActor(browser) {
  return browser.browsingContext.currentWindowGlobal.getActor("FormAutofill");
}

function getFieldDetails(browser) {
  return [...getActor(browser).sectionsByRootId.values()]
    .flat()
    .flatMap(section => section.fieldDetails);
}

add_task(async function test_refill_needs_a_fill() {
  await BrowserTestUtils.withNewTab(
    PAGE + encodeURIComponent(FORM),
    async browser => {
      await focusAndWaitForFieldsIdentified(browser, "#name");
      const { elementId } = getFieldDetails(browser)[0];

      await SpecialPowers.spawn(browser, [elementId], async id => {
        const actor = content.windowGlobalChild.getActor("FormAutofill");
        await actor.sendQuery("FormAutofill:FieldsUpdatedDuringAutofill", {
          elementId: id,
          profile: { name: "Mallory", email: "mallory@example.com" },
        });
        await new Promise(resolve => content.setTimeout(resolve, 500));
        Assert.equal(
          content.document.getElementById("name").value,
          "",
          "a frame that wasn't filled can't fill the form"
        );
      });
    }
  );
});

add_task(async function test_fields_of_another_tab() {
  await BrowserTestUtils.withNewTab(
    PAGE + encodeURIComponent(FORM),
    async victim => {
      await focusAndWaitForFieldsIdentified(victim, "#name");
      const fields = getFieldDetails(victim);
      Assert.equal(fields.length, 3, "the form has three fields");

      await BrowserTestUtils.withNewTab(
        PAGE + encodeURIComponent("<p>No form"),
        async browser => {
          const sendFields = details =>
            SpecialPowers.spawn(browser, [details], async data => {
              await content.windowGlobalChild
                .getActor("FormAutofill")
                .sendQuery("FormAutofill:OnFieldsDetected", data);
            });

          await sendFields(fields);
          Assert.deepEqual(
            getFieldDetails(browser),
            [],
            "the fields of another tab are ignored"
          );

          const { id } = browser.browsingContext;
          await sendFields(
            fields.map(field => ({ ...field, browsingContextId: id }))
          );
          Assert.equal(
            getFieldDetails(browser).length,
            3,
            "its own fields are not"
          );
        }
      );
    }
  );
});
