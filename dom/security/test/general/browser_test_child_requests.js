/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

// A content process makes all the checks that are tested here too. The tests
// get around them like a compromised one, by pretending that a URL is one of its
// own.

const PATH = "/browser/dom/security/test/general/file_test_child_requests.sjs";
const OWN = `https://example.com${PATH}`;
const OTHER = `https://example.org${PATH}`;

const { SEC_REQUIRE_SAME_ORIGIN_DATA_IS_BLOCKED: SAME_ORIGIN } = Ci.nsILoadInfo;
const { SEC_REQUIRE_CORS_INHERITS_SEC_CONTEXT: CORS } = Ci.nsILoadInfo;
const { SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL: NO_CORS } = Ci.nsILoadInfo;
const { SEC_COOKIES_INCLUDE } = Ci.nsILoadInfo;

async function load(browser, options) {
  return SpecialPowers.spawn(
    browser,
    [options],
    async ({ url, securityFlags, pretendURL, redirectFlags, readCache }) => {
      const { NetUtil } = ChromeUtils.importESModule(
        "resource://gre/modules/NetUtil.sys.mjs"
      );
      const channel = NetUtil.newChannel({
        uri: url,
        loadingPrincipal: content.document.nodePrincipal,
        securityFlags,
        contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
      });
      if (pretendURL) {
        const uri = Services.io.newURI(pretendURL);
        channel.originalURI = uri;
        channel.loadInfo.resultPrincipalURI = uri;
      }
      if (redirectFlags) {
        channel.notificationCallbacks = {
          QueryInterface: ChromeUtils.generateQI([
            "nsIInterfaceRequestor",
            "nsIChannelEventSink",
          ]),
          getInterface(iid) {
            return this.QueryInterface(iid);
          },
          asyncOnChannelRedirect(oldChannel, newChannel, flags, callback) {
            newChannel.loadFlags |= redirectFlags;
            callback.onRedirectVerifyCallback(Cr.NS_OK);
          },
        };
      }
      return new Promise(resolve => {
        let body = "";
        let fromCache = false;
        let cached;
        channel.asyncOpen({
          QueryInterface: ChromeUtils.generateQI([
            "nsIRequestObserver",
            "nsIStreamListener",
          ]),
          onStartRequest(request) {
            if (!readCache) {
              return;
            }
            request.QueryInterface(Ci.nsICacheInfoChannel);
            fromCache = request.isFromCache();
            cached = new Promise(received =>
              request.getOriginalInputStream({
                onInputStreamReady(stream) {
                  received(!!stream);
                },
              })
            );
          },
          onDataAvailable(request, stream, offset, count) {
            body += NetUtil.readInputStreamToString(stream, count);
          },
          async onStopRequest(request, status) {
            resolve({ body, status, fromCache, cached: await cached });
          },
        });
      });
    }
  );
}

add_task(async function test_http() {
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    let result = await load(browser, { url: OWN, securityFlags: SAME_ORIGIN });
    is(result.body, `"secret"`, "Can read a response of the same origin");

    result = await load(browser, {
      url: OTHER,
      securityFlags: SAME_ORIGIN,
      pretendURL: OWN,
    });
    is(result.body, "", "Can't read another site as if it was same-origin");

    result = await load(browser, {
      url: OTHER,
      securityFlags: NO_CORS,
      pretendURL: OWN,
    });
    is(result.body, "", "Opaque response blocking can't be avoided");

    for (const cookies of [0, SEC_COOKIES_INCLUDE]) {
      const securityFlags = CORS | cookies;
      result = await load(browser, {
        url: OTHER,
        securityFlags,
        pretendURL: OWN,
      });
      is(result.body, "", "Can't read a response that doesn't allow CORS");

      result = await load(browser, {
        url: `${OTHER}?${new URL(OWN).origin}`,
        securityFlags,
      });
      is(result.body, `"secret"`, "Can read a response that allows CORS");
    }

    result = await load(browser, {
      url: `${OTHER}?*`,
      securityFlags: CORS | SEC_COOKIES_INCLUDE,
      pretendURL: OWN,
    });
    is(result.body, "", "Can't read a response with cookies that allows '*'");
  });
});

add_task(async function test_cache() {
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    const url = `${OTHER}?${new URL(OWN).origin}&cache`;
    let result = await load(browser, {
      url,
      securityFlags: CORS | SEC_COOKIES_INCLUDE,
      readCache: true,
    });
    is(result.body, `"secret"`, "Can read a response that allows CORS");
    ok(result.cached, "Can read its cache entry");

    result = await load(browser, {
      url,
      securityFlags: NO_CORS,
      readCache: true,
    });
    ok(result.fromCache, "The opaque response comes from the cache");
    is(result.body, "", "Can't read an opaque response");
    ok(!result.cached, "Can't read the cache entry of an opaque response");
  });
});

add_task(async function test_redirect_flags() {
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    // The parent process sends the cookies for a channel with these flags.
    const redirectFlags =
      Ci.nsIChannel.LOAD_DOCUMENT_URI |
      Ci.nsIRequest.LOAD_DOCUMENT_NEEDS_COOKIE;
    const isRequest = channel =>
      channel.QueryInterface(Ci.nsIChannel).URI.spec == OTHER;
    const examined = TestUtils.topicObserved(
      "http-on-examine-response",
      isRequest
    );
    await load(browser, {
      url: `${OWN}?redirect&${OTHER}`,
      securityFlags: NO_CORS,
      redirectFlags,
    });
    const [channel] = await examined;
    is(
      channel.loadFlags & redirectFlags,
      0,
      "A redirect can't make a navigation of a request"
    );
  });
});
