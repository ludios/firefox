/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

do_get_profile();

const { SessionFile } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionFile.sys.mjs"
);
const { SessionSerializer } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionSerializer.sys.mjs"
);
const { TabStateCache } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/TabStateCache.sys.mjs"
);

const ICON_A = `data:image/png;base64,${"A".repeat(1000)}`;
const ICON_B = `data:image/svg+xml,<svg title="\u732b">${"B".repeat(1000)}`;

/**
 * @returns {Promise<object>} A state with tabs in all places that can have
 *   some, and with long icons.
 */
async function getState() {
  let state = await IOUtils.readJSON(
    PathUtils.join(do_get_cwd().path, "data", "sessionstore_complete.json")
  );
  let [win] = state.windows;
  let [closedTab] = win._closedTabs;
  let [group] = state.savedGroups;
  win.tabs[0].entries[0].title = 'caf\u00e9 \u732b \u{1f408} \ud800 "\\\n';
  win.tabs[0].image = ICON_A;
  win.tabs[1].image = ICON_B;
  win.tabs[2].image = null;
  win._closedTabs = [ICON_A, ICON_B, undefined].map(image => ({
    ...closedTab,
    image,
    state: { ...closedTab.state, image },
  }));
  win.closedGroups = [
    { ...group, tabs: [{ ...closedTab, image: ICON_A, permanentKey: {} }] },
  ];
  state._closedWindows = [structuredClone(win)];
  state.savedGroups.push({ ...group, tabs: structuredClone(win._closedTabs) });
  state.lastSessionState = structuredClone(state);
  return state;
}

function parse(pieces) {
  let state = JSON.parse(pieces.join(""));
  SessionSerializer.expandIcons(state);
  return state;
}

/**
 * Removes the difference between a missing and an undefined property.
 *
 * @param {object} state
 * @returns {object}
 */
function normalize(state) {
  return JSON.parse(JSON.stringify(state));
}

add_task(async function test_round_trip() {
  let state = await getState();
  let expected = normalize(state);
  let serializer = new SessionSerializer();

  let pieces = await serializer.serialize(state);
  Assert.deepEqual(normalize(parse(pieces)), expected, "Nothing is lost.");
  Assert.deepEqual(normalize(state), expected, "The state isn't modified.");

  let { _cachedObjs, windows, _closedWindows } = JSON.parse(pieces.join(""));
  Assert.deepEqual(
    _cachedObjs.map(([, icon]) => icon),
    [ICON_A, ICON_B],
    "Each icon is written once for all open tabs that share it."
  );
  for (let { tabs } of [...windows, ..._closedWindows]) {
    let [keyA, keyB] = _cachedObjs.map(([key]) => key);
    Assert.deepEqual(
      tabs.map(tab => tab.image),
      [keyA, keyB, null],
      "Tabs have the keys of their icons."
    );
  }

  Assert.deepEqual(
    await serializer.serialize(state, { canYield: false }),
    pieces,
    "The same state results in the same JSON."
  );
});

add_task(async function test_minimal_states() {
  for (let state of [
    { windows: [] },
    { windows: [{ tabs: [] }], _closedWindows: [] },
    { windows: [{ tabs: [{ entries: [] }, {}] }], session: {}, cookies: [] },
    { windows: [{ tabs: [], extData: {} }], cookies: null },
    { windows: [{ tabs: null, _closedTabs: {} }, null], savedGroups: "x" },
    { windows: [{ tabs: [null, 1, { storage: "x", entries: 0 }] }] },
    { windows: [{ tabs: Object.assign(Array(3), { 1: { entries: [] } }) }] },
    { windows: [{ tabs: [{ image: Array(1000).fill("data:") }] }] },
    { windows: [], cookies: "x", lastSessionState: false },
    "",
  ]) {
    let pieces = await new SessionSerializer().serialize(state);
    Assert.deepEqual(
      JSON.parse(pieces.join("")),
      JSON.parse(JSON.stringify(state)),
      "Missing, empty and unexpected values stay that way."
    );
  }
});

/**
 * @param {object[]} tabs
 * @returns {object}
 */
function getStateWithTabs(...tabs) {
  return { windows: [{ tabs }] };
}

add_task(async function test_frozen_tabs() {
  let count = 0;
  let scroll = {
    toJSON() {
      count++;
      return { scroll: "0,1" };
    },
  };
  let frozen = Object.freeze({ entries: [], image: ICON_A, scroll });
  let other = { ...frozen };
  let serializer = new SessionSerializer();

  let pieces = await serializer.serialize(getStateWithTabs(frozen, frozen));
  let expected = { entries: [], image: ICON_A, scroll: { scroll: "0,1" } };
  Assert.deepEqual(parse(pieces), getStateWithTabs(expected, expected));
  Assert.equal(count, 1, "The JSON of a frozen object is kept.");

  await serializer.serialize({ windows: [] });
  let { windows } = parse(
    await serializer.serialize(
      getStateWithTabs(frozen, { image: ICON_B }, { image: ICON_A })
    )
  );
  Assert.deepEqual(
    windows[0].tabs,
    [expected, { image: ICON_B }, { image: ICON_A }],
    "An icon can come back."
  );
  Assert.equal(count, 1, "The JSON of a frozen object is kept.");

  for (let index of [1, 2]) {
    other.index = index;
    let state = parse(await serializer.serialize(getStateWithTabs(other)));
    Assert.equal(
      state.windows[0].tabs[0].index,
      index,
      "The JSON of an object that can be modified isn't kept."
    );
  }
});

add_task(async function test_memory_of_frozen_tabs() {
  let { byteSize } = Cu.getJSTestingFunctions();
  let serializeTitle = async title => {
    let tab = Object.freeze({ title, extData: { key: "x".repeat(10000) } });
    let pieces = await new SessionSerializer().serialize(getStateWithTabs(tab));
    Assert.deepEqual(parse(pieces), getStateWithTabs(tab));
    return pieces.find(piece => piece.length > 10000);
  };

  let json = await serializeTitle('\u732b \u{1f408} \ud800 "\\');
  Assert.less(
    byteSize(json),
    json.length * 2,
    "A few characters don't make the string take two bytes per character."
  );

  json = await serializeTitle("\u732b".repeat(10000));
  Assert.ok(json.includes("\u732b"), "Many characters aren't escaped.");
});

add_task(async function test_changes_while_yielding() {
  let slow = {
    toJSON() {
      let start = ChromeUtils.now();
      while (ChromeUtils.now() - start < 20) {
        // Use up the time slice.
      }
      return "slow";
    },
  };
  let state = getStateWithTabs({ slow }, { index: 1 }, { image: ICON_A });
  state.windows[0]._closedTabs = [{ closedId: 1, state: { index: 1 } }];
  let expected = normalize(state);

  let isFinished = false;
  let promise = new SessionSerializer().serialize(state).then(pieces => {
    isFinished = true;
    return pieces;
  });
  await null;
  await null;
  Assert.ok(!isFinished, "The main thread can do other things.");
  let [win] = state.windows;
  win.tabs[1].index = 2;
  win.tabs[2].image = ICON_B;
  win.tabs.pop();
  win._closedTabs[0].closedId = 2;
  win._closedTabs[0].state.index = 2;
  Assert.deepEqual(
    parse(await promise),
    expected,
    "Changes that are made in the meantime aren't written."
  );
});

add_task(function test_expand_icons_errors() {
  let tabs = [{ image: "icon:1" }, { image: "icon:2" }, {}];
  for (let _cachedObjs of [42, [42], "x", [["icon:1", "data:"]]]) {
    let state = {
      windows: [{ tabs: structuredClone(tabs) }, {}],
      _cachedObjs,
    };
    SessionSerializer.expandIcons(state);
    Assert.equal(state.windows[0].tabs.length, 3, "The tabs are still there.");
  }
  SessionSerializer.expandIcons(null);

  let state = {
    windows: [null, {}, { tabs: [null, ...tabs] }],
    _cachedObjs: [["icon:1", "data:"]],
  };
  SessionSerializer.expandIcons(state);
  Assert.deepEqual(
    state,
    {
      windows: [
        null,
        {},
        { tabs: [null, { image: "data:" }, { image: "icon:2" }, {}] },
      ],
    },
    "Only keys that are in the list are replaced, also after broken windows."
  );
});

add_task(async function test_changes() {
  let key = {};
  TabStateCache.update(key, {
    history: { index: 1, entries: [{ url: "https://a.example/" }] },
    storage: { "https://a.example": { one: "1", two: "2" } },
  });
  let serializer = new SessionSerializer();
  let serialize = async (image = ICON_A) => {
    let { history, storage } = TabStateCache.get(key);
    let state = { windows: [{ tabs: [{ ...history, storage, image }] }] };
    let { windows } = parse(await serializer.serialize(state));
    return windows[0].tabs[0];
  };

  Assert.deepEqual(await serialize(), {
    index: 1,
    entries: [{ url: "https://a.example/" }],
    storage: { "https://a.example": { one: "1", two: "2" } },
    image: ICON_A,
  });

  TabStateCache.update(key, {
    historychange: {
      fromIdx: 0,
      index: 2,
      entries: [{ url: "https://a.example/2" }],
    },
    storagechange: {
      "https://a.example": { one: null, two: "" },
      "https://b.example": { three: "3" },
      "https://c.example": null,
    },
  });
  Assert.deepEqual(await serialize(ICON_B), {
    index: 2,
    entries: [{ url: "https://a.example/" }, { url: "https://a.example/2" }],
    storage: {
      "https://a.example": { two: "" },
      "https://b.example": { three: "3" },
    },
    image: ICON_B,
  });

  TabStateCache.update(key, {
    historychange: {
      fromIdx: -1,
      index: 1,
      entries: [{ url: "https://c.example/" }],
    },
    storagechange: { "https://a.example": null },
  });
  Assert.deepEqual(await serialize(), {
    index: 1,
    entries: [{ url: "https://c.example/" }],
    storage: { "https://b.example": { three: "3" } },
    image: ICON_A,
  });
});

add_task(async function test_session_file() {
  let state = await getState();
  let expected = normalize(state);
  await SessionFile.read();
  for (let i = 0; i < 2; i++) {
    await SessionFile.write(state);
    let { origin, parsed } = await SessionFile.read();
    Assert.equal(origin, "recovery", "Read the right file.");
    Assert.deepEqual(normalize(parsed), expected, "Read what was written.");
  }
  await SessionFile.wipe();
});
