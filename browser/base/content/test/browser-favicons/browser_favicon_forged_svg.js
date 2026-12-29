/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

// Test that a tab only gets a raster image that is labelled as SVG as its icon
// if the content process has decoded it, so that the parent process doesn't.

const PAGE =
  "https://example.com/browser/browser/base/content/test/browser-favicons/blank.html";
const PREFIX = "data:image/svg+xml;base64,";
const SVG =
  PREFIX + btoa(`<svg xmlns="http://www.w3.org/2000/svg" fill="green"/>`);
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

add_task(async function test_raster_image_labelled_as_svg() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.chrome.guess_favicon", false]],
  });

  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    let sendIcon = iconURL =>
      SpecialPowers.spawn(browser, [iconURL], async url => {
        let actor = content.windowGlobalChild.getActor("LinkHandler");
        actor.sendAsyncMessage("Link:SetIcon", {
          originalURL: url,
          iconURL: url,
          canStoreIcon: false,
          beforePageShow: true,
          isRichIcon: false,
          isTabIcon: true,
        });
      });

    await sendIcon(SVG);
    await TestUtils.waitForCondition(() => browser.mIconURL == SVG);
    ok(true, "The tab has an SVG icon");

    // Spaces are ignored when a data: URL is loaded.
    for (let forged of [PREFIX + PNG, PREFIX + "%20" + PNG]) {
      await sendIcon(forged);
      is(browser.mIconURL, SVG, "The tab keeps its icon");
    }
  });
});

add_task(async function test_server_labels_raster_image_as_svg() {
  let html = `<link rel="icon" href="${PREFIX + PNG}">`;
  await BrowserTestUtils.withNewTab(
    "https://example.com/document-builder.sjs?html=" + encodeURIComponent(html),
    async browser => {
      await TestUtils.waitForCondition(() => browser.mIconURL);
      Assert.stringMatches(
        browser.mIconURL,
        /^data:image\/png;/,
        "The tab has the decoded icon"
      );
    }
  );
});
