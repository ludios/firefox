/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { FormHistory } = ChromeUtils.importESModule(
  "resource://gre/modules/FormHistory.sys.mjs"
);

const FIELDNAME = "searchbar-history";
const SEARCH = "a private search";
const PLANTED = "planted by a page";

// SQLite removes a leading byte-order mark from the text that it is given, and
// swaps the bytes of the rest if the mark is U+FFFE.
const SWAPPED_FIELDNAME = Array.from(FIELDNAME, c =>
  String.fromCharCode(c.charCodeAt(0) << 8)
).join("");
const FIELDNAMES_FROM_CONTENT = [
  FIELDNAME,
  "\uFEFF" + FIELDNAME,
  "\uFFFE" + SWAPPED_FIELDNAME,
];

async function getSearches() {
  const entries = await FormHistory.search(["value"], { fieldname: FIELDNAME });
  return entries.map(entry => entry.value);
}

add_task(async function test_content_cannot_use_searchbar_history() {
  await FormHistory.update([
    { op: "remove" },
    { op: "add", fieldname: FIELDNAME, value: SEARCH },
  ]);
  registerCleanupFunction(() => FormHistory.update({ op: "remove" }));

  await BrowserTestUtils.withNewTab("https://example.com/", async browser => {
    for (const fieldname of FIELDNAMES_FROM_CONTENT) {
      info(`Trying ${escape(fieldname)}`);

      const { formHistoryEntries } = await SpecialPowers.spawn(
        browser,
        [fieldname],
        name =>
          content.windowGlobalChild
            .getActor("FormHistory")
            .sendQuery("FormHistory:AutoCompleteSearchAsync", {
              searchString: "",
              params: { fieldname: name },
            })
      );
      Assert.deepEqual(formHistoryEntries, [], "Content reads no searches");

      await SpecialPowers.spawn(
        browser,
        [fieldname, PLANTED, SEARCH],
        async (name, planted, search) => {
          const actor = content.windowGlobalChild.getActor("FormHistory");
          actor.sendAsyncMessage("FormHistory:RemoveEntry", {
            inputName: name,
            value: search,
          });
          actor.sendAsyncMessage("FormHistory:FormSubmitEntries", [
            { name, value: planted },
            { name: "other", value: name },
          ]);
        }
      );
      await TestUtils.waitForCondition(
        () => FormHistory.count({ fieldname: "other", value: fieldname }),
        "Waiting for the messages from content to be handled"
      );
      Assert.deepEqual(
        await getSearches(),
        [SEARCH],
        "Content neither adds nor removes searches"
      );
    }
  });
});
