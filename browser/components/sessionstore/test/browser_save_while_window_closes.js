/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/*
 * Ensures that a save between the moment when a window closes and the moment
 * when its tabs have sent their last data doesn't prevent later saves from
 * writing that data.
 */

const URL =
  "https://example.org/document-builder.sjs?html=%3Cinput%20id=input%3E&number=";
const ORIG_STATE = SessionStore.getBrowserState();

registerCleanupFunction(async () => {
  await SessionStoreTestUtils.promiseBrowserState(ORIG_STATE);
  forgetClosedWindows();
});

/**
 * @returns {Promise<object>} What the test has typed into the tabs of the
 *   closed window, and of its tab group, according to the session file.
 */
async function getSavedInput() {
  await SessionSaver.run();
  let state = await IOUtils.readJSON(
    SessionFile.Paths.recovery,
    sessionStoreReadOptions()
  );
  let getInput = tabs =>
    tabs
      .filter(tab => tab.entries[0].url.startsWith(URL))
      .map(tab => tab.formdata?.id?.input);
  return {
    // Closed windows are saved as open ones as long as it could be a shutdown.
    window: [...state.windows, ...state._closedWindows].flatMap(win =>
      getInput(win.tabs)
    ),
    group: state.savedGroups.flatMap(group =>
      getInput(group.tabs.map(tab => tab.state))
    ),
  };
}

add_task(async function test_save_while_window_closes() {
  forgetClosedWindows();
  // Tabs only send their data when SessionStore asks for it.
  await pushPrefs(["browser.sessionstore.debug.no_auto_updates", true]);

  let win = await BrowserTestUtils.openNewBrowserWindow();
  let { gBrowser } = win;
  let tabs = [];
  for (let i = 0; i < 3; i++) {
    tabs.push(await BrowserTestUtils.openNewForegroundTab(gBrowser, URL + i));
  }
  // SessionStore modifies the data of tabs in a saved split view for each save.
  gBrowser.addTabGroup([gBrowser.addTabSplitView(tabs.slice(0, 2)), tabs[2]]);
  await TabStateFlusher.flushWindow(win);
  for (let [i, tab] of tabs.entries()) {
    await setPropertyOfFormField(
      tab.linkedBrowser,
      "#input",
      "value",
      `text ${i}`
    );
  }

  let { promise, resolve } = Promise.withResolvers();
  win.addEventListener(
    "SSWindowClosing",
    () => Services.tm.dispatchToMainThread(() => resolve(getSavedInput())),
    { once: true }
  );
  await BrowserTestUtils.closeWindow(win);
  let before = Array(3).fill(undefined);
  Assert.deepEqual(
    await promise,
    { window: before, group: before },
    "The first save is too early to have the last data of the tabs"
  );

  await TestUtils.waitForCondition(
    () => ss.getClosedWindowData()[0].tabs.at(-1).formdata,
    "Waiting for the last data of the tabs"
  );
  let after = ["text 0", "text 1", "text 2"];
  Assert.deepEqual(
    await getSavedInput(),
    { window: after, group: after },
    "The next save has the last data of the tabs"
  );

  for (let { id } of ss.getSavedTabGroups()) {
    ss.forgetSavedTabGroup(id);
  }
});
