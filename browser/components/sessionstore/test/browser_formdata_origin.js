/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * These tests ensure that form data is only restored into documents of the
 * origin that it was collected from, also if the URL of the document
 * (about:blank, about:srcdoc, data:) doesn't tell its origin.
 */

requestLongerTimeout(2);

const PAGE = HTTPSROOT + "file_formdata_origin.html";
const OTHER_PAGE = PAGE.replace("example.com", "example.org");

const FRAMES = [
  "blank",
  "srcdoc",
  "data",
  "http",
  "sandboxedHttp",
  "sandboxedSrcdoc",
];

const ALL_RESTORED = {
  blank: "blank",
  srcdoc: "srcdoc",
  data: "data",
  http: "http",
  sandboxedHttp: "sandboxedHttp",
  // This document gets a new opaque origin with every load.
  sandboxedSrcdoc: "",
};

async function fillFrames(browser) {
  let contexts = browser.browsingContext.children;
  is(contexts.length, FRAMES.length, "all frames are there");
  for (let [i, name] of FRAMES.entries()) {
    if (name == "blank") {
      await SpecialPowers.spawn(contexts[i], [name], nameChild => {
        content.document.body.innerHTML = nameChild;
        content.document.body.dispatchEvent(
          new content.InputEvent("input", { bubbles: true })
        );
      });
    } else {
      await setPropertyOfFormField(contexts[i], "#txt", "value", name);
    }
  }
}

async function readFrames(browser) {
  let result = {};
  for (let [i, name] of FRAMES.entries()) {
    result[name] = await SpecialPowers.spawn(
      browser.browsingContext.children[i],
      [],
      () =>
        content.document.getElementById("txt")?.value ??
        content.document.body.textContent
    );
  }
  return result;
}

async function collectState() {
  let tab = BrowserTestUtils.addTab(gBrowser, PAGE);
  await promiseBrowserLoaded(tab.linkedBrowser);
  await fillFrames(tab.linkedBrowser);
  await TabStateFlusher.flush(tab.linkedBrowser);
  let state = JSON.parse(ss.getTabState(tab));
  BrowserTestUtils.removeTab(tab);
  return state;
}

async function restoreState(state) {
  let tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
  await promiseTabState(tab, state);
  let result = await readFrames(tab.linkedBrowser);
  BrowserTestUtils.removeTab(tab);
  return result;
}

function forEachFormData(formdata, callback) {
  callback(formdata);
  for (let child of formdata.children ?? []) {
    if (child) {
      forEachFormData(child, callback);
    }
  }
}

add_task(async function test_same_origin() {
  let state = await collectState();
  Assert.deepEqual(
    state.formdata.children.map(child => child.origin),
    [
      "https://example.com",
      "https://example.com",
      "moz-nullprincipal:?https://example.com",
      "https://example.com",
      "moz-nullprincipal:?https://example.com",
      "moz-nullprincipal:?https://example.com",
    ],
    "the origins were collected"
  );
  Assert.deepEqual(await restoreState(state), ALL_RESTORED, "form data");
});

add_task(async function test_reopened_and_discarded_tab() {
  let tab = BrowserTestUtils.addTab(gBrowser, PAGE);
  await promiseBrowserLoaded(tab.linkedBrowser);
  await fillFrames(tab.linkedBrowser);
  await promiseRemoveTabAndSessionState(tab);

  tab = ss.undoCloseTab(window, 0);
  await promiseTabRestored(tab);
  Assert.deepEqual(
    await readFrames(tab.linkedBrowser),
    ALL_RESTORED,
    "form data of a reopened tab"
  );

  await TabStateFlusher.flush(tab.linkedBrowser);
  await BrowserTestUtils.switchTab(gBrowser, gBrowser.tabs[0]);
  gBrowser.discardBrowser(tab, { forceDiscard: true });
  let restored = promiseTabRestored(tab);
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await restored;
  Assert.deepEqual(
    await readFrames(tab.linkedBrowser),
    ALL_RESTORED,
    "form data of a discarded tab"
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_other_origin() {
  let state = await collectState();

  // The page of the saved entry can redirect to another site when it's restored.
  state.entries = [{ url: OTHER_PAGE, triggeringPrincipal_base64 }];
  delete state.index;
  let result = await restoreState(state);
  for (let name of FRAMES) {
    is(result[name], "", `nothing was restored into the ${name} frame`);
  }
});

add_task(async function test_origin_of_precursor() {
  let state = await collectState();

  // The documents of the same URLs, but these ones have no opaque origin.
  let [, , data, , sandboxedHttp] = state.formdata.children;
  data.origin = "https://example.com";
  sandboxedHttp.origin = "https://example.com";
  Assert.deepEqual(
    await restoreState(state),
    { ...ALL_RESTORED, data: "", sandboxedHttp: "" },
    "form data"
  );
});

add_task(async function test_state_without_origin() {
  let state = await collectState();

  // Older versions saved no origin.
  forEachFormData(state.formdata, formdata => delete formdata.origin);
  Assert.deepEqual(
    await restoreState(state),
    { ...ALL_RESTORED, blank: "", srcdoc: "", data: "" },
    "form data"
  );
});
