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

const { Subprocess } = ChromeUtils.importESModule(
  "resource://gre/modules/Subprocess.sys.mjs"
);

async function saveToFullDisk(start, path = "/dev/full", flags = 0) {
  let file = await IOUtils.getFile(path);
  let wbp = Cc[
    "@mozilla.org/embedding/browser/nsWebBrowserPersist;1"
  ].createInstance(Ci.nsIWebBrowserPersist);
  wbp.persistFlags =
    Ci.nsIWebBrowserPersist.PERSIST_FLAGS_REPLACE_EXISTING_FILES | flags;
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

function startPersistence(browser) {
  return new Promise((resolve, reject) => {
    browser.frameLoader.startPersistence(null, {
      onDocumentReady: resolve,
      onError: reject,
    });
  });
}

add_task(async function test_document() {
  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    let doc = await startPersistence(browser);
    await saveToFullDisk((wbp, file) =>
      wbp.saveDocument(doc, file, null, null, 0, 0)
    );
  });
});

add_task(async function test_resource() {
  let dir = PathUtils.join(PathUtils.tempDir, "persist_full_disk");
  registerCleanupFunction(() => IOUtils.remove(dir, { recursive: true }));
  let page = PathUtils.join(dir, "page.html");
  let files = await IOUtils.getDirectory(dir, "page_files");
  await IOUtils.writeUTF8(page, "old page");
  let ln = await Subprocess.call({
    command: await Subprocess.pathSearch("ln"),
    arguments: ["-s", "/dev/full", PathUtils.join(files.path, "dummy.png")],
  });
  Assert.equal((await ln.wait()).exitCode, 0, "Made the link");

  await BrowserTestUtils.withNewTab(TEST_URL, async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      let image = content.document.createElement("img");
      image.src = "dummy.png";
      content.document.body.append(image);
    });
    let doc = await startPersistence(browser);
    await saveToFullDisk(
      (wbp, file) => wbp.saveDocument(doc, file, files, null, 0, 0),
      page,
      Ci.nsIWebBrowserPersist.PERSIST_FLAGS_DONT_CHANGE_FILENAMES
    );
  });
  Assert.equal(
    await IOUtils.readUTF8(page),
    "old page",
    "The old page isn't replaced if an image can't be saved"
  );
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
