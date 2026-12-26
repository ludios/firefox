/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  IPPAutoActivation:
    "moz-src:///toolkit/components/ipprotection/IPPAutoActivation.sys.mjs",
  IPPMode:
    "moz-src:///toolkit/components/ipprotection/IPPChannelFilter.sys.mjs",
  IPPPrincipalRules:
    "moz-src:///toolkit/components/ipprotection/IPPSiteRuleManager.sys.mjs",
  IPPProxyManager:
    "moz-src:///toolkit/components/ipprotection/IPPProxyManager.sys.mjs",
  IPPProxyStates:
    "moz-src:///toolkit/components/ipprotection/IPPProxyManager.sys.mjs",
  IPProtectionServerlist:
    "moz-src:///toolkit/components/ipprotection/IPProtectionServerlist.sys.mjs",
  IPPSiteRuleManager:
    "moz-src:///toolkit/components/ipprotection/IPPSiteRuleManager.sys.mjs",
  IPPTabRules:
    "moz-src:///toolkit/components/ipprotection/IPPSiteRuleManager.sys.mjs",
  getFailedURI: "moz-src:///toolkit/actors/NetErrorParent.sys.mjs",
});

// The failures that nsDocShell::DisplayLoadError reports as proxyConnectFailure
// or proxyResolveFailure.
const PROXY_FAILURES = new Set([
  Cr.NS_ERROR_UNKNOWN_PROXY_HOST,
  Cr.NS_ERROR_PROXY_CONNECTION_REFUSED,
  Cr.NS_ERROR_PROXY_FORBIDDEN,
  Cr.NS_ERROR_PROXY_NOT_IMPLEMENTED,
  Cr.NS_ERROR_PROXY_AUTHENTICATION_FAILED,
  Cr.NS_ERROR_PROXY_TOO_MANY_REQUESTS,
]);

/**
 * Whether the error page stands for a load whose proxy failed. The page's
 * process can't be trusted to ask only then.
 *
 * @param {BrowsingContext} browsingContext
 * @returns {boolean}
 */
function isProxyFailure(browsingContext) {
  const failedChannel = browsingContext.currentWindowGlobal?.failedChannel;
  return !!failedChannel && PROXY_FAILURES.has(failedChannel.status);
}

/**
 * The principal IPPChannelFilter attributes a document load to: the embedding
 * document for a subframe, the loaded URL for a top-level page.
 *
 * @param {BrowsingContext} browsingContext
 * @returns {nsIPrincipal}
 */
function principalForDocumentLoad(browsingContext) {
  const embedder = browsingContext.parent?.currentWindowGlobal;
  if (embedder) {
    return embedder.documentPrincipal;
  }
  return Services.scriptSecurityManager.createContentPrincipal(
    lazy.getFailedURI(browsingContext.currentWindowGlobal),
    browsingContext.originAttributes
  );
}

/**
 * Helpers for the VPN failure page in about:neterror.
 */
export const IPPNetErrorUtils = {
  /**
   * Set by the embedder to show a reconnect from the error page. It is given
   * the browsing context and a function starting the reconnect, and must call
   * that function and return its promise.
   *
   * @type {((browsingContext: BrowsingContext, reconnect: () => Promise<{started: boolean, error?: string}>) => Promise<{started: boolean, error?: string}>) | null}
   */
  onReconnect: null,

  /**
   * Whether the failed load in this browsing context went through IP
   * Protection, so a proxy failure there is the VPN's.
   *
   * @param {BrowsingContext} browsingContext - context showing the error page
   * @returns {boolean}
   */
  isVPNError(browsingContext) {
    if (!lazy.IPPProxyManager.active || !isProxyFailure(browsingContext)) {
      return false;
    }
    const rule = lazy.IPPSiteRuleManager.getRule(
      principalForDocumentLoad(browsingContext),
      browsingContext.top.browserId
    );
    if (rule === lazy.IPPPrincipalRules.INCLUDED) {
      return true;
    }
    if (rule === lazy.IPPPrincipalRules.EXCLUDED) {
      return false;
    }
    switch (lazy.IPPProxyManager.mode) {
      case lazy.IPPMode.MODE_FULL:
        return true;
      case lazy.IPPMode.MODE_PB:
        return browsingContext.usePrivateBrowsing;
      default:
        return false;
    }
  },

  /**
   * Skips the VPN for the failed site in this tab until the tab leaves it,
   * and reloads the failed page.
   *
   * @param {BrowsingContext} browsingContext - context showing the error page
   */
  continueWithoutVPN(browsingContext) {
    if (!isProxyFailure(browsingContext)) {
      return;
    }
    lazy.IPPTabRules.setTabRule(
      lazy.IPPPrincipalRules.EXCLUDED,
      browsingContext.top.browserId,
      {
        principal: principalForDocumentLoad(browsingContext),
        removeOnLeave: true,
      }
    );
    browsingContext.reload(Ci.nsIWebNavigation.LOAD_FLAGS_NONE);
  },

  /**
   * Retries the failed connection in the mode it had, and reloads the failed
   * page once it is up. A failed retry leaves the error page as it is.
   *
   * @param {BrowsingContext} browsingContext - context showing the error page
   */
  async reconnectAndReload(browsingContext) {
    if (lazy.IPPProxyManager.state !== lazy.IPPProxyStates.ERROR) {
      browsingContext.reload(Ci.nsIWebNavigation.LOAD_FLAGS_NONE);
      return;
    }
    const reconnect = () =>
      lazy.IPPProxyManager.start(
        true,
        browsingContext.usePrivateBrowsing,
        lazy.IPProtectionServerlist.resolveEgressCountry(
          lazy.IPPAutoActivation.isPremium
        ),
        lazy.IPPProxyManager.mode
      );
    const { started } = await (this.onReconnect?.(browsingContext, reconnect) ??
      reconnect());
    if (!started || browsingContext.isDiscarded) {
      return;
    }
    browsingContext.reload(Ci.nsIWebNavigation.LOAD_FLAGS_NONE);
  },
};
