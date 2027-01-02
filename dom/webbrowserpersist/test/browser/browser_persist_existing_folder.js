/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Saves complete pages like Save Page As does, at a place where the user
// already has a page with this name and other files in its "_files" folder.
// Those have to survive, whatever becomes of the save.

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

const PAGE = `<!DOCTYPE html><title>Page</title>
  <link rel="stylesheet" href="style.css">
  <iframe src="frame.html"></iframe>
  <img src="held.png">`;
const FRAME = `<!DOCTYPE html><img src="frame.png">`;

let pageUrl;
// While this is set, the image of the page is given to it instead of answered.
let onHeldResponse = null;

add_setup(async function () {
  let server = new HttpServer();
  let serve = (path, type, body) =>
    server.registerPathHandler(path, (request, response) => {
      response.setHeader("Content-Type", type);
      if (path == "/held.png" && onHeldResponse) {
        response.processAsync();
        onHeldResponse(response);
      } else {
        response.write(body);
      }
    });
  serve("/page.html", "text/html", PAGE);
  serve("/frame.html", "text/html", FRAME);
  serve("/style.css", "text/css", "body {}");
  serve("/frame.png", "image/png", "frame");
  serve("/held.png", "image/png", "held");
  server.start(-1);
  pageUrl = `http://localhost:${server.identity.primaryPort}/page.html`;
  registerCleanupFunction(async () => {
    await new Promise(resolve => server.stop(resolve));
    let list = await Downloads.getList(Downloads.ALL);
    await list.removeFinished();
  });
});

function listFiles(dir) {
  let files = [];
  for (let file of dir.directoryEntries) {
    files.push(file.path);
    if (file.isDirectory()) {
      files.push(...listFiles(file));
    }
  }
  return files.sort();
}

/**
 * Saves the page as "Page.html" in a new directory.
 *
 * @param {object} options
 * @param {string[]} options.existing
 *   Paths of files that are in the directory before, with the contents "mine".
 * @param {Function} options.finish
 *   Called with the Download and the held response for the image once the other
 *   files of the page are saved.
 * @returns {Promise<{download: Download, before: string[], after: string[]}>}
 *   The download and what was in the directory before and after the save.
 */
async function savePage({ existing, finish }) {
  let dir = Services.dirsvc.get("TmpD", Ci.nsIFile);
  dir.append("persist_existing_folder");
  dir.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
  registerCleanupFunction(() => dir.remove(true));

  let existingPaths = existing.map(path =>
    PathUtils.join(dir.path, ...path.split("/"))
  );
  for (let path of existingPaths) {
    await IOUtils.makeDirectory(PathUtils.parent(path));
    await IOUtils.writeUTF8(path, "mine");
  }
  let before = listFiles(dir);
  let targetFile = dir.clone();
  targetFile.append("Page.html");

  let download;
  await BrowserTestUtils.withNewTab(pageUrl, async browser => {
    let sourceDocument = await new Promise((resolve, reject) => {
      browser.frameLoader.startPersistence(null, {
        onDocumentReady: resolve,
        onError: reject,
      });
    });

    let list = await Downloads.getList(Downloads.ALL);
    let downloadAdded = new Promise(resolve => {
      list.addView({
        onDownloadAdded(added) {
          if (added.target.path == targetFile.path) {
            list.removeView(this);
            resolve(added);
          }
        },
      });
    });
    let imageRequested = new Promise(resolve => {
      onHeldResponse = resolve;
    });
    // Saving a page takes everything from the cache that is there.
    Services.cache2.clear();

    internalPersist({
      sourceURI: browser.currentURI,
      sourceOriginalURI: null,
      sourcePrincipal: browser.contentPrincipal,
      sourceReferrerInfo: null,
      sourceDocument,
      sourceCacheKey: 0,
      sourcePostData: null,
      targetContentType: "text/html",
      targetFile,
      isPrivate: false,
      cookieJarSettings: null,
    });

    download = await downloadAdded;
    let heldResponse = await imageRequested;
    onHeldResponse = null;
    await TestUtils.waitForCondition(() => {
      let files = listFiles(dir);
      return [/style_.*\.css$/, /frame_data.frame_.*\.png$/].every(saved =>
        files.some(path => saved.test(path))
      );
    }, "The other files of the page are saved");

    await finish(download, heldResponse);
    await TestUtils.waitForCondition(
      () => download.stopped,
      "The download stopped"
    );
  });

  if (!download.succeeded) {
    // After an error, the files go once the component has stopped.
    await TestUtils.waitForCondition(
      () => listFiles(dir).join() == before.join(),
      "Exactly the files that were there before are left"
    ).catch(() => {});
  }
  let after = listFiles(dir);
  for (let path of existingPaths) {
    if (!download.succeeded || path != targetFile.path) {
      Assert.ok(after.includes(path), `${path} is still there`);
      Assert.equal(await IOUtils.readUTF8(path), "mine", "It didn't change");
    }
  }
  return { download, before, after };
}

function sendImage(response) {
  response.write("held");
  response.finish();
}

const MINE = [
  "Page_files/mine.txt",
  "Page_files/mine/letter.txt",
  "Page_files/frame_data/mine.txt",
];

add_task(async function test_success() {
  let { download, before, after } = await savePage({
    existing: ["Page.html", ...MINE],
    finish: (_download, response) => sendImage(response),
  });
  Assert.ok(download.succeeded, "The page was saved");
  Assert.stringContains(
    await IOUtils.readUTF8(download.target.path),
    "Page_files/style_",
    "The page was replaced"
  );
  Assert.equal(after.length, before.length + 4, "Four files were added");
});

add_task(async function test_cancel() {
  let { download, before, after } = await savePage({
    existing: ["Page.html", ...MINE],
    finish: async (canceledDownload, response) => {
      await canceledDownload.cancel();
      sendImage(response);
    },
  });
  Assert.ok(download.canceled, "The download was canceled");
  Assert.deepEqual(after, before, "What was saved is gone");
});

add_task(async function test_cancel_in_empty_directory() {
  let { download, after } = await savePage({
    existing: [],
    finish: async (canceledDownload, response) => {
      await canceledDownload.cancel();
      sendImage(response);
    },
  });
  Assert.ok(download.canceled, "The download was canceled");
  Assert.deepEqual(after, [], "What was saved is gone, with its folders");
});

add_task(async function test_failed_resource() {
  let { download, before, after } = await savePage({
    existing: ["Page.html", ...MINE],
    finish: (_download, response) => {
      // Promise more than what is sent.
      response.setHeader("Content-Length", "1000");
      sendImage(response);
    },
  });
  Assert.ok(download.error, "The download failed");
  Assert.deepEqual(after, before, "What was saved is gone");
});

add_task(async function test_failed_write() {
  let { download, before, after } = await savePage({
    // A directory with the name of the page can't be written to.
    existing: ["Page.html/mine.txt", ...MINE],
    finish: (_download, response) => sendImage(response),
  });
  Assert.ok(download.error, "The download failed");
  Assert.deepEqual(after, before, "What was saved is gone");
});
