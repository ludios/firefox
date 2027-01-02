/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The process of a page can send any message about fullscreen. None of them may
// take away the warning or get fullscreen for a frame that isn't allowed it.

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.fullscreen.keyboard_lock.enabled", true],
      ["full-screen-api.allow-trusted-requests-only", false],
      ["full-screen-api.warning.timeout", 60000],
      ["full-screen-api.keyboardlock-warning.timeout", 60000],
    ],
  });
});

function sendMessages(target, messages) {
  return SpecialPowers.spawn(target, [messages], messages => {
    const actor = content.windowGlobalChild.getActor("DOMFullscreen");
    for (const [name, data] of messages) {
      actor.sendAsyncMessage(name, data);
    }
  });
}

async function enterFullscreen(browser) {
  const warningShown = DOMFullscreenTestUtils.waitForWarningState(
    browser,
    "onscreen"
  );
  await DOMFullscreenTestUtils.changeFullscreen(browser, true);
  await warningShown;
}

add_task(async function test_claims_to_have_left_fullscreen() {
  await BrowserTestUtils.withNewTab("https://example.com", async browser => {
    await enterFullscreen(browser);

    await SpecialPowers.spawn(browser, [], () => {
      const actor = content.windowGlobalChild.getActor("DOMFullscreen");
      actor.receiveMessage = () => {};
    });
    for (const name of ["DOMFullscreen:Exited", "DOMFullscreen:Entered"]) {
      await sendMessages(browser, [[name, {}]]);
      ok(document.fullscreenElement, `Still in fullscreen after ${name}`);
      ok(
        document.documentElement.hasAttribute("inDOMFullscreen"),
        "The toolbars are hidden"
      );
      DOMFullscreenTestUtils.checkWarningState(browser, "onscreen", name);
    }

    await SpecialPowers.spawn(browser, [], () => {
      delete content.windowGlobalChild.getActor("DOMFullscreen").receiveMessage;
    });
    await DOMFullscreenTestUtils.changeFullscreen(browser, false);
    ok(
      !document.documentElement.hasAttribute("inDOMFullscreen"),
      "The toolbars are back"
    );
    DOMFullscreenTestUtils.checkWarningState(browser, "hidden", "At the end");
  });
});

add_task(async function test_changes_keyboard_lock_all_the_time() {
  await BrowserTestUtils.withNewTab("https://example.com", async browser => {
    const lock = state => [
      "DOMFullscreen:UpdateKeyboardLock",
      { fullscreenKeyboardLock: state },
    ];
    await sendMessages(browser, [lock("browser")]);
    DOMFullscreenTestUtils.checkWarningState(
      browser,
      "hidden",
      "Without fullscreen"
    );

    await enterFullscreen(browser);
    const warning = document.getElementById("fullscreen-warning");
    const observer = new MutationObserver(() => {
      ok(false, "The warning should stay open");
    });
    observer.observe(warning, { attributeFilter: ["hidden", "onscreen"] });
    await sendMessages(browser, [
      lock("browser"),
      lock("none"),
      lock("browser"),
    ]);
    is(document.fullscreenKeyboardLock, "browser", "The keyboard is locked");
    DOMFullscreenTestUtils.checkWarningState(browser, "onscreen", "Locked");
    observer.takeRecords().forEach(() => ok(false, "The warning was closed"));
    observer.disconnect();

    await DOMFullscreenTestUtils.changeFullscreen(browser, false);
  });
});
