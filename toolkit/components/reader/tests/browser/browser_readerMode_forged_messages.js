/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

// A web process can send any message for any URL, but it mustn't be able to
// show an article as one of another site, or to find out about its icon.

ChromeUtils.defineESModuleGetters(this, {
  PlacesTestUtils: "resource://testing-common/PlacesTestUtils.sys.mjs",
});

const ARTICLE = "readerModeArticle.html";
const PAGE = getRootDirectory(gTestPath) + ARTICLE;
const OWN_URL = PAGE.replace(
  "chrome://mochitests/content",
  "https://example.com"
);
const OTHER_URL = PAGE.replace(
  "chrome://mochitests/content",
  "https://example.org"
);
const ICON =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUl" +
  "EQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function getReaderTitle(url) {
  let tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "about:blank"
  );
  let ready = BrowserTestUtils.waitForContentEvent(
    tab.linkedBrowser,
    "AboutReaderContentReady"
  );
  BrowserTestUtils.startLoadingURIString(
    tab.linkedBrowser,
    "about:reader?url=" + encodeURIComponent(url)
  );
  await ready;
  let title = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.document.querySelector(".reader-title").textContent
  );
  BrowserTestUtils.removeTab(tab);
  return title;
}

function forge(browser, name, data) {
  return SpecialPowers.spawn(browser, [name, data], (message, args) =>
    content.windowGlobalChild.getActor("AboutReader").sendQuery(message, args)
  );
}

function forgedArticle(url) {
  return {
    url,
    title: "Forged",
    content: "<p>Forged</p>",
    textContent: "Forged",
    length: 6,
    readingTimeMinsSlow: 1,
    readingTimeMinsFast: 1,
  };
}

add_task(async function test_forged_articles() {
  if (!SpecialPowers.useRemoteSubframes) {
    ok(true, "All sites share a process");
    return;
  }

  let tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, OWN_URL);
  let browser = tab.linkedBrowser;

  await forge(browser, "RedirectTo", {
    newURL: OTHER_URL,
    article: forgedArticle(OTHER_URL),
  });
  await BrowserTestUtils.withNewTab(OTHER_URL, async otherBrowser => {
    ok(
      !(await forge(otherBrowser, "Reader:GetCachedArticle", {
        url: OTHER_URL,
      })),
      "A redirect in one tab doesn't matter for another"
    );
  });
  is(
    await getReaderTitle(OTHER_URL),
    "Article title",
    "A redirect can't bring the article of another site"
  );

  await forge(browser, "RedirectTo", {
    newURL: OWN_URL,
    article: forgedArticle(OWN_URL),
  });
  is(await getReaderTitle(OWN_URL), "Forged", "But it can within the site");

  let ready = BrowserTestUtils.waitForContentEvent(
    browser,
    "AboutReaderContentReady"
  );
  await forge(browser, "Reader:EnterReaderMode", forgedArticle(OTHER_URL));
  await ready;
  is(
    await getReaderTitle(OTHER_URL),
    "Article title",
    "A page can't supply the article of another site"
  );

  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_favicon_request() {
  if (!SpecialPowers.useRemoteSubframes) {
    ok(true, "All sites share a process");
    return;
  }

  await PlacesTestUtils.addVisits([OWN_URL, OTHER_URL]);
  for (let url of [OWN_URL, OTHER_URL]) {
    await PlacesUtils.favicons.setFaviconForPage(
      Services.io.newURI(url),
      Services.io.newURI(new URL("/icon.png", url).href),
      Services.io.newURI(ICON)
    );
  }

  await BrowserTestUtils.withNewTab(OWN_URL, async browser => {
    let request = url => forge(browser, "Reader:FaviconRequest", { url });
    ok((await request(OWN_URL))?.faviconUrl, "The page gets its own icon");
    ok(!(await request(OTHER_URL)), "But not one of another site");
  });

  await PlacesUtils.history.clear();
});
