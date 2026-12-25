/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Tests that a content script's sandbox notices when a pref adds or removes an
// interface name of its window, also after many reads of the name.

const WARMUP = 10000;

const CASES = [
  { pref: "dom.webaudio.enabled", name: "AudioContext" },
  { pref: "mathml.a.element.enabled", name: "MathMLAnchorElement" },
];

function makeSandbox(window) {
  return Cu.Sandbox([window], {
    sandboxPrototype: window,
    sameZoneAs: window,
    wantXrays: true,
  });
}

function read({ expr, beforeWindow, mutate, warm }) {
  beforeWindow();
  const window = createContentWindow("http://example.com/");
  const sandbox = makeSandbox(window);
  Cu.evalInSandbox(
    `
    function read() { return ${expr}; }
    function warm() { let r; for (let i = 0; i < ${WARMUP}; i++) { r = read(); } return r; }
  `,
    sandbox
  );
  if (warm) {
    sandbox.warm();
  }
  mutate();
  return sandbox.read();
}

function withPrefRestored(pref, fn) {
  const wasSet = Services.prefs.prefHasUserValue(pref);
  const original = Services.prefs.getBoolPref(pref, true);
  try {
    fn();
  } finally {
    if (wasSet) {
      Services.prefs.setBoolPref(pref, original);
    } else {
      Services.prefs.clearUserPref(pref);
    }
  }
}

add_task(function test_pref_gated_interface_enabled_after_warmup() {
  for (const { pref, name } of CASES) {
    withPrefRestored(pref, () => {
      const opts = {
        expr: `typeof ${name}`,
        beforeWindow: () => Services.prefs.setBoolPref(pref, false),
        mutate: () => Services.prefs.setBoolPref(pref, true),
      };
      const cold = read({ ...opts, warm: false });
      const warm = read({ ...opts, warm: true });

      Assert.strictEqual(
        cold,
        "function",
        `control: enabling ${pref} exposes ${name} to the interpreter`
      );
      Assert.strictEqual(warm, cold, `${name}: warm read matches cold read`);
    });
  }
});

add_task(function test_pref_gated_interface_disabled_after_warmup() {
  for (const { pref, name } of CASES) {
    withPrefRestored(pref, () => {
      const opts = {
        expr: `typeof ${name}`,
        beforeWindow: () => Services.prefs.setBoolPref(pref, true),
        mutate: () => Services.prefs.setBoolPref(pref, false),
      };
      const cold = read({ ...opts, warm: false });
      const warm = read({ ...opts, warm: true });

      Assert.strictEqual(
        cold,
        "undefined",
        `control: with ${pref} off, the interpreter stops exposing ${name}`
      );

      Assert.strictEqual(
        warm,
        cold,
        `${name} is also gone after many reads when ${pref} is off`
      );
    });
  }
});
