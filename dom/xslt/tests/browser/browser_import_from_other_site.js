/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

// The imported sheet is loaded for the principal of the importing one, whose
// site has no page in the process.
add_task(async function test_import_in_sheet_of_other_site() {
  await BrowserTestUtils.withNewTab(
    "https://example.com/browser/dom/xslt/tests/browser/file_import.xml",
    browser =>
      SpecialPowers.spawn(browser, [], () => {
        is(
          content.document.documentElement.textContent,
          "transformed",
          "The template of the imported sheet is used"
        );
      })
  );
});
