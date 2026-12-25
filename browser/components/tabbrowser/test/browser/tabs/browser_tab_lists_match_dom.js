/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/*
 * The tab strip caches several lists of its tabs. Make random changes to the
 * tab strip, and compare the lists to what is in the DOM after each of them.
 */

const STEPS = 400;
const MAX_TABS = 40;

/** The `gBrowser` of the window whose tab strip is changed. */
let tabbrowser;

// Change the seed to try other sequences of changes.
let randomState = 20251225;

function random(limit) {
  // The "minimal standard" generator of Park and Miller.
  randomState = (randomState * 48271) % 0x7fffffff;
  return randomState % limit;
}

function pick(array) {
  return array[random(array.length)];
}

function describe(element) {
  if (element?.localName != "tab") {
    return `<${element?.localName}>`;
  }
  let flags = ["pinned", "hidden", "selected"].filter(flag => element[flag]);
  return [element.label, ...flags].join(" ");
}

function assertSameElements(actual, expected, message) {
  if (
    actual.length == expected.length &&
    actual.every((element, i) => element == expected[i])
  ) {
    return;
  }
  Assert.deepEqual(actual.map(describe), expected.map(describe), message);
  Assert.ok(false, `${message}: different elements with the same description`);
}

function checkLists(step) {
  let { tabContainer } = tabbrowser;
  let all = [...tabContainer.querySelectorAll("tab")];
  let open = all.filter(tab => !tab.closing);
  let nonHidden = open.filter(tab => !tab.hasAttribute("hidden"));
  let visible = nonHidden.filter(tab => {
    let group = tab.closest("tab-group");
    return (
      !group?.collapsed ||
      tab.selected ||
      tab.multiselected ||
      !!tab.closest("tab-split-view-wrapper")?.querySelector("tab[selected]")
    );
  });
  let groups = [...tabContainer.querySelectorAll("tab-group")];
  let splitViews = [...tabContainer.querySelectorAll("tab-split-view-wrapper")];

  // Labels and wrappers precede their tabs in the document, too.
  let focusable = [
    ...tabContainer.querySelectorAll("tab, .tab-group-label"),
  ].filter(element => element.localName != "tab" || visible.includes(element));
  let draggable = [
    ...tabContainer.querySelectorAll(
      "tab, .tab-group-label, tab-split-view-wrapper"
    ),
  ].filter(element => {
    if (element.localName == "tab") {
      return !element.splitview && visible.includes(element);
    }
    return (
      element.localName != "tab-split-view-wrapper" ||
      element.tabs.every(tab => visible.includes(tab))
    );
  });

  assertSameElements(tabContainer.allTabs, all, `${step}: allTabs`);
  assertSameElements(tabbrowser.tabs, all, `${step}: tabbrowser.tabs`);
  assertSameElements(tabContainer.openTabs, open, `${step}: openTabs`);
  assertSameElements(
    tabContainer.nonHiddenTabs,
    nonHidden,
    `${step}: nonHiddenTabs`
  );
  assertSameElements(tabContainer.visibleTabs, visible, `${step}: visibleTabs`);
  assertSameElements(tabContainer.allGroups, groups, `${step}: allGroups`);
  assertSameElements(
    tabContainer.allSplitViews,
    splitViews,
    `${step}: allSplitViews`
  );
  assertSameElements(
    tabContainer.ariaFocusableItems,
    focusable,
    `${step}: ariaFocusableItems`
  );
  assertSameElements(
    tabContainer.dragAndDropElements,
    draggable,
    `${step}: dragAndDropElements`
  );
  // Collapsed groups can show how many more tabs they have. Mutation observers
  // remove empty groups.
  let counters = groups
    .filter(group => group.tabs.length)
    .map(group => group.overflowContainer)
    .filter(
      counter =>
        tabContainer.documentGlobal.getComputedStyle(counter).display != "none"
    );
  let scrollable = [
    ...tabContainer.querySelectorAll("tab, .tab-group-label, vbox"),
  ].filter(
    element =>
      counters.includes(element) ||
      (focusable.includes(element) && !element.pinned)
  );
  assertSameElements(
    tabContainer.arrowScrollbox._getScrollableElements(),
    scrollable,
    `${step}: scrollable elements`
  );
  assertSameElements(
    tabContainer.arrowScrollbox._getFirstAndLastScrollableElement(),
    [scrollable.at(0), scrollable.at(-1)],
    `${step}: first and last scrollable elements`
  );

  assertSameElements(
    draggable.filter((element, i) => element.elementIndex != i),
    [],
    `${step}: elements with a wrong elementIndex`
  );
  assertSameElements(
    all.filter((tab, i) => tab.index != i),
    [],
    `${step}: tabs with a wrong index`
  );
  assertSameElements(
    all.filter(tab => tab.group != tab.closest("tab-group")),
    [],
    `${step}: tabs with a wrong group`
  );
  assertSameElements(
    all.filter(tab => tab.selected),
    [tabbrowser.selectedTab],
    `${step}: selected tabs`
  );
  assertSameElements(
    all.slice(0, tabbrowser.pinnedTabCount),
    all.filter(tab => tab.pinned),
    `${step}: pinned tabs`
  );
}

// To be called after the mutation observers of the groups.
function checkLastItemsOfGroups(step) {
  for (let group of tabbrowser.tabGroups) {
    let lastTab = group.tabs.at(-1);
    assertSameElements(
      [...group.querySelectorAll("[last-tab-or-split-view]")],
      [lastTab.splitview ?? lastTab],
      `${step}: last item of a group`
    );
  }
}

let tabsAdded = 0;

const CHANGES = {
  add() {
    let { tabs } = tabbrowser;
    if (tabs.length >= MAX_TABS) {
      return;
    }
    let name = `Tab ${tabsAdded++}`;
    BrowserTestUtils.addTab(tabbrowser, `https://example.com/?${tabsAdded}`, {
      createLazyBrowser: true,
      lazyTabTitle: name,
      pinned: !random(5),
      tabIndex: random(tabs.length + 1),
    });
  },
  close(tab) {
    if (tabbrowser.openTabs.length > 5) {
      tabbrowser.removeTab(tab);
    }
  },
  closeSeveral() {
    if (tabbrowser.openTabs.length > 10) {
      let first = random(tabbrowser.openTabs.length - 3);
      tabbrowser.removeTabs(tabbrowser.openTabs.slice(first, first + 3));
    }
  },
  select(tab) {
    if (tab.visible) {
      tabbrowser.selectedTab = tab;
    }
  },
  multiselect(tab) {
    if (tab.multiselected) {
      tabbrowser.clearMultiSelectedTabs();
    } else if (tab.visible) {
      tabbrowser.addToMultiSelectedTabs(tab);
    }
  },
  move(tab) {
    tabbrowser.moveTabTo(tab, {
      tabIndex: random(tabbrowser.tabs.length),
      forceUngrouped: !random(3),
    });
  },
  moveNextTo(tab) {
    let method = pick(["moveTabBefore", "moveTabAfter"]);
    tabbrowser[method](tab, pick(tabbrowser.tabs));
  },
  moveSelected() {
    tabbrowser[pick(["moveTabForward", "moveTabBackward"])]();
  },
  moveSeveral() {
    let { tabs } = tabbrowser;
    let first = random(tabs.length);
    let elements = tabs.slice(first, first + 3).filter(tab => !tab.splitview);
    let target = pick(tabs);
    if (elements.length && !elements.includes(target)) {
      tabbrowser.moveTabsAfter(elements, target);
    }
  },
  mergeGroups() {
    let tabs = tabbrowser.tabGroups
      .slice(0, 3)
      .flatMap(group => group.tabs)
      .filter(({ splitview }) => !splitview);
    if (tabs.length) {
      tabbrowser.addTabGroup(tabs, { insertBefore: tabs[0] });
    }
  },
  pin(tab) {
    if (tab.pinned) {
      tabbrowser.unpinTab(tab);
    } else if (!tab.splitview) {
      tabbrowser.pinTab(tab);
    }
  },
  hide(tab) {
    if (tab.hidden) {
      tabbrowser.showTab(tab);
    } else {
      tabbrowser.hideTab(tab);
    }
  },
  group(tab) {
    let tabs = [tab, pick(tabbrowser.tabs)].filter(
      ({ pinned, splitview }) => !pinned && !splitview
    );
    if (tabs.length) {
      tabbrowser.addTabGroup([...new Set(tabs)], { insertBefore: tabs[0] });
    }
  },
  moveToGroup(tab) {
    let group = pick(tabbrowser.tabGroups);
    if (group) {
      tabbrowser.moveTabToExistingGroup(tab, group);
    }
  },
  moveGroup() {
    let group = pick(tabbrowser.tabGroups);
    if (group) {
      tabbrowser.moveTabTo(group, { tabIndex: random(tabbrowser.tabs.length) });
    }
  },
  ungroup(tab) {
    tabbrowser.ungroupTab(tab);
  },
  ungroupAll() {
    pick(tabbrowser.tabGroups)?.ungroupTabs();
  },
  collapse() {
    let group = pick(tabbrowser.tabGroups);
    if (group) {
      group.collapsed = !group.collapsed;
    }
  },
  split(tab) {
    let other = pick(tabbrowser.tabs);
    if (
      tab != other &&
      [tab, other].every(t => !t.pinned && !t.hidden && !t.splitview)
    ) {
      tabbrowser.addTabSplitView([tab, other], { insertBefore: tab });
    }
  },
  unsplit() {
    pick(tabbrowser.tabContainer.allSplitViews)?.unsplitTabs();
  },
};

add_task(async function test_lists_match_dom() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.tabs.closeWindowWithLastTab", false],
      ["browser.tabs.groups.enabled", true],
      ["browser.tabs.splitView.enabled", true],
    ],
  });
  let win = await BrowserTestUtils.openNewBrowserWindow();
  tabbrowser = win.gBrowser;
  for (let i = 0; i < 25; i++) {
    CHANGES.add();
  }
  checkLists("After adding tabs");

  let names = Object.keys(CHANGES);
  for (let i = 0; i < STEPS; i++) {
    let name = pick(names);
    let tab = pick(tabbrowser.tabs);
    let step = `Step ${i}, ${name} (${describe(tab)})`;
    CHANGES[name](tab);
    checkLists(step);
    // Mutation observers remove empty groups and split views.
    await Promise.resolve();
    checkLists(`${step}, after microtasks`);
    checkLastItemsOfGroups(step);
    if (i % 20 == 0) {
      await TestUtils.waitForTick();
      checkLists(`${step}, later`);
    }
  }
  Assert.greater(tabsAdded, 25, `Compared the lists after ${STEPS} changes`);
  tabbrowser = null;
  await BrowserTestUtils.closeWindow(win);
  TabGroupTestUtils.forgetSavedTabGroups();
});
