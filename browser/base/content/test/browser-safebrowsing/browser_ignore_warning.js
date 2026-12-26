/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const BLOCKED_SITE = "https://www.itisatrap.org";
const OTHER_SITE = "https://example.org";

function isAllowed(origin) {
  let principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
  return (
    Services.perms.testPermissionFromPrincipal(principal, "safe-browsing") ==
    Ci.nsIPermissionManager.ALLOW_ACTION
  );
}

async function ignoreWarning(browser) {
  let allowed = TestUtils.topicObserved("perm-changed", permission => {
    return permission.QueryInterface(Ci.nsIPermission).type == "safe-browsing";
  });
  await SpecialPowers.spawn(browser, [], () => {
    content.document.getElementById("ignore_warning_link").click();
  });
  await allowed;
}

async function withBlockedPage(task) {
  await new Promise(resolve => waitForDBInit(resolve));
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let blocked = BrowserTestUtils.waitForContentEvent(
      browser,
      "AboutBlockedLoaded",
      true,
      null,
      true
    );
    BrowserTestUtils.startLoadingURIString(
      browser,
      `${BLOCKED_SITE}/firefox/its-an-attack.html?query`
    );
    await blocked;
    await task(browser);
  });
  Services.perms.removeByType("safe-browsing");
}

add_task(async function test_ignore_warning() {
  await withBlockedPage(async browser => {
    let loaded = BrowserTestUtils.browserLoaded(browser);
    await ignoreWarning(browser);
    await loaded;
    ok(isAllowed(BLOCKED_SITE), "The blocked site is allowed");
    is(browser.contentPrincipal.origin, BLOCKED_SITE, "The site was loaded");
  });
});

// The process of the blocked page can report any location.
add_task(async function test_forged_location() {
  await withBlockedPage(async browser => {
    await SpecialPowers.spawn(browser, [OTHER_SITE], site => {
      docShell
        .QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIBrowserChild)
        .QueryInterface(Ci.nsIWebProgressListener)
        .onLocationChange(
          docShell.QueryInterface(Ci.nsIWebProgress),
          null,
          Services.io.newURI(site),
          0
        );
    });
    await TestUtils.waitForCondition(
      () => browser.currentURI.prePath == OTHER_SITE,
      "Waiting for the forged location"
    );
    let loaded = BrowserTestUtils.browserLoaded(browser);
    await ignoreWarning(browser);
    ok(isAllowed(BLOCKED_SITE), "The blocked site is allowed");
    ok(!isAllowed(OTHER_SITE), "The site of the forged location isn't");

    await loaded;
    await TestUtils.waitForCondition(
      () =>
        gBrowser
          .getNotificationBox(browser)
          .getNotificationWithValue("blocked-badware-page"),
      "Waiting for the warning above the site"
    );
    ok(browser.safeBrowsingNotification, "The warning stays");
  });
});
