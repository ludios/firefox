/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// In a long list, rows get their contents when they are about to scroll into
// view.

const TAB_COUNT = 500;

let win, list;

function rows() {
  return [...list.querySelectorAll(".all-tabs-item:not(.all-tabs-group-item)")];
}

function isInView(row) {
  let { top, bottom } = list.getBoundingClientRect();
  let rect = row.getBoundingClientRect();
  return rect.bottom > top && rect.top < bottom;
}

async function checkRowsInView(message) {
  await new Promise(resolve =>
    win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))
  );
  let inView = rows().filter(isInView);
  Assert.greater(inView.length, 5, `${message}: there are rows in view`);
  Assert.deepEqual(
    inView.map(row => row.querySelector(".all-tabs-button")?.label),
    inView.map(row => row._tab.label),
    `${message}: the rows in view have the labels of their tabs`
  );
  Assert.less(
    rows().filter(row => row.hasChildNodes()).length,
    TAB_COUNT,
    `${message}: some rows have no contents yet`
  );
  let heights = rows().map(row => row.getBoundingClientRect().height);
  // The coordinates are floats, so equal heights can differ slightly. Layout
  // rounds to 1/60px.
  Assert.less(
    Math.max(...heights) - Math.min(...heights),
    0.01,
    `${message}: all rows have the same height`
  );
}

add_setup(async function () {
  win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    await BrowserTestUtils.closeWindow(win);
    TabGroupTestUtils.forgetSavedTabGroups();
  });
  for (let i = 1; i < TAB_COUNT; i++) {
    BrowserTestUtils.addTab(win.gBrowser, "https://example.com/", {
      createLazyBrowser: true,
      lazyTabTitle: `tab ${i}`,
      skipAnimation: true,
    });
  }
  win.gBrowser.addTabGroup(win.gBrowser.tabs.slice(240, 250));
  win.gBrowser.selectedTab = win.gBrowser.tabs[230];

  win.gTabsPanel.init();
  list = win.gTabsPanel.allTabsViewTabs;
  let shown = BrowserTestUtils.waitForEvent(
    win.gTabsPanel.allTabsView,
    "ViewShown"
  );
  win.document.getElementById("alltabs-button").click();
  await shown;
});

add_task(async function test_open_and_scroll() {
  await checkRowsInView("At the selected tab");
  ok(
    isInView(list.querySelector(".all-tabs-item[selected]")),
    "The row of the selected tab is in view"
  );

  list.scrollTop = 0;
  await checkRowsInView("At the start");
  list.scrollTop = list.scrollHeight / 3;
  await checkRowsInView("After scrolling far");
  list.scrollTop += list.clientHeight;
  await checkRowsInView("After scrolling one page");
});

add_task(async function test_changes_while_open() {
  let tabsInView = rows()
    .filter(isInView)
    .map(row => row._tab);
  for (let i = 0; i < 3; i++) {
    win.gBrowser.removeTabs(
      rows()
        .filter(isInView)
        .map(row => row._tab),
      { animate: false }
    );
    await checkRowsInView("After closing the tabs in view");
  }
  ok(
    tabsInView.every(tab => !tab.isConnected),
    "The tabs were closed"
  );

  win.gBrowser.addTabGroup([rows().find(isInView)._tab]);
  await win.gTabsPanel.allTabsPanel.domRefreshComplete;
  await checkRowsInView("After grouping a tab");
});

add_task(async function test_keyboard() {
  list.scrollTop = 0;
  let row = rows()[0];
  Services.focus.setFocus(
    row.querySelector(".all-tabs-button"),
    Services.focus.FLAG_BYKEY
  );
  let focusedRowIndex = () =>
    rows().indexOf(win.document.activeElement.closest(".all-tabs-item"));
  // Each row has a button that closes the tab, too.
  for (let i = 0; i < 3 * 150 && focusedRowIndex() != 150; i++) {
    EventUtils.synthesizeKey("KEY_ArrowDown", {}, win);
    if (i % 10 == 9) {
      await new Promise(resolve => win.requestAnimationFrame(resolve));
    }
  }
  is(
    focusedRowIndex(),
    150,
    "The down arrow reaches rows that had no contents"
  );
});
