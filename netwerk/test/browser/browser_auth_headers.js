/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);

const HOST = "auth.example";
// eslint-disable-next-line sdl/no-insecure-url
const PAGE = `http://${HOST}/page`;

function startProxy() {
  const proxy = new HttpServer();
  proxy.identity.add("http", HOST, 80);
  const register = (path, handler) =>
    proxy.registerPathHandler(path, (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      if (!request.hasHeader("Proxy-Authorization")) {
        response.setStatusLine(request.httpVersion, 407, "Unauthorized");
        response.setHeader("Proxy-Authenticate", `Basic realm="proxy"`);
      } else if (!request.hasHeader("Authorization")) {
        response.setStatusLine(request.httpVersion, 401, "Unauthorized");
        response.setHeader("WWW-Authenticate", `Basic realm="site"`);
      } else {
        handler(request, response);
      }
    });
  register("/page", (request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.write(request.getHeader("Authorization"));
  });
  register("/redirect", (request, response) => {
    response.setStatusLine(request.httpVersion, 302, "Found");
    response.setHeader("Location", PAGE);
  });
  proxy.start(-1);
  registerCleanupFunction(() => proxy.stop());

  const port = proxy.identity.primaryPort;
  Cc["@mozilla.org/network/http-auth-manager;1"]
    .getService(Ci.nsIHttpAuthManager)
    .setAuthIdentity(
      "http",
      "127.0.0.1",
      port,
      "basic",
      "proxy",
      "",
      "",
      "user",
      "proxy password"
    );
  registerCleanupFunction(() =>
    Services.obs.notifyObservers(null, "net:clear-active-logins")
  );

  const service = Cc[
    "@mozilla.org/network/protocol-proxy-service;1"
  ].getService(Ci.nsIProtocolProxyService);
  const filter = {
    QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyFilter"]),
    applyFilter(uri, proxyInfo, callback) {
      callback.onProxyFilterResult(
        uri.host == HOST
          ? service.newProxyInfo("http", "127.0.0.1", port, "", "", 0, 0, null)
          : proxyInfo
      );
    },
  };
  service.registerFilter(filter, 0);
  registerCleanupFunction(() => service.unregisterFilter(filter));
}

// Every process with a page can read what its channels say, and the credentials
// for the proxy are of no concern to any site.
add_task(async function test_credentials_stay_in_parent() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.security.https_first", false]],
  });
  startProxy();

  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    const loaded = BrowserTestUtils.browserLoaded(browser, false, PAGE);
    BrowserTestUtils.startLoadingURIString(browser, PAGE);
    await PromptTestUtils.handleNextPrompt(
      browser,
      {
        modalType: Ci.nsIPrompt.MODAL_TYPE_TAB,
        promptType: "promptUserAndPass",
      },
      { buttonNumClick: 0, loginInput: "user", passwordInput: "pass" }
    );
    await loaded;

    await SpecialPowers.spawn(browser, [btoa("user:pass")], async password => {
      const checkHeaders = (channel, what) => {
        const names = [];
        channel.QueryInterface(Ci.nsIHttpChannel).visitRequestHeaders({
          visitHeader: name => names.push(name.toLowerCase()),
        });
        Assert.ok(names.includes("accept"), `Can see headers of ${what}`);
        Assert.ok(
          !names.some(name => name.includes("authorization")),
          `Can't see the credentials of ${what}`
        );
      };
      const load = (url, authorization) =>
        new Promise((resolve, reject) => {
          const xhr = new content.XMLHttpRequest();
          xhr.open("GET", url);
          if (authorization) {
            xhr.setRequestHeader("Authorization", authorization);
          }
          xhr.onload = () => {
            checkHeaders(xhr.channel, `${url} with ${authorization}`);
            resolve(xhr.responseText);
          };
          xhr.onerror = reject;
          xhr.send();
        });

      Assert.equal(content.document.body.textContent, `Basic ${password}`);
      checkHeaders(docShell.currentDocumentChannel, "the page");
      Assert.equal(await load("/page"), `Basic ${password}`);
      Assert.equal(await load("/redirect"), `Basic ${password}`);
      Assert.equal(await load("/page", "Bearer token"), "Bearer token");
      Assert.equal(await load("/redirect", "Bearer token"), "Bearer token");
    });
  });
});
