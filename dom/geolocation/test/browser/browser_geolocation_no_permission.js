/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A content process gets positions only while it has a window whose request the
// parent process allowed. The windowless geolocation service, which doesn't ask
// for permission, stands in for a compromised process here.

const GEO_URL =
  "http://mochi.test:8888/tests/dom/geolocation/test/mochitest/network_geolocation.sjs";

const PAGE_URL =
  "https://example.com/browser/dom/tests/browser/file_empty.html";

add_task(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["geo.provider.network.url", GEO_URL],
      ["geo.prompt.testing", false],
      ["dom.ipc.processPrelaunch.enabled", false],
    ],
  });
  await SpecialPowers.pushPermissions([
    { type: "geo", allow: true, context: PAGE_URL },
  ]);

  let stopped = TestUtils.topicObserved(
    "geolocation-device-events",
    (subject, data) => data == "shutdown"
  );
  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    let received = TestUtils.topicObserved(
      "geolocation-position-events",
      (subject, data) => data == "location-updated"
    );
    await SpecialPowers.spawn(browser, [], () => {
      content.positions = 0;
      content.geolocationService = Cc["@mozilla.org/geolocation;1"].getService(
        Ci.nsISupports
      );
      content.watchID = content.geolocationService.watchPosition(() => {
        content.positions++;
      });
    });
    info("Waiting until the parent process has a position");
    await received;
    is(
      await SpecialPowers.spawn(browser, [], async () => {
        // The service dispatches the calls of the listeners.
        for (let i = 0; i < 10; i++) {
          await new Promise(resolve =>
            Services.tm.dispatchToMainThread(resolve)
          );
        }
        return content.positions;
      }),
      0,
      "No position without an allowed window"
    );

    Assert.deepEqual(
      await SpecialPowers.spawn(browser, [], async () => {
        let errors = [];
        let timeout = 1000;
        await new Promise(resolve =>
          content.geolocationService.getCurrentPosition(
            resolve,
            error => {
              errors.push(error.code);
              resolve();
            },
            { timeout }
          )
        );
        // The timer of the request, if there still was one, would run first.
        await new Promise(resolve => content.setTimeout(resolve, timeout));
        return errors;
      }),
      [2],
      "The position is unavailable, which is reported once"
    );

    await SpecialPowers.spawn(browser, [], async () => {
      await new Promise((resolve, reject) =>
        content.navigator.geolocation.getCurrentPosition(resolve, reject)
      );
      await ContentTaskUtils.waitForCondition(
        () => content.positions,
        "A position after the window was allowed"
      );
      content.geolocationService.clearWatch(content.watchID);
    });
  });
  await stopped;
});
