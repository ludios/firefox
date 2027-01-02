/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The saved files are smaller than the buffer that they are written through, so
// the error only occurs when they are closed.

const TEST_URL =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "dummy.html";

async function saveToFullDisk(start) {
  let file = await IOUtils.getFile("/dev/full");
  let wbp = Cc[
    "@mozilla.org/embedding/browser/nsWebBrowserPersist;1"
  ].createInstance(Ci.nsIWebBrowserPersist);
  wbp.persistFlags =
    Ci.nsIWebBrowserPersist.PERSIST_FLAGS_REPLACE_EXISTING_FILES;
  let status = await new Promise(resolve => {
    wbp.progressListener = {
      QueryInterface: ChromeUtils.generateQI(["nsIWebProgressListener"]),
      onProgressChange() {},
      onLocationChange() {},
      onStatusChange() {},
      onSecurityChange() {},
      onContentBlockingEvent() {},
      onStateChange(_wp, request, state, aStatus) {
        // There is no request when everything is finished.
        if (!request && state & Ci.nsIWebProgressListener.STATE_STOP) {
          resolve(aStatus);
        }
      },
    };
    start(wbp, file);
  });
  Assert.equal(status, Cr.NS_ERROR_FILE_NO_DEVICE_SPACE, "The save failed");
  Assert.equal(wbp.result, status, "The result is the error");
}

add_task(async function test_document() {
  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    let doc = await new Promise((resolve, reject) => {
      browser.frameLoader.startPersistence(null, {
        onDocumentReady: resolve,
        onError: reject,
      });
    });
    await saveToFullDisk((wbp, file) =>
      wbp.saveDocument(doc, file, null, null, 0, 0)
    );
  });
});

add_task(async function test_uri() {
  await saveToFullDisk((wbp, file) =>
    wbp.saveURI(
      Services.io.newURI(TEST_URL),
      Services.scriptSecurityManager.getSystemPrincipal(),
      0,
      null,
      null,
      null,
      null,
      file,
      Ci.nsIContentPolicy.TYPE_SAVEAS_DOWNLOAD,
      false
    )
  );
});
