/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PAGE_URL = "https://example.com/document-builder.sjs?html=page";
const PDF_URL =
  "https://example.com/browser/toolkit/components/pdfjs/test/file_pdfjs_test.pdf";

const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);

function sendForgedMessages(browser, blobUrl, originalUrl) {
  return SpecialPowers.spawn(
    browser,
    [blobUrl, originalUrl],
    async (url, original) => {
      let actor = content.windowGlobalChild.getActor("PdfJs");
      actor.sendAsyncMessage("PDFJS:Parent:saveURL", {
        blobUrl: url,
        originalUrl: original,
        filename: "test.pdf",
        isModified: true,
      });
      return actor.sendQuery("PDFJS:Parent:handleSignature", { action: "get" });
    }
  );
}

add_task(async function test_forged_messages() {
  let saveURL = sinon.stub(window, "saveURL");
  registerCleanupFunction(() => saveURL.restore());

  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    let signatures = await sendForgedMessages(
      browser,
      "blob:null/1",
      "file:///home/test.pdf"
    );
    is(signatures, undefined, "A page doesn't get the signatures");
    ok(saveURL.notCalled, "A page can't save a URL");

    await waitForPdfJS(browser, PDF_URL + "#page=1");
    signatures = await sendForgedMessages(
      browser,
      "file:///home/other.pdf",
      "file:///home/test.pdf"
    );
    Assert.deepEqual(signatures, [], "The viewer gets the signatures");
    ok(saveURL.calledOnce, "The viewer can save its document");
    is(saveURL.lastCall.args[0], PDF_URL, "Only the document is saved");
    is(saveURL.lastCall.args[1], PDF_URL, "The document is the source");
    is(saveURL.lastCall.args.at(-1), false, "Its directory isn't looked up");

    await sendForgedMessages(browser, "blob:null/1", "file:///home/test.pdf");
    is(saveURL.lastCall.args[0], "blob:null/1", "The viewer can save a blob");
    is(saveURL.lastCall.args[1], PDF_URL, "The document is the source");

    await sendForgedMessages(browser, "blob:null/1", "blob:null/1");
    is(saveURL.lastCall.args[1], "blob:null/1", "An attachment has no source");

    await waitForPdfJSClose(browser);
  });
});
