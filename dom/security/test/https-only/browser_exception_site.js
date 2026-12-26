/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The button of the HTTPS-Only error page allows HTTP for the site that failed
// to load. The process of the page can report any location.

const FAILING_HOST = "nocert.example.com";
const OTHER_HOST = "example.org";

function isAllowed(host) {
  let principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(
      // eslint-disable-next-line sdl/no-insecure-url
      `http://${host}`
    );
  return (
    Services.perms.testPermissionFromPrincipal(
      principal,
      "https-only-load-insecure"
    ) == Ci.nsIHttpsOnlyModePermission.LOAD_INSECURE_ALLOW_SESSION
  );
}

async function withHttpsOnlyError(url, task) {
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let errorPage = BrowserTestUtils.waitForErrorPage(browser);
    BrowserTestUtils.startLoadingURIString(browser, url);
    await errorPage;
    await task(browser);
  });
  Services.perms.removeByType("https-only-load-insecure");
}

function allowHttp(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    content.document.reloadWithHttpsOnlyException();
  });
}

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.security.https_only_mode", true]],
  });
});

add_task(async function test_forged_location() {
  // eslint-disable-next-line sdl/no-insecure-url
  await withHttpsOnlyError(`http://${FAILING_HOST}/`, async browser => {
    await SpecialPowers.spawn(browser, [`https://${OTHER_HOST}/`], url => {
      docShell
        .QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIBrowserChild)
        .QueryInterface(Ci.nsIWebProgressListener)
        .onLocationChange(
          docShell.QueryInterface(Ci.nsIWebProgress),
          null,
          Services.io.newURI(url),
          0
        );
    });
    await TestUtils.waitForCondition(
      () => browser.currentURI.host == OTHER_HOST,
      "Waiting for the forged location"
    );

    // eslint-disable-next-line sdl/no-insecure-url
    let url = `http://${FAILING_HOST}/`;
    let loaded = BrowserTestUtils.browserLoaded(browser, false, url);
    await allowHttp(browser);
    await loaded;
    ok(isAllowed(FAILING_HOST), "HTTP is allowed for the site that failed");
    ok(!isAllowed(OTHER_HOST), "HTTP isn't allowed for the other site");
  });
});

add_task(async function test_view_source() {
  let url = `view-source:http://${FAILING_HOST}/`;
  await withHttpsOnlyError(url, async browser => {
    let loaded = BrowserTestUtils.browserLoaded(browser, false, url);
    await allowHttp(browser);
    await loaded;
    ok(isAllowed(FAILING_HOST), "HTTP is allowed for the site that failed");
  });
});
