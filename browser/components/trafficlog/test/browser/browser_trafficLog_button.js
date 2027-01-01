/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const BUTTON_ID = "trafficlog-button";

function checkButton(win, { disabled = false, recording = false }) {
  let button = win.document.getElementById(BUTTON_ID);
  is(
    button.disabled,
    disabled,
    `Button is ${disabled ? "disabled" : "enabled"}`
  );
  is(
    button.hasAttribute("recording"),
    recording,
    `Button ${recording ? "shows" : "doesn't show"} a recording`
  );
  return button;
}

function waitForNotification(type) {
  return TestUtils.waitForCondition(
    () => gNotificationBox.getNotificationWithValue(type),
    `Notification ${type} appears`
  );
}

add_task(async function test_toggle() {
  checkButton(window, { disabled: true });

  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    let button = checkButton(window, {});
    await document.l10n.translateElements([button]);
    ok(
      button.getAttribute("tooltiptext").includes("example.com"),
      "The tooltip names the site"
    );

    button.click();
    is(Services.prefs.getStringPref(PREF_SITES), "example.com", "Recorded");
    checkButton(window, { recording: true });

    let reloaded = BrowserTestUtils.browserLoaded(browser);
    let notification = await waitForNotification(
      "trafficlog-reload example.com"
    );
    notification.buttonContainer.querySelector("button, moz-button").click();
    await reloaded;

    await BrowserTestUtils.withNewTab(`${OTHER_SERVER}?case=page`, () =>
      checkButton(window, {})
    );
    checkButton(window, { recording: true });

    button.click();
    is(Services.prefs.getStringPref(PREF_SITES), "", "No longer recorded");
    checkButton(window, {});
  });

  await stopRecording();
  let tables = await takeOnlyRecording();
  is(getCase(tables, "page").length, 1, "The reloaded page is recorded");
});

add_task(async function test_reload_notification_goes_away() {
  await BrowserTestUtils.withNewTab(PAGE, async () => {
    let button = checkButton(window, {});
    button.click();
    await waitForNotification("trafficlog-reload example.com");
    TrafficLog.setRecorded("example.com", false);
    await TestUtils.waitForCondition(
      () =>
        !gNotificationBox.getNotificationWithValue(
          "trafficlog-reload example.com"
        ),
      "Notification disappears"
    );
  });
  await stopRecording();
});

add_task(async function test_private_window() {
  let win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PAGE);
  checkButton(win, { disabled: true });
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function test_write_failure() {
  let file = PathUtils.join(gDirectory, "not-a-directory");
  await IOUtils.writeUTF8(file, "");

  for (let directory of [file, "not/a/full/path"]) {
    Services.prefs.setStringPref(PREF_DIRECTORY, directory);
    TrafficLog.setRecorded("example.com", true);
    await BrowserTestUtils.withNewTab(PAGE, async () => {
      let notification = await waitForNotification("trafficlog-failed");
      is(Services.prefs.getStringPref(PREF_SITES), "", "Recording has stopped");
      checkButton(window, {});
      gNotificationBox.removeNotification(notification, true);
    });
  }
  await IOUtils.remove(file);
  Services.prefs.setStringPref(PREF_DIRECTORY, gDirectory);
});
