/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { IPPNetErrorUtils } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/ipprotection/IPPNetErrorUtils.sys.mjs"
);

const SITE = "https://example.com/";
const BAD_CERT_SITE = "https://expired.example.com/";

function isExcluded(browser, url) {
  let principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(url);
  return (
    IPPSiteRuleManager.getRule(principal, browser.browserId) ==
    IPPPrincipalRules.EXCLUDED
  );
}

async function withErrorPage(url, task) {
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let errorPage = BrowserTestUtils.waitForErrorPage(browser);
    BrowserTestUtils.startLoadingURIString(browser, url);
    await errorPage;
    await task(browser);
  });
}

add_setup(async function () {
  let sandbox = sinon.createSandbox();
  sandbox.stub(IPPProxyManager, "active").get(() => true);
  sandbox.stub(IPPProxyManager, "mode").get(() => IPPMode.MODE_FULL);
  registerCleanupFunction(() => sandbox.restore());

  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.ipProtection.enabled", true],
      ["security.certerrors.felt-privacy-v1", true],
    ],
  });
});

add_task(async function test_continue_without_vpn() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", Ci.nsIProtocolProxyService.PROXYCONFIG_MANUAL],
      ["network.proxy.ssl", "127.0.0.1"],
      ["network.proxy.ssl_port", 1],
      ["network.proxy.failover_direct", false],
    ],
  });

  await withErrorPage(SITE, async browser => {
    let reloaded = BrowserTestUtils.waitForErrorPage(browser);
    await SpecialPowers.spawn(browser, [], async () => {
      let button = await ContentTaskUtils.waitForCondition(
        () =>
          content.document
            .querySelector("net-error-card")
            ?.shadowRoot.getElementById("continueWithoutVPNButton"),
        "Waiting for the button that skips the VPN"
      );
      button.click();
    });
    await reloaded;
    ok(isExcluded(browser, SITE), "The failed site skips the VPN in this tab");
  });

  await SpecialPowers.popPrefEnv();
});

// The page's process can send the message of the button at any time.
add_task(async function test_continue_without_vpn_needs_proxy_failure() {
  await withErrorPage(BAD_CERT_SITE, async browser => {
    let isVPNError = await SpecialPowers.spawn(browser, [], () => {
      let actor = content.windowGlobalChild.getActor("NetError");
      actor.sendAsyncMessage("IPP:ContinueWithoutVPN");
      return actor.sendQuery("IPP:IsVPNError");
    });
    ok(!isVPNError, "The VPN isn't blamed for a bad certificate");
    ok(!isExcluded(browser, BAD_CERT_SITE), "The site still uses the VPN");
  });
});

add_task(async function test_page_without_failure() {
  await BrowserTestUtils.withNewTab(SITE, async browser => {
    ok(
      !IPPNetErrorUtils.isVPNError(browser.browsingContext),
      "The VPN isn't blamed for a page that loaded"
    );
    IPPNetErrorUtils.continueWithoutVPN(browser.browsingContext);
    ok(!isExcluded(browser, SITE), "The site still uses the VPN");
  });
});

add_task(async function test_proxy_without_connect() {
  let proxy = Cc["@mozilla.org/network/server-socket;1"].createInstance(
    Ci.nsIServerSocket
  );
  proxy.init(-1, true, -1);
  proxy.asyncListen({
    onSocketAccepted(_server, transport) {
      let input = transport.openInputStream(0, 0, 0);
      input.QueryInterface(Ci.nsIAsyncInputStream).asyncWait(
        () => {
          let response = "HTTP/1.1 501 Not Implemented\r\n\r\n";
          let output = transport.openOutputStream(
            Ci.nsITransport.OPEN_BLOCKING,
            0,
            0
          );
          output.write(response, response.length);
          output.close();
          input.close();
        },
        0,
        0,
        Services.tm.currentThread
      );
    },
    onStopListening() {},
  });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", Ci.nsIProtocolProxyService.PROXYCONFIG_MANUAL],
      ["network.proxy.ssl", "127.0.0.1"],
      ["network.proxy.ssl_port", proxy.port],
      ["network.proxy.failover_direct", false],
    ],
  });

  await withErrorPage(SITE, async browser => {
    ok(
      IPPNetErrorUtils.isVPNError(browser.browsingContext),
      "The VPN is blamed for a proxy that can't tunnel"
    );
  });

  await SpecialPowers.popPrefEnv();
  proxy.close();
});
