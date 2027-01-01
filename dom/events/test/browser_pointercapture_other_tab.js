/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const MOUSE_EVENTS = ["mousemove", "mousedown", "mouseup"];

const PAGE =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "file_empty.html";
const OTHER_PAGE = PAGE.replace("example.com", "example.org");

// Captures the pointer in the content process. The parent doesn't know about the
// press, so it has nothing to release the capture for.
function capturePointer(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    const target = content.document.documentElement;
    const captured = new Promise(resolve => {
      target.addEventListener(
        "pointerdown",
        event => {
          target.setPointerCapture(event.pointerId);
          resolve(target.hasPointerCapture(event.pointerId));
        },
        { once: true }
      );
    });
    content.synthesizeMouseEvent(
      "mousedown",
      20,
      20,
      { button: 0, buttons: 1 },
      {}
    );
    return captured;
  });
}

// The tab switcher keeps the previous tab active for a moment.
function waitUntilInactive(browser) {
  return TestUtils.waitForCondition(
    () => !browser.browsingContext.isActive,
    "The background tab is inactive"
  );
}

async function checkEventsOfSelectedTab(background) {
  const selected = gBrowser.selectedBrowser;
  const received = [];
  for (const [name, browser] of Object.entries({ background, selected })) {
    for (const type of MOUSE_EVENTS) {
      BrowserTestUtils.addContentEventListener(
        browser,
        type,
        () => received.push(`${type} in the ${name} tab`),
        { capture: true }
      );
    }
  }
  for (const type of MOUSE_EVENTS) {
    EventUtils.synthesizeMouse(selected, 20, 20, { type });
  }
  await TestUtils.waitForCondition(
    () => received.length >= MOUSE_EVENTS.length,
    "The events arrived"
  );
  Assert.deepEqual(
    received,
    MOUSE_EVENTS.map(type => `${type} in the selected tab`),
    "Only the selected tab got the events"
  );
}

add_task(async function test_capture_before_tab_is_hidden() {
  await BrowserTestUtils.withNewTab(PAGE, async background => {
    ok(await capturePointer(background), "Captured the pointer");
    await BrowserTestUtils.withNewTab(OTHER_PAGE, async () => {
      await waitUntilInactive(background);
      await checkEventsOfSelectedTab(background);
    });
  });
});

add_task(async function test_capture_from_background_tab() {
  await BrowserTestUtils.withNewTab(PAGE, async background => {
    await BrowserTestUtils.withNewTab(OTHER_PAGE, async () => {
      await waitUntilInactive(background);
      ok(await capturePointer(background), "Captured the pointer");
      await checkEventsOfSelectedTab(background);
    });
  });
});
