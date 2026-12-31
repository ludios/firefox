/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { DOMFullscreenTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/DOMFullscreenTestUtils.sys.mjs"
);

DOMFullscreenTestUtils.init(this, window);

add_task(async function opening_pip_exits_fullscreen() {
  await SpecialPowers.pushPrefEnv({
    set: [["full-screen-api.exit-on.windowOpen", true]],
  });

  const tab = await BrowserTestUtils.openNewForegroundTab({
    gBrowser,
    opening: "https://example.com",
    waitForLoad: true,
  });
  const browser = tab.linkedBrowser;

  await DOMFullscreenTestUtils.changeFullscreen(browser, true);
  ok(document.fullscreen, "Browser should be in fullscreen");

  // Opening a document PiP window should exit fullscreen.
  let fullscreenExited = DOMFullscreenTestUtils.waitForFullScreenState(
    browser,
    false
  );
  const chromePiPPromise = BrowserTestUtils.waitForNewWindow();
  await SpecialPowers.spawn(browser, [], async () => {
    content.document.notifyUserGestureActivation();
    // Must use wrappedJSObject for LegacyIsCallerChromeOrNativeCode to be false
    await content.wrappedJSObject.documentPictureInPicture.requestWindow();
  });
  const chromePiP = await chromePiPPromise;
  await fullscreenExited;

  ok(!document.fullscreen, "Browser should have exited fullscreen");

  // Cleanup.
  await BrowserTestUtils.closeWindow(chromePiP);
  BrowserTestUtils.removeTab(tab);
});

// Opens a popup from the browsing context that getOpener() returns for the
// browser of the PiP window, while the page is in fullscreen.
async function testPopupFromPiPWindow(getOpener) {
  await SpecialPowers.pushPrefEnv({
    set: [["full-screen-api.exit-on.windowOpen", true]],
  });
  const [tab, chromePiP] = await newTabWithPiP();
  const opener = await getOpener(chromePiP.gBrowser.selectedBrowser);

  await DOMFullscreenTestUtils.changeFullscreen(tab.linkedBrowser, true);
  ok(document.fullscreen, "Browser should be in fullscreen");

  const fullscreenExited = DOMFullscreenTestUtils.waitForFullScreenState(
    tab.linkedBrowser,
    false
  );
  const popupPromise = BrowserTestUtils.waitForNewWindow();
  await SpecialPowers.spawn(opener, [], () => {
    content.document.notifyUserGestureActivation();
    content.wrappedJSObject.open(
      "https://example.com/",
      "_blank",
      "popup,width=300,height=200"
    );
  });
  const popup = await popupPromise;
  await fullscreenExited;
  ok(!document.fullscreen, "Browser should have exited fullscreen");

  await BrowserTestUtils.closeWindow(popup);
  await BrowserTestUtils.closeWindow(chromePiP);
  BrowserTestUtils.removeTab(tab);
}

add_task(async function popup_from_pip_exits_fullscreen() {
  await testPopupFromPiPWindow(browser => browser);
});

add_task(async function popup_from_pip_without_opener_exits_fullscreen() {
  await testPopupFromPiPWindow(async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      content.wrappedJSObject.opener = null;
    });
    return browser;
  });
});

add_task(async function popup_from_frame_in_pip_exits_fullscreen() {
  await testPopupFromPiPWindow(browser =>
    SpecialPowers.spawn(browser, [], async () => {
      const frame = content.document.createElement("iframe");
      frame.src = "https://example.org/";
      const loaded = ContentTaskUtils.waitForEvent(frame, "load");
      content.document.body.append(frame);
      await loaded;
      return frame.browsingContext;
    })
  );
});
