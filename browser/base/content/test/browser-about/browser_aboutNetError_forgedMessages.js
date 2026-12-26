/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The process of an error page can send the messages of the page's buttons at
// any time.

const UNKNOWN_HOST = "https://does-not-exist.test/";
const BAD_CERT = "https://expired.example.com/";
const TLS_PREF = "security.tls.version.min";
const EXCLUDED_DOMAINS_PREF = "network.trr.excluded-domains";

registerCleanupFunction(() => {
  Services.prefs.clearUserPref(EXCLUDED_DOMAINS_PREF);
});

add_task(async function test_page_without_failed_load() {
  await SpecialPowers.pushPrefEnv({ set: [[TLS_PREF, 4]] });
  let { browser, tab } = await loadNetErrorPage("dnsNotFound", "example.com");

  await SpecialPowers.spawn(browser, [], async () => {
    let actor = content.windowGlobalChild.getActor("NetError");
    await actor.sendQuery("Browser:AddTRRExcludedDomain");
  });
  ok(
    !Services.prefs.prefHasUserValue(EXCLUDED_DOMAINS_PREF),
    "No domain was excluded from DoH"
  );

  await SpecialPowers.spawn(browser, [], async () => {
    let actor = content.windowGlobalChild.getActor("NetError");
    await actor.sendQuery("Browser:ResetSSLPreferences");
  });
  is(Services.prefs.getIntPref(TLS_PREF), 4, "The TLS pref wasn't reset");

  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_failure_unrelated_to_dns() {
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let errorPage = BrowserTestUtils.waitForErrorPage(browser);
    BrowserTestUtils.startLoadingURIString(browser, BAD_CERT);
    await errorPage;

    await SpecialPowers.spawn(browser, [], async () => {
      let actor = content.windowGlobalChild.getActor("NetError");
      await actor.sendQuery("Browser:AddTRRExcludedDomain");
    });
    ok(
      !Services.prefs.prefHasUserValue(EXCLUDED_DOMAINS_PREF),
      "No domain was excluded from DoH"
    );
  });
});

add_task(async function test_forged_location() {
  let initial = Services.prefs.getStringPref(EXCLUDED_DOMAINS_PREF);
  // The proxy of the tests resolves any name.
  await SpecialPowers.pushPrefEnv({ set: [["network.proxy.type", 0]] });
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let errorPage = BrowserTestUtils.waitForErrorPage(browser);
    BrowserTestUtils.startLoadingURIString(browser, UNKNOWN_HOST);
    await errorPage;

    await SpecialPowers.spawn(browser, [], () => {
      docShell
        .QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIBrowserChild)
        .QueryInterface(Ci.nsIWebProgressListener)
        .onLocationChange(
          docShell.QueryInterface(Ci.nsIWebProgress),
          null,
          Services.io.newURI("https://example.org/"),
          0
        );
    });
    await TestUtils.waitForCondition(
      () => browser.currentURI.spec == "https://example.org/",
      "Waiting for the forged location"
    );

    await SpecialPowers.spawn(browser, [], async () => {
      let actor = content.windowGlobalChild.getActor("NetError");
      await actor.sendQuery("Browser:AddTRRExcludedDomain");
      await actor.sendQuery("Browser:AddTRRExcludedDomain");
    });
    is(
      Services.prefs.getStringPref(EXCLUDED_DOMAINS_PREF),
      `${initial}, does-not-exist.test`,
      "Only the site that failed to load was excluded, once"
    );
  });
  await SpecialPowers.popPrefEnv();
});
