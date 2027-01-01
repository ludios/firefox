/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { RemoteAgent: RemoteAgentModule } = ChromeUtils.importESModule(
  "chrome://remote/content/components/RemoteAgent.sys.mjs"
);
const { WebDriverBiDi } = ChromeUtils.importESModule(
  "chrome://remote/content/webdriver-bidi/WebDriverBiDi.sys.mjs"
);

const EXPLICIT_OPTIONS = {
  entries: 1000000,
  interval: 1,
  threads: ["GeckoMain"],
};

async function withSession(allowSystemAccess, callback) {
  // The test harness always allows system access.
  Object.defineProperty(RemoteAgentModule, "allowSystemAccess", {
    configurable: true,
    value: allowSystemAccess,
  });
  const wdBiDi = new WebDriverBiDi(RemoteAgentModule);
  try {
    await wdBiDi.createSession({}, new Set(["bidi"]));
    await callback(wdBiDi.session);
  } finally {
    wdBiDi.deleteSession();
    delete RemoteAgentModule.allowSystemAccess;
  }
}

async function getRecordedFeatures(session, options) {
  await session.execute("moz:profiler", "start", options);
  const { features } = Services.profiler.activeConfiguration;
  await session.execute("moz:profiler", "stop", { discard: true });
  return features;
}

add_setup(async function () {
  // The test harness can have started it, with MOZ_PROFILER_STARTUP.
  await Services.profiler.StopProfiler();
});

add_task(async function test_presets() {
  for (const allowSystemAccess of [true, false]) {
    await withSession(allowSystemAccess, async session => {
      const features = await getRecordedFeatures(session, {
        preset: "web-developer",
      });
      ok(features.includes("js"), "The features of the preset are recorded");
      is(
        features.includes("screenshots"),
        allowSystemAccess,
        "Screenshots are only recorded with system access"
      );
    });
  }
});

add_task(async function test_explicit_features() {
  await withSession(true, async session => {
    for (const feature of ["screenshots", "default"]) {
      const features = await getRecordedFeatures(session, {
        ...EXPLICIT_OPTIONS,
        features: ["js", feature],
      });
      ok(features.includes("screenshots"), `"${feature}" has screenshots`);
    }
  });

  await withSession(false, async session => {
    for (const feature of ["screenshots", "default", "screenshots\0"]) {
      await Assert.rejects(
        session.execute("moz:profiler", "start", {
          ...EXPLICIT_OPTIONS,
          features: ["js", feature],
        }),
        /System access is required/,
        `${JSON.stringify(feature)} is refused`
      );
      ok(!Services.profiler.IsActive(), "The profiler didn't start");
    }

    const features = await getRecordedFeatures(session, {
      ...EXPLICIT_OPTIONS,
      features: ["js", "stackwalk"],
    });
    ok(features.includes("js"), "Other features don't need system access");
    ok(!features.includes("screenshots"), "There are no screenshots");
  });
});
