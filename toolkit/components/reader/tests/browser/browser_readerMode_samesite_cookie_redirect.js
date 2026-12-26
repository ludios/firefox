/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const TEST_ORIGIN = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "http://example.com"
);

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

add_task(async function test_ss_cookie_redirect() {
  // Set the samesite cookie
  let tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_ORIGIN + "setSameSiteCookie.html"
  );
  BrowserTestUtils.removeTab(tab);

  let server = new HttpServer();
  server.start(-1);
  server.registerPathHandler("/foo", (request, response) => {
    response.setStatusLine(request.httpVersion, 302, "Found");
    response.setHeader("Location", TEST_ORIGIN + "getCookies.sjs");
  });
  registerCleanupFunction(() => server.stop());
  const { primaryPort, primaryHost } = server.identity;
  const serverURL = `http://${primaryHost}:${primaryPort}/foo`;

  // Now open `getCookies.sjs` but via a redirect:
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let loaded = BrowserTestUtils.waitForContentEvent(
      browser,
      "AboutReaderContentReady"
    );
    BrowserTestUtils.startLoadingURIString(
      browser,
      "about:reader?url=" + encodeURIComponent(serverURL)
    );
    await loaded;
    await SpecialPowers.spawn(browser, [], () => {
      is(
        content.document.getElementById("cookieSpan").textContent,
        "",
        "Shouldn't get cookies."
      );
    });
  });
});

add_task(async function test_redirect_to_https() {
  // Only with this, reader mode has the cookies of the page.
  await SpecialPowers.pushPrefEnv({
    set: [["privacy.firstparty.isolate", true]],
  });
  // Another process has to load the new URL.
  const httpsURL = TEST_ORIGIN.replace("http:", "https:") + "getCookies.sjs";
  await BrowserTestUtils.withNewTab(
    TEST_ORIGIN.replace("http:", "https:") + "setSameSiteCookie.html",
    () => {}
  );
  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let loaded = BrowserTestUtils.waitForContentEvent(
      browser,
      "AboutReaderContentReady"
    );
    BrowserTestUtils.startLoadingURIString(
      browser,
      "about:reader?url=" +
        encodeURIComponent(`${TEST_ORIGIN}redirect.sjs?${httpsURL}`)
    );
    await loaded;
    is(
      browser.currentURI.spec,
      "about:reader?url=" + encodeURIComponent(httpsURL),
      "The reader has the new URL"
    );
    await SpecialPowers.spawn(browser, [], () => {
      is(
        content.document.getElementById("cookieSpan").textContent,
        "",
        "Should have the article, without cookies."
      );
    });
  });
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_redirect_to_site_that_needs_cookies() {
  let server = new HttpServer();
  server.start(-1);
  registerCleanupFunction(() => server.stop());
  const serverURL = `http://localhost:${server.identity.primaryPort}`;
  const redirect = (response, url) => {
    response.setStatusLine("1.1", 302, "Found");
    response.setHeader("Location", url);
  };
  server.registerPathHandler("/article", (request, response) => {
    if (!request.hasHeader("Cookie")) {
      redirect(response, `${TEST_ORIGIN}redirect.sjs?${serverURL}/cookie`);
      return;
    }
    response.setHeader("Content-Type", "text/html");
    response.write("<p id=text>An article</p>");
  });
  server.registerPathHandler("/cookie", (request, response) => {
    response.setHeader("Set-Cookie", "foo=bar");
    redirect(response, `${serverURL}/article`);
  });

  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    let loaded = Promise.race([
      BrowserTestUtils.waitForContentEvent(browser, "AboutReaderContentReady"),
      BrowserTestUtils.waitForContentEvent(browser, "AboutReaderContentError"),
    ]);
    BrowserTestUtils.startLoadingURIString(
      browser,
      "about:reader?url=" +
        encodeURIComponent(`${TEST_ORIGIN}redirect.sjs?${serverURL}/article`)
    );
    await loaded;
    await SpecialPowers.spawn(browser, [], () => {
      is(
        content.document.getElementById("text")?.textContent,
        "An article",
        "The reader has the article"
      );
    });
  });
});
