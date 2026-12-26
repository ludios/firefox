/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

// Test that a page can't replace the stored icons of another site.

const PATH = "/browser/browser/base/content/test/browser-favicons/blank.html";
const PAGE = "https://example.com" + PATH;
const OTHER_PAGE = "https://example.org" + PATH;
const NEW_PAGE = "https://example.com/new";

function makeIcon(color) {
  return (
    "data:image/svg+xml;base64," +
    btoa(`<svg xmlns="http://www.w3.org/2000/svg" fill="${color}"/>`)
  );
}

async function sendIcon(pageUrl, originalURL, iconURL) {
  await BrowserTestUtils.withNewTab(pageUrl, async browser => {
    let stored = PlacesTestUtils.waitForNotification(
      "favicon-changed",
      events => events.some(e => e.url == pageUrl)
    );
    await SpecialPowers.spawn(browser, [originalURL, iconURL], (url, icon) => {
      content.windowGlobalChild
        .getActor("LinkHandler")
        .sendAsyncMessage("Link:SetIcon", {
          originalURL: url,
          iconURL: icon,
          canStoreIcon: true,
          beforePageShow: true,
          isRichIcon: false,
          isTabIcon: false,
        });
    });
    await stored;
  });
}

async function getStoredIcon(pageUrl) {
  let icon = await PlacesUtils.favicons.getFaviconForPage(
    Services.io.newURI(pageUrl)
  );
  return icon && new TextDecoder().decode(new Uint8Array(icon.rawData));
}

add_task(async function test_forged_icon_url() {
  registerCleanupFunction(async () => {
    await PlacesTestUtils.clearFavicons();
    await PlacesUtils.history.clear();
  });
  // Don't let the default icon interfere.
  await SpecialPowers.pushPrefEnv({
    set: [["browser.chrome.guess_favicon", false]],
  });

  for (let iconUrl of [
    "https://example.com/icon.svg",
    "https://example.com/icon.svg#fragment",
    "https://example.com/favicon.ico",
    "fake-favicon-uri:https://example.com/bookmark",
  ]) {
    await sendIcon(PAGE, iconUrl, makeIcon("green"));
    await sendIcon(OTHER_PAGE, iconUrl, makeIcon("red"));

    Assert.stringContains(
      await getStoredIcon(PAGE),
      "green",
      `The page keeps ${iconUrl}`
    );
    Assert.stringContains(
      await getStoredIcon(OTHER_PAGE),
      "red",
      "The other page has its own icon"
    );
    await PlacesTestUtils.clearFavicons();
  }

  await sendIcon(
    OTHER_PAGE,
    "https://example.com/favicon.ico",
    makeIcon("red")
  );
  is(
    await getStoredIcon(NEW_PAGE),
    null,
    "The other page can't set the default icon of the site"
  );
});
