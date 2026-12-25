/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { AppConstants } = ChromeUtils.importESModule(
  "resource://gre/modules/AppConstants.sys.mjs"
);

const TELEMETRY_SERVER_PREF = "toolkit.telemetry.server";
const UPLOAD_PREF = "datareporting.healthreport.uploadEnabled";
const LOCALHOST_PREF = "telemetry.fog.test.localhost_port";

// FOG needs a profile directory to put its data in.
do_get_profile();

// We want Glean to use a localhost server so we can be SURE not to send data to the outside world.
// Yes, the port spells GLEAN on a T9 keyboard, why do you ask?
Services.prefs.setIntPref(LOCALHOST_PREF, 45326);
// We need to initialize it once, otherwise operations will be stuck in the pre-init queue.
Services.fog.initializeFOG();

add_task(function test_fog_upload_only() {
  // Don't forget to point the telemetry server to localhost, or Telemetry
  // might make a non-local connection during the test run.
  Services.prefs.setStringPref(
    TELEMETRY_SERVER_PREF,
    "http://localhost/telemetry-fake/"
  );
  // Be sure to set port=-1 for faking success _before_ enabling upload.
  // Or else there's a short window where we might send something.
  Services.prefs.setIntPref(LOCALHOST_PREF, -1);
  Services.prefs.setBoolPref(UPLOAD_PREF, true);

  const value = 42;
  Glean.testOnly.meaningOfLife.set(value);
  // We specifically look at the custom ping's value because we know it
  // won't be reset by being sent.
  Assert.equal(value, Glean.testOnly.meaningOfLife.testGetValue("test-ping"));

  // Despite upload being disabled, we keep the old values around.
  Services.prefs.setBoolPref(UPLOAD_PREF, false);
  Assert.equal(value, Glean.testOnly.meaningOfLife.testGetValue("test-ping"));

  // Now, when we turn the fake upload off, we clear the stores
  Services.prefs.setIntPref(LOCALHOST_PREF, 0);
  Assert.equal(
    undefined,
    Glean.testOnly.meaningOfLife.testGetValue("test-ping")
  );
});

add_task(
  {
    // Only builds that can't send pings stop recording.
    skip_if: () =>
      (AppConstants.MOZILLA_OFFICIAL && AppConstants.MOZ_TELEMETRY_REPORTING) ||
      Services.prefs.getBoolPref("telemetry.fog.artifact_build", false),
  },
  async function test_nothing_is_recorded_without_upload() {
    do_load_child_test_harness();
    const addInChild = async amount => {
      await new Promise(resolve =>
        sendCommand(
          `Glean.testOnly.collectionDisabledCounter.add(${amount});`,
          resolve
        )
      );
      await Services.fog.testFlushAllChildren();
    };

    // This counter's ping doesn't follow the upload pref, so Glean itself would
    // record it.
    GleanPings.collectionDisabledPing.setEnabled(true);
    const counter = Glean.testOnly.collectionDisabledCounter;
    const labeled = Glean.testOnly.mabelsKitchenCounters;
    const timer = Glean.testOnly.whatTimeIsIt;

    Services.prefs.setIntPref(LOCALHOST_PREF, -1);
    const recordedTimer = timer.start();
    Services.prefs.setBoolPref(UPLOAD_PREF, false);
    Services.prefs.setIntPref(LOCALHOST_PREF, 0);

    counter.add(1);
    await addInChild(10);
    const unrecorded = labeled.unrecorded;
    unrecorded.add(1);
    const unrecordedTimers = [timer.start(), timer.start()];
    Assert.ok(unrecordedTimers[0], "Some callers use 0 for no timer");
    timer.stopAndAccumulate(recordedTimer);

    Services.prefs.setIntPref(LOCALHOST_PREF, -1);
    Assert.equal(undefined, counter.testGetValue());

    // What was looked up or started in the meantime stays usable, but records
    // nothing, not even an error.
    unrecorded.add(1);
    Assert.equal(undefined, unrecorded.testGetValue());
    Assert.equal(undefined, labeled.unrecorded.testGetValue());
    timer.stopAndAccumulate(unrecordedTimers[0]);
    timer.cancel(unrecordedTimers[1]);
    Assert.equal(undefined, timer.testGetValue());

    counter.add(2);
    await addInChild(20);
    Assert.equal(22, counter.testGetValue());
    labeled.recorded.add(3);
    Assert.equal(3, labeled.recorded.testGetValue());
    timer.stopAndAccumulate(timer.start());
    Assert.equal(1, timer.testGetValue().count);

    Services.prefs.setIntPref(LOCALHOST_PREF, 0);
    counter.add(4);
    Assert.equal(
      22,
      counter.testGetValue(),
      "What was recorded is still there"
    );
  }
);
