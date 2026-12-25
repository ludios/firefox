/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/*
 * Changes tabs, tab groups and windows at random, and ensures that the session
 * file always has what JSON.stringify returns for the collected state. In
 * addition, browser.sessionstore.debug.validate_state makes SessionStore compare
 * the data that it reuses for lazy tabs with the tabs.
 */

const { ObjectUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/ObjectUtils.sys.mjs"
);
const { SessionSerializer } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionSerializer.sys.mjs"
);

const URL =
  "https://example.org/document-builder.sjs?html=<title>\u732b</title>";
const NUMBER_OF_SAVES = 200;
const MAX_WINDOWS = 4;
const ORIG_STATE = SessionStore.getBrowserState();

registerCleanupFunction(async () => {
  await SessionStoreTestUtils.promiseBrowserState(ORIG_STATE);
  forgetClosedWindows();
  for (let { id } of ss.getSavedTabGroups()) {
    ss.forgetSavedTabGroup(id);
  }
});

let seed = 1;

/**
 * @param {number} max
 * @returns {number} An integer below `max`.
 */
function random(max) {
  // The parameters of the MINSTD generator.
  seed = (seed * 48271) % 2147483647;
  return seed % max;
}

function pick(array) {
  return array[random(array.length)];
}

function isLazy(tab) {
  return !tab.linkedPanel;
}

let changes = {
  load(win, tab) {
    win.gBrowser.selectedTab = tab;
  },
  open(win) {
    BrowserTestUtils.addTab(win.gBrowser, `${URL}&number=${random(1000)}`);
  },
  close(win, tab) {
    if (win.gBrowser.tabs.length > 4) {
      win.gBrowser.removeTab(tab);
    }
  },
  reopen(win) {
    if (ss.getClosedTabCountForWindow(win)) {
      ss.undoCloseTab(win, 0);
    }
  },
  setValue(win, tab) {
    ss.setCustomTabValue(tab, `key${random(3)}`, `value${random(1000)}`);
  },
  deleteValue(win, tab) {
    ss.deleteCustomTabValue(tab, `key${random(3)}`);
  },
  mute(win, tab) {
    tab.toggleMuteAudio();
  },
  hide(win, tab) {
    win.gBrowser.hideTab(tab);
  },
  show(win, tab) {
    win.gBrowser.showTab(tab);
  },
  togglePinned({ gBrowser }, tab) {
    if (tab.pinned) {
      gBrowser.unpinTab(tab);
    } else {
      gBrowser.pinTab(tab);
    }
  },
  move({ gBrowser }, tab) {
    gBrowser.moveTabTo(tab, { tabIndex: random(gBrowser.tabs.length) });
  },
  moveToOtherWindow(win, tab) {
    let other = pick(getWindows());
    if (other != win && win.gBrowser.tabs.length > 4) {
      other.gBrowser.adoptTab(tab);
    }
  },
  group({ gBrowser }, tab) {
    if (!tab.pinned) {
      gBrowser.addTabGroup([tab]);
    }
  },
  addToGroup({ gBrowser }, tab) {
    if (!tab.pinned && gBrowser.tabGroups.length) {
      pick(gBrowser.tabGroups).addTabs([tab]);
    }
  },
  ungroup({ gBrowser }, tab) {
    if (tab.group) {
      gBrowser.ungroupTab(tab);
    }
  },
  split({ gBrowser }, tab) {
    let tabs = [tab, pick(gBrowser.tabs)];
    if (
      tabs[0] != tabs[1] &&
      tabs.every(({ pinned, hidden, splitview, group }) => {
        return !pinned && !hidden && !splitview && !group;
      })
    ) {
      gBrowser.addTabSplitView(tabs);
    }
  },
  unsplit(win, tab) {
    tab.splitview?.unsplitTabs();
  },
  async navigate(win, tab) {
    if (tab.selected && !tab.hasAttribute("busy")) {
      await SpecialPowers.spawn(tab.linkedBrowser, [random(1000)], number =>
        content.history.pushState({}, "", `#${number}`)
      );
    }
  },
  closeWindow(win) {
    if (win != window && !random(3)) {
      win.close();
    }
  },
  async reopenWindow() {
    if (ss.getClosedWindowCount() && getWindows().length < MAX_WINDOWS) {
      await promiseWindowRestored(ss.undoCloseWindow(0));
    }
  },
};

function getWindows() {
  return [...BrowserWindowIterator()].filter(win => !win.closed);
}

add_task(async function test_random_changes() {
  requestLongerTimeout(3);
  await pushPrefs(
    ["browser.sessionstore.restore_on_demand", true],
    ["browser.sessionstore.restore_tabs_lazily", true],
    ["browser.sessionstore.interval", 0],
    ["browser.sessionstore.interval.idle", 0],
    ["browser.tabs.splitView.enabled", true]
  );

  let expected = [];
  let completedWrites = 0;
  let countWrite = () => completedWrites++;
  const WRITE_COMPLETE = "sessionstore-state-write-complete";
  Services.obs.addObserver(countWrite, WRITE_COMPLETE);
  let frozenTabs = 0;
  let { serialize } = SessionSerializer.prototype;
  SessionSerializer.prototype.serialize = function (state, options) {
    expected.push(JSON.stringify(state));
    frozenTabs += state.windows
      .flatMap(win => win.tabs)
      .filter(Object.isFrozen).length;
    return serialize.call(this, state, options);
  };
  registerCleanupFunction(() => {
    SessionSerializer.prototype.serialize = serialize;
    Services.obs.removeObserver(countWrite, WRITE_COMPLETE);
  });

  for (let i = 0; i < 2; i++) {
    let win = await BrowserTestUtils.openNewBrowserWindow();
    let tabs = Array.from({ length: 12 }, (_, index) => ({
      entries: [
        {
          url: `${URL}&number=${index}`,
          title: index % 2 ? "\u732b" : "caf\u00e9",
          triggeringPrincipal_base64,
        },
      ],
      image: `data:image/svg+xml,<svg><!--${`${index % 5}`.repeat(300)}--></svg>`,
    }));
    await setWindowState(win, { windows: [{ tabs, selected: 1 }] }, true);
  }

  for (let i = 0; i < NUMBER_OF_SAVES; i++) {
    let names = [];
    for (let j = random(4); j >= 0; j--) {
      let win = pick(getWindows());
      let { tabs } = win.gBrowser;
      let lazyTabs = tabs.filter(isLazy);
      let name = pick(Object.keys(changes));
      names.push(name);
      await changes[name](
        win,
        pick(lazyTabs.length && random(4) ? lazyTabs : tabs)
      );
    }

    // Another save can still be in progress.
    let previousWrites = expected.length;
    SessionSaver.cancel();
    SessionSaver.runDelayed(0);
    do {
      await TestUtils.topicObserved(WRITE_COMPLETE);
    } while (
      expected.length == previousWrites ||
      completedWrites < expected.length
    );
    let written = await IOUtils.readJSON(
      SessionFile.Paths.recovery,
      sessionStoreReadOptions()
    );
    SessionSerializer.expandIcons(written);
    Assert.ok(
      ObjectUtils.deepEqual(written, JSON.parse(expected.at(-1))),
      `The file is up to date after: ${names.join(", ")}`
    );
  }
  Assert.greater(frozenTabs, 0, "The JSON of some tabs was reused");

  await promiseAllButPrimaryWindowClosed();
});
