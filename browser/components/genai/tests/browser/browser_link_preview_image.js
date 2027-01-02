/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { LinkPreview } = ChromeUtils.importESModule(
  "moz-src:///browser/components/genai/LinkPreview.sys.mjs"
);

const PAGE =
  "https://example.com/browser/browser/components/genai/tests/browser/data/pageWithImage.sjs";

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.ml.linkPreview.enabled", true],
      ["privacy.userContext.enabled", true],
    ],
  });
});

/**
 * Opens the preview of a page.
 *
 * @param {Window} win
 * @param {string} url
 * @returns {Promise<Element>} The card, once it shows the page's image
 */
async function openPreview(win, url) {
  const panel =
    win.document.getElementById(LinkPreview.linkPreviewPanelId) ??
    LinkPreview.initOrResetPreviewPanel(win, "linkpreview");
  const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
  await LinkPreview.renderLinkPreviewPanel(win, url, "context");
  await shown;

  const card = panel.querySelector("link-preview-card");
  const image = await TestUtils.waitForCondition(
    () => card.shadowRoot.querySelector(".og-card-img"),
    "Wait for the card to render"
  );
  await TestUtils.waitForCondition(
    () => image.complete && image.naturalWidth,
    "Wait for the image"
  );
  Assert.equal(image.naturalWidth, 1, "The image has its own size");
  return card;
}

function openContainerTab() {
  return BrowserTestUtils.openNewForegroundTab(gBrowser, () => {
    gBrowser.selectedTab = BrowserTestUtils.addTab(
      gBrowser,
      "https://example.com/",
      { userContextId: 1 }
    );
  });
}

async function closePreview(card) {
  const panel = card.closest("panel");
  const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
  panel.hidePopup();
  await hidden;
}

/**
 * Finds out for which containers the disk cache has a URL.
 *
 * @param {string} url
 * @returns {Promise<number[]>} The userContextIds
 */
function getContainersInDiskCache(url) {
  return new Promise(resolve => {
    const containers = [];
    Services.cache2.asyncVisitAllStorages(
      {
        onCacheStorageInfo() {},
        onCacheEntryInfo(
          uri,
          _id,
          _size,
          _alt,
          _count,
          _time,
          _end,
          _pin,
          info
        ) {
          if (uri.spec == url) {
            containers.push(info.originAttributes.userContextId);
          }
        },
        onCacheEntryVisitCompleted() {
          resolve(containers);
        },
        QueryInterface: ChromeUtils.generateQI(["nsICacheStorageVisitor"]),
      },
      true
    );
  });
}

async function waitForContainersInDiskCache(url) {
  let containers;
  await TestUtils.waitForCondition(async () => {
    containers = await getContainersInDiskCache(url);
    return containers.length;
  }, `Wait until ${url} is in the disk cache`);
  return containers;
}

add_task(async function test_image() {
  const card = await openPreview(window, `${PAGE}?normal`);
  Assert.deepEqual(
    await waitForContainersInDiskCache(`${PAGE}?image-normal`),
    [0],
    "The image is loaded without a container"
  );
  await closePreview(card);
});

add_task(async function test_private_window() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await openPreview(win, `${PAGE}?private`);
  Assert.deepEqual(
    await getContainersInDiskCache(`${PAGE}?image-private`),
    [],
    "The image stays out of the disk cache"
  );
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_container_tab() {
  const tab = await openContainerTab();
  const card = await openPreview(window, `${PAGE}?container`);
  Assert.deepEqual(
    await waitForContainersInDiskCache(`${PAGE}?image-container`),
    [1],
    "The image is loaded in the tab's container"
  );

  const newTabPromise = BrowserTestUtils.waitForNewTab(
    gBrowser,
    `${PAGE}?container`
  );
  EventUtils.synthesizeMouseAtCenter(
    card.shadowRoot.querySelector(".og-card-title a"),
    { accelKey: true },
    window
  );
  const newTab = await newTabPromise;
  Assert.equal(
    newTab.linkedBrowser.browsingContext.originAttributes.userContextId,
    1,
    "The link opens in the tab's container"
  );

  BrowserTestUtils.removeTab(newTab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_same_link_in_another_container() {
  let card = await openPreview(window, `${PAGE}?both`);
  await closePreview(card);

  const tab = await openContainerTab();
  card = await openPreview(window, `${PAGE}?both`);
  Assert.equal(card.userContextId, 1, "The card is for the tab's container");
  await closePreview(card);
  BrowserTestUtils.removeTab(tab);
});
