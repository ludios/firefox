/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Tests that moz-remote-image: loads images of websites, whatever principal the
// URL names, and that a private window's image stays out of the disk cache.

const IMAGE = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com"
);

async function loadImage(win, url, principal) {
  let params = new URLSearchParams({ url });
  if (principal) {
    params.set(
      "principal",
      Services.scriptSecurityManager.principalToJSON(principal)
    );
  }
  let image = win.document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "img"
  );
  image.src = `moz-remote-image://?${params}`;
  await image.decode();
  Assert.equal(image.naturalWidth, 200, `Loaded ${image.src}`);
}

function isInDiskCache(url) {
  return new Promise(resolve => {
    let found = false;
    Services.cache2.asyncVisitAllStorages(
      {
        onCacheStorageInfo() {},
        onCacheEntryInfo(uri) {
          found ||= uri.spec == url;
        },
        onCacheEntryVisitCompleted() {
          resolve(found);
        },
        QueryInterface: ChromeUtils.generateQI(["nsICacheStorageVisitor"]),
      },
      true
    );
  });
}

add_task(async function test_principals() {
  let url = `${IMAGE}firebird_200x100.png?normal`;
  await loadImage(window, url);
  await TestUtils.waitForCondition(
    () => isInDiskCache(url),
    "A normal window's image gets into the disk cache"
  );

  let { scriptSecurityManager } = Services;
  await loadImage(
    window,
    `${url}-null`,
    scriptSecurityManager.createNullPrincipal({})
  );
  await loadImage(
    window,
    `${url}-site`,
    scriptSecurityManager.createContentPrincipalFromOrigin(
      "https://example.com"
    )
  );
});

add_task(async function test_private_window() {
  let win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  let url = `${IMAGE}firebird_200x100.png?private`;
  await loadImage(win, url);
  Assert.ok(
    !(await isInDiskCache(url)),
    "A private window's image stays out of the disk cache"
  );
  await BrowserTestUtils.closeWindow(win);
});
