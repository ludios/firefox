/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/*
 * Ensures that SessionStore collects the data of a lazy tab again after various
 * changes, and doesn't when nothing has changed.
 */

const URL_PREFIX = "https://example.com/lazy-";
const ICON =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const ORIG_STATE = SessionStore.getBrowserState();

registerCleanupFunction(async () => {
  await SessionStoreTestUtils.promiseBrowserState(ORIG_STATE);
  forgetClosedWindows();
});

/**
 * @returns {Map<string, object>} The data of the lazy tabs by URL, as collected
 *   for a save.
 */
function getTabData() {
  let tabs = SessionStore.getCurrentState().windows.flatMap(win => win.tabs);
  return new Map(
    tabs
      .map(tab => [tab.entries.at(-1)?.url, tab])
      .filter(([url]) => url?.startsWith(URL_PREFIX))
  );
}

add_task(async function test_reuse_lazy_tab_data() {
  await pushPrefs(
    ["browser.sessionstore.restore_on_demand", true],
    ["browser.sessionstore.restore_tabs_lazily", true]
  );
  let win = await BrowserTestUtils.openNewBrowserWindow();
  let { gBrowser } = win;
  await setWindowState(
    win,
    {
      windows: [
        {
          tabs: [
            { entries: [{ url: "about:blank", triggeringPrincipal_base64 }] },
            ...Array.from({ length: 6 }, (_, i) => ({
              entries: [{ url: URL_PREFIX + i, triggeringPrincipal_base64 }],
            })),
          ],
          selected: 1,
        },
      ],
    },
    true
  );

  let url = URL_PREFIX + 3;
  let otherURL = URL_PREFIX + 4;
  let tab = gBrowser.tabs[4];
  Assert.equal(tab.linkedBrowser.currentURI.spec, url, "Got the right tab");

  let group;
  let changes = {
    "Set a custom value": [
      () => SessionStore.setCustomTabValue(tab, "key", "value"),
      data => data.extData.key == "value",
    ],
    "Change the custom value": [
      () => SessionStore.setCustomTabValue(tab, "key", "other"),
      data => data.extData.key == "other",
    ],
    "Delete the custom value": [
      () => SessionStore.deleteCustomTabValue(tab, "key"),
      data => !data.extData.key,
    ],
    Mute: [() => tab.toggleMuteAudio(), data => data.muted],
    Unmute: [() => tab.toggleMuteAudio(), data => !data.muted],
    Hide: [() => gBrowser.hideTab(tab), data => data.hidden],
    Show: [() => gBrowser.showTab(tab), data => !data.hidden],
    Pin: [() => gBrowser.pinTab(tab), data => data.pinned],
    Unpin: [() => gBrowser.unpinTab(tab), data => !data.pinned],
    Group: [
      () => {
        group = gBrowser.addTabGroup([tab]);
      },
      data => data.groupId == group.id,
    ],
    Ungroup: [() => gBrowser.ungroupTab(tab), data => !data.groupId],
    "Add to a split view": [
      () => gBrowser.addTabSplitView([tab, gBrowser.tabs.at(-1)]),
      data => data.splitViewId == tab.splitview.splitViewId,
    ],
    "Remove from the split view": [
      () => tab.splitview.unsplitTabs(),
      data => !data.splitViewId,
    ],
    "Set the canonical URL": [
      () => (tab.canonicalUrl = url),
      data => data.canonicalUrl == url,
    ],
    "Remove the canonical URL": [
      () => (tab.canonicalUrl = null),
      data => !data.canonicalUrl,
    ],
    "Update the time of the last access": [
      () => tab.updateLastAccessed(1),
      data => data.lastAccessed == 1,
    ],
    "Update the cached state": [
      () =>
        TabState.update(tab.linkedBrowser.permanentKey, {
          data: { image: ICON, scroll: { scroll: "0,7" } },
        }),
      data => data.image == ICON && data.scroll.scroll == "0,7",
    ],
  };

  let before = getTabData();
  Assert.equal(before.size, 6, "All tabs are collected");
  for (let [name, [change, check]] of Object.entries(changes)) {
    info(name);
    change();
    Assert.ok(!tab.linkedPanel, "The tab is still lazy");

    let after = getTabData();
    Assert.notEqual(after.get(url), before.get(url), "The tab is collected");
    Assert.ok(check(after.get(url)), "The data is up to date");
    Assert.ok(Object.isFrozen(after.get(url)), "The data can't be modified");
    Assert.equal(getTabData().get(url), after.get(url), "The data is reused");
    Assert.equal(
      after.get(otherURL),
      before.get(otherURL),
      "The data of another tab is reused"
    );
    before = after;
  }

  info("Load the tab");
  let restored = promiseTabRestored(tab);
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await restored;
  Assert.notEqual(
    getTabData().get(url),
    getTabData().get(url),
    "The data of a loaded tab isn't reused"
  );

  await BrowserTestUtils.closeWindow(win);
});
