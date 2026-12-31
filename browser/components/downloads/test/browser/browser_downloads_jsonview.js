/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const TEST_URL =
  "https://example.org/browser/browser/components/downloads/test/browser/cookies-json.sjs";

const { FileTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/FileTestUtils.sys.mjs"
);

add_task(async function test_save_jsonview() {
  // Create a cookie that will be valid for the given JSON Document
  const cv = Services.cookies.add(
    "example.org",
    "/",
    "cookieKey",
    "cookieValue",
    false,
    false,
    false,
    Date.now() + 24000 * 60 * 60,
    {},
    Ci.nsICookie.SAMESITE_LAX,
    Ci.nsICookie.SCHEME_HTTPS
  );
  Assert.equal(cv.result, Ci.nsICookieValidation.eOK);

  // Set up the download
  let MockFilePicker = SpecialPowers.MockFilePicker;
  MockFilePicker.init();
  let list = await Downloads.getList(Downloads.PUBLIC);
  let downloadFinishedPromise = promiseDownloadFinished(list);
  let saveFile = FileTestUtils.getTempFile("cookies.sjs");
  if (!saveFile.exists()) {
    saveFile.create(Ci.nsIFile.DIRECTORY_TYPE, 0o755);
  }

  // Open the JSONview
  await BrowserTestUtils.withNewTab(TEST_URL, async _ => {
    await new Promise(resolve => {
      MockFilePicker.showCallback = function (fp) {
        saveFile.append("testfile");
        MockFilePicker.setFiles([saveFile]);
        setTimeout(() => {
          resolve(fp.defaultString);
        }, 0);
        return Ci.nsIFilePicker.returnOK;
      };

      // Download the JSONview page
      document.getElementById("Browser:SavePage").doCommand();
    });
  });

  // Wait for the download and make sure it is the right size
  let download = await downloadFinishedPromise;
  Assert.ok(download.stopped);
  Assert.ok(download.hasProgress);
  Assert.equal(download.progress, 100);
  Assert.equal(download.currentBytes, 45);
  Assert.equal(download.source.url, TEST_URL);
  Assert.equal(
    await IOUtils.readUTF8(download.target.path),
    '{"cookieHeaderValue":"cookieKey=cookieValue"}'
  );

  Assert.equal(await expectNonZeroDownloadTargetSize(download.target), 45);

  MockFilePicker.cleanup();
});

add_task(async function test_save_jsonview_local_file() {
  let source = FileTestUtils.getTempFile("local.json");
  await IOUtils.writeUTF8(source.path, '{"local":true}');

  let MockFilePicker = SpecialPowers.MockFilePicker;
  MockFilePicker.init();
  MockFilePicker.setFiles([FileTestUtils.getTempFile("saved.json")]);
  let list = await Downloads.getList(Downloads.PUBLIC);
  let downloadFinishedPromise = promiseDownloadFinished(list);

  let url = PathUtils.toFileURI(source.path);
  let download = await BrowserTestUtils.withNewTab(url, browser => {
    Assert.equal(
      browser.contentPrincipal.spec,
      "resource://devtools/client/jsonview/"
    );
    saveBrowser(browser);
    return downloadFinishedPromise;
  });
  Assert.equal(download.source.url, url);
  Assert.equal(await IOUtils.readUTF8(download.target.path), '{"local":true}');

  MockFilePicker.cleanup();
});

add_task(async function test_save_jsonview_cookieJarSettings() {
  let principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(
      "https://example.org"
    );
  Services.perms.addFromPrincipal(
    principal,
    "trackingprotection",
    Services.perms.ALLOW_ACTION
  );
  let originalInternalSave = window.internalSave;
  registerCleanupFunction(() => {
    Services.perms.removeFromPrincipal(principal, "trackingprotection");
    window.internalSave = originalInternalSave;
  });

  let cookieJarSettings = await BrowserTestUtils.withNewTab(
    TEST_URL,
    browser => {
      let { promise, resolve } = Promise.withResolvers();
      window.internalSave = (...args) => {
        resolve(args.find(arg => arg instanceof Ci.nsICookieJarSettings));
      };
      saveBrowser(browser);
      return promise;
    }
  );
  Assert.equal(cookieJarSettings.partitionKey, "(https,example.org)");
  Assert.ok(
    cookieJarSettings.isOnContentBlockingAllowList,
    "The exception of the site applies to the download too"
  );
});

// The document of another tab stands in for what a compromised content process
// can send: the principal of the JSON viewer and the URL of a local file.
add_task(async function test_save_jsonview_forged_url() {
  let source = FileTestUtils.getTempFile("secret.json");
  await IOUtils.writeUTF8(source.path, '{"secret":true}');

  let originalInternalSave = window.internalSave;
  let principal = await BrowserTestUtils.withNewTab(
    "https://example.org/",
    ({ contentPrincipal, browsingContext }) =>
      BrowserTestUtils.withNewTab(
        PathUtils.toFileURI(source.path),
        ({ frameLoader }) => {
          let { promise, resolve } = Promise.withResolvers();
          window.internalSave = (...args) => {
            resolve(args.find(arg => arg instanceof Ci.nsIPrincipal));
          };
          saveBrowser({ contentPrincipal, browsingContext, frameLoader });
          return promise;
        }
      )
  );
  window.internalSave = originalInternalSave;
  Assert.equal(
    principal.origin,
    "https://example.org",
    "The file is requested on behalf of the site that is open in the tab"
  );
});
