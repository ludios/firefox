/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Test that the origin of a notification with a displayURI is visible.
add_task(async function test_origin_is_visible() {
  for (let [displayURI, origin] of [
    ["https://example.com/", "example.com"],
    ["https://example.com:8080/", "example.com:8080"],
    [null, null],
  ]) {
    let shownPromise = waitForNotificationPanel();
    let notification = PopupNotifications.show(
      gBrowser.selectedBrowser,
      "test-origin",
      "Software installation is currently disabled.",
      null,
      { label: "Enable", accessKey: "E", callback() {} },
      [],
      { displayURI: displayURI && Services.io.newURI(displayURI) }
    );
    await shownPromise;

    let element = PopupNotifications.panel.querySelector(
      ".popup-notification-origin"
    );
    is(element.getAttribute("value"), origin, "The origin is set");
    let { width, height } = element.getBoundingClientRect();
    is(width > 0 && height > 0, !!origin, "Only an origin takes up space");

    let hiddenPromise = waitForNotificationPanelHidden();
    notification.remove();
    await hiddenPromise;
  }
});
