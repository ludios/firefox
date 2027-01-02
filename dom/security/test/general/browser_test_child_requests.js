/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

// A content process makes all the checks that are tested here too. The tests
// get around them like a compromised one: with a principal of another site, or
// by pretending that a URL is one of its own.

const PATH = "/browser/dom/security/test/general/file_test_child_requests.sjs";
const OWN = `https://example.com${PATH}`;
const OTHER = `https://example.org${PATH}`;

const { SEC_REQUIRE_SAME_ORIGIN_DATA_IS_BLOCKED: SAME_ORIGIN } = Ci.nsILoadInfo;
const { SEC_REQUIRE_CORS_INHERITS_SEC_CONTEXT: CORS } = Ci.nsILoadInfo;
const { SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL: NO_CORS } = Ci.nsILoadInfo;
const { SEC_COOKIES_INCLUDE, SEC_COOKIES_OMIT } = Ci.nsILoadInfo;

async function load(browser, options) {
  return SpecialPowers.spawn(
    browser,
    [options],
    async ({
      url,
      securityFlags,
      principalURL,
      isSystem,
      isTriggeredBySystem,
      isExpanded,
      triggeringURL,
      method = "GET",
      contentPolicyType = Ci.nsIContentPolicy.TYPE_OTHER,
      pretendURL,
      redirectFlags,
      readCache,
      forceCookies,
    }) => {
      const { NetUtil } = ChromeUtils.importESModule(
        "resource://gre/modules/NetUtil.sys.mjs"
      );
      let loadingPrincipal = content.document.nodePrincipal;
      if (isSystem) {
        loadingPrincipal = Services.scriptSecurityManager.getSystemPrincipal();
      } else if (principalURL) {
        loadingPrincipal =
          Services.scriptSecurityManager.createContentPrincipal(
            Services.io.newURI(principalURL),
            loadingPrincipal.originAttributes
          );
      } else if (isExpanded) {
        loadingPrincipal = Cu.getObjectPrincipal(
          Cu.Sandbox([loadingPrincipal])
        );
      }
      let triggeringPrincipal = loadingPrincipal;
      if (isTriggeredBySystem) {
        triggeringPrincipal =
          Services.scriptSecurityManager.getSystemPrincipal();
      } else if (triggeringURL) {
        triggeringPrincipal =
          Services.scriptSecurityManager.createContentPrincipal(
            Services.io.newURI(triggeringURL),
            loadingPrincipal.originAttributes
          );
      }
      const channel = NetUtil.newChannel({
        uri: url,
        // Without a node, the request gets no cookies at all.
        loadingNode: forceCookies ? content.document : null,
        loadingPrincipal,
        triggeringPrincipal,
        securityFlags,
        contentPolicyType,
      }).QueryInterface(Ci.nsIHttpChannel);
      channel.requestMethod = method;
      if (forceCookies) {
        try {
          channel.QueryInterface(
            Ci.nsIHttpChannelInternal
          ).forceAllowThirdPartyCookie = true;
        } catch (ex) {
          is(ex.result, Cr.NS_ERROR_NOT_AVAILABLE, "Content can't set this");
        }
      }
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

    // Developer tools load with such a principal.
    result = await load(browser, {
      url: `${OTHER}?${new URL(OWN).origin}`,
      securityFlags: CORS,
      isExpanded: true,
    });
    is(result.body, `"secret"`, "Can do so with an expanded principal");

    result = await load(browser, {
      url: OTHER,
      securityFlags: CORS | SEC_COOKIES_OMIT,
      isExpanded: true,
      pretendURL: OWN,
    });
    is(result.body, "", "An expanded principal needs permission too");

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

add_task(async function test_force_cookies() {
  const { host } = new URL(OTHER);
  const { errorString } = Services.cookies.add(
    host,
    "/",
    "strict",
    "1",
    true,
    true,
    true,
    Date.now() + 86400000,
    {},
    Ci.nsICookie.SAMESITE_STRICT,
    Ci.nsICookie.SCHEME_HTTPS
  );
  is(errorString, "", "The cookie is added");
  const examineCookie = async () => {
    const [channel] = await TestUtils.topicObserved(
      "http-on-examine-response",
      subject => subject.QueryInterface(Ci.nsIChannel).URI.host == host
    );
    try {
      return channel
        .QueryInterface(Ci.nsIHttpChannel)
        .getRequestHeader("Cookie");
    } catch {
      return "";
    }
  };

  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    const cookie = examineCookie();
    await load(browser, {
      url: OTHER,
      securityFlags: NO_CORS | SEC_COOKIES_INCLUDE,
      forceCookies: true,
    });
    is(await cookie, "", "A site can't send the strict cookies of another");
  });

  const cookie = examineCookie();
  await BrowserTestUtils.withNewTab(`${OTHER}?page`, () => {});
  is(await cookie, "strict=1", "The cookie is sent for its own site");
  Services.cookies.remove(host, "strict", "/", {});
});

// The script of a worker is requested from the service worker of its own URL,
// like a page.
add_task(async function test_service_worker_of_other_site() {
  // Without this, such a request only gets to partitioned service workers.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.cookie.cookieBehavior", Ci.nsICookieService.BEHAVIOR_ACCEPT],
    ],
  });
  await BrowserTestUtils.withNewTab(`${OTHER}?page`, async otherBrowser => {
    await SpecialPowers.spawn(otherBrowser, [`${OTHER}?sw`], async url => {
      await content.navigator.serviceWorker.register(url);
      await content.navigator.serviceWorker.ready;
    });
    await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
      const { TYPE_INTERNAL_WORKER, TYPE_INTERNAL_SHARED_WORKER } =
        Ci.nsIContentPolicy;
      for (const contentPolicyType of [
        TYPE_INTERNAL_WORKER,
        TYPE_INTERNAL_SHARED_WORKER,
      ]) {
        for (const url of [OTHER, `${OWN}?redirect&${OTHER}`]) {
          const { body } = await load(browser, {
            url,
            securityFlags: CORS | SEC_COOKIES_INCLUDE,
            contentPolicyType,
            forceCookies: true,
          });
          is(body, "", `Can't read ${url} as type ${contentPolicyType}`);
        }
      }
    });
    await SpecialPowers.spawn(otherBrowser, [], async () => {
      const registration = await content.navigator.serviceWorker.ready;
      await registration.unregister();
    });
  });
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_principal() {
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    let result = await load(browser, {
      url: OTHER,
      securityFlags: SAME_ORIGIN,
      principalURL: OTHER,
    });
    is(result.body, "", "Can't load for another site's principal");
    is(result.status, Cr.NS_ERROR_CONTENT_BLOCKED, "The load is blocked");

    // The PDF viewer and reader mode load URLs like this.
    result = await load(browser, {
      url: OWN,
      securityFlags: NO_CORS,
      isSystem: true,
    });
    is(result.body, `"secret"`, "Can load its own site as the system");

    result = await load(browser, {
      url: OTHER,
      securityFlags: NO_CORS,
      isSystem: true,
    });
    is(result.body, "", "Can't load another site as the system");
    is(result.status, Cr.NS_ERROR_CONTENT_BLOCKED, "The load is blocked");

    result = await load(browser, {
      url: `${OWN}?redirect&${OTHER}`,
      securityFlags: NO_CORS,
      isSystem: true,
    });
    is(result.body, "", "Can't read another site after a redirect");

    ChromeUtils.notifyDevToolsOpened();
    result = await load(browser, {
      url: OTHER,
      securityFlags: NO_CORS,
      isSystem: true,
    });
    is(result.body, "", "Can't do so while another tab is being debugged");

    browser.browsingContext.watchedByDevTools = true;
    result = await load(browser, {
      url: OTHER,
      securityFlags: NO_CORS,
      isSystem: true,
    });
    is(result.body, `"secret"`, "The developer tools can load any site");
    browser.browsingContext.watchedByDevTools = false;
    ChromeUtils.notifyDevToolsClosed();
  });
});

add_task(async function test_system_principal_in_file_process() {
  const url = PathUtils.toFileURI(PathUtils.profileDir);
  await BrowserTestUtils.withNewTab(url, async browser => {
    is(browser.remoteType, "file", "The page has the process for files");
    const { status } = await load(browser, {
      url: OWN,
      securityFlags: NO_CORS,
      isSystem: true,
    });
    is(status, Cr.NS_ERROR_CONTENT_BLOCKED, "Can't load a site as the system");
  });
});

// Sheets of the user and of extensions have the system principal, and may load
// images, fonts and other sheets from any site.
add_task(async function test_user_style_sheet() {
  const css =
    `@import "${OTHER}?css"; ` +
    `body::before { display: block; content: url("${OTHER}?image"); }`;
  const uri = Services.io.newURI(`data:text/css,${encodeURIComponent(css)}`);
  const service = Cc["@mozilla.org/content/style-sheet-service;1"].getService(
    Ci.nsIStyleSheetService
  );
  service.loadAndRegisterSheet(uri, service.USER_SHEET);
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    await SpecialPowers.spawn(browser, [], async () => {
      const { body } = content.document;
      await ContentTaskUtils.waitForCondition(
        () => body.getBoundingClientRect().height >= 37,
        "The image of another site is loaded"
      );
      is(
        content.getComputedStyle(body).color,
        "rgb(1, 2, 3)",
        "The imported sheet of another site is loaded"
      );
    });

    const { TYPE_IMAGE, TYPE_FONT, TYPE_STYLESHEET } = Ci.nsIContentPolicy;
    for (const [contentPolicyType, securityFlags] of [
      [TYPE_IMAGE, NO_CORS],
      [TYPE_IMAGE, SAME_ORIGIN],
      [TYPE_FONT, CORS],
      [TYPE_STYLESHEET, NO_CORS],
    ]) {
      const { body } = await load(browser, {
        url: OTHER,
        securityFlags,
        contentPolicyType,
        isTriggeredBySystem: true,
      });
      is(body, "", `Can't read other data as type ${contentPolicyType}`);
    }

    let { body } = await load(browser, {
      url: `${OWN}?redirect&${OTHER}`,
      securityFlags: NO_CORS,
      contentPolicyType: TYPE_IMAGE,
      isTriggeredBySystem: true,
    });
    is(body, "", "Can't read other data after a redirect");

    ({ body } = await load(browser, {
      url: OTHER,
      securityFlags: NO_CORS,
      contentPolicyType: TYPE_STYLESHEET,
      isSystem: true,
    }));
    is(body, "", "Can't read other data as an imported sheet");
  });
  service.unregisterSheet(uri, service.USER_SHEET);
});

add_task(async function test_sheet_of_other_site() {
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    const options = {
      url: `${OTHER}?image`,
      securityFlags: NO_CORS,
      contentPolicyType: Ci.nsIContentPolicy.TYPE_IMAGE,
      triggeringURL: OTHER,
    };
    let { status } = await load(browser, options);
    is(status, Cr.NS_OK, "A sheet of another site can load an image");

    ({ status } = await load(browser, { ...options, method: "POST" }));
    is(
      status,
      Cr.NS_ERROR_CONTENT_BLOCKED,
      "It can't make other requests, which would have an Origin header"
    );
  });
});

add_task(async function test_websocket() {
  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    const { TYPE_WEBSOCKET, TYPE_IMAGE } = Ci.nsIContentPolicy;
    const open = (loadingURL, triggeringURL, contentPolicyType) =>
      SpecialPowers.spawn(
        browser,
        [loadingURL, triggeringURL, contentPolicyType, `${OTHER}?socket`],
        (loadingURL, triggeringURL, contentPolicyType, url) => {
          const channel = Services.io
            .getProtocolHandler("wss")
            .QueryInterface(Ci.nsIWebSocketProtocolHandler)
            .newWebSocketChannel();
          const [loadingPrincipal, triggeringPrincipal] = [
            loadingURL,
            triggeringURL,
          ].map(principalURL =>
            Services.scriptSecurityManager.createContentPrincipal(
              Services.io.newURI(principalURL),
              content.document.nodePrincipal.originAttributes
            )
          );
          channel.initLoadInfo(
            null,
            loadingPrincipal,
            triggeringPrincipal,
            Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
            contentPolicyType
          );
          const uri = Services.io.newURI(url.replace("https:", "wss:"));
          channel.asyncOpen(uri, "", {}, 0, {}, null);
        }
      );

    // The listener of a socket can't be a script. So see which requests the
    // parent process opens.
    const origins = [];
    const opened = TestUtils.topicObserved(
      "http-on-opening-request",
      subject => {
        const channel = subject.QueryInterface(Ci.nsIHttpChannel);
        if (channel.URI.spec == `${OTHER}?socket`) {
          origins.push(channel.getRequestHeader("Origin"));
        }
        return origins.at(-1) == new URL(OWN).origin;
      }
    );
    await open(OTHER, OTHER, TYPE_WEBSOCKET);
    await open(OWN, OTHER, TYPE_WEBSOCKET);
    await open(OWN, OTHER, TYPE_IMAGE);
    await open(OWN, OWN, TYPE_WEBSOCKET);
    await opened;
    is(
      origins.join(),
      new URL(OWN).origin,
      "Only the socket with the principal of the page is opened"
    );
  });
});

// The parent process makes a fetch that has to outlive the page, and tells the
// content process everything about the response.
add_task(async function test_fetch_type() {
  const fetchOther = (browser, contentPolicyType) =>
    SpecialPowers.spawn(
      browser,
      [OTHER, contentPolicyType],
      async (url, type) => {
        const request = new content.Request(url, {
          mode: "no-cors",
          credentials: "include",
        });
        if (type) {
          request.overrideContentPolicyType(type);
        }
        const response = await content.fetch(request, { keepalive: true });
        return response.cloneUnfiltered().text();
      }
    );

  await BrowserTestUtils.withNewTab(`${OWN}?page`, async browser => {
    is(await fetchOther(browser), "", "Can't read an opaque response");

    // A refused message crashes the parent process too in debug builds.
    if (AppConstants.DEBUG) {
      return;
    }

    const { childID } = browser.browsingContext.currentWindowGlobal.domProcess;
    const killed = TestUtils.topicObserved(
      "ipc:content-shutdown",
      (subject, data) =>
        data == childID &&
        subject.QueryInterface(Ci.nsIPropertyBag2).hasKey("abnormal")
    );
    // Opaque response blocking lets the responses for this type through.
    const type = Ci.nsIContentPolicy.TYPE_XMLHTTPREQUEST;
    const body = await Promise.race([
      killed.then(() => null),
      fetchOther(browser, type).catch(() => null),
    ]);
    is(body, null, "Can't read it with another type of request");

    const [subject] = await killed;
    const dumpID = subject.get("dumpID");
    if (dumpID) {
      await Services.crashmanager.ensureCrashIsPresent(dumpID);
      // The parent process writes a dump of itself too.
      for (const suffix of [".dmp", ".extra", "-browser.dmp"]) {
        await IOUtils.remove(
          PathUtils.join(PathUtils.profileDir, "minidumps", dumpID + suffix)
        );
      }
    }
  });
});
