/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

// Tests that the stub which caches bare global names in a content script's
// sandbox finds the same as a cold read after a change.

const WARMUP = 10000;

function makeSandbox(window) {
  return Cu.Sandbox([window], {
    sandboxPrototype: window,
    sameZoneAs: window,
    wantXrays: true,
  });
}

/**
 * Evaluate `expr` in a fresh sandbox after running `mutate` on it.
 *
 * @param {boolean} warm  Whether to warm the read up first (so Ion attaches).
 */
function readWith(expr, mutate, warm) {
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
  if (mutate) {
    mutate(sandbox, window);
  }
  return sandbox.read();
}

/**
 * Assert that the warm (potentially stubbed) read agrees with the cold
 * (interpreter) read, and optionally that both equal an expected value.
 */
function assertWarmMatchesCold(name, expr, mutate, expected = undefined) {
  const cold = readWith(expr, mutate, /* warm = */ false);
  const warm = readWith(expr, mutate, /* warm = */ true);
  Assert.strictEqual(warm, cold, `${name}: warm read matches cold read`);
  if (expected !== undefined) {
    Assert.strictEqual(warm, expected, `${name}: value is as expected`);
  }
}

add_task(function test_baseline_identity() {
  const window = createContentWindow("http://example.com/");
  const sandbox = makeSandbox(window);
  Cu.evalInSandbox(
    `
    function read() { return HTMLInputElement; }
    function warm() { let r; for (let i = 0; i < ${WARMUP}; i++) { r = read(); } return r; }
  `,
    sandbox
  );
  sandbox.warm();
  Assert.strictEqual(
    sandbox.read(),
    window.HTMLInputElement,
    "warm sandbox read returns the window's constructor"
  );
  Assert.strictEqual(
    sandbox.read(),
    sandbox.read(),
    "repeated reads are identical"
  );
});

add_task(function test_own_property_shadowing() {
  assertWarmMatchesCold(
    "own-property shadowing",
    "HTMLInputElement",
    sandbox =>
      Cu.evalInSandbox("var HTMLInputElement = 'shadowed';", sandbox),
    "shadowed"
  );
});

add_task(function test_lexical_shadowing() {
  assertWarmMatchesCold(
    "lexical shadowing",
    "HTMLInputElement",
    sandbox => Cu.evalInSandbox("let HTMLInputElement = 'lexical';", sandbox),
    "lexical"
  );
});

add_task(function test_object_valued_expando_swap() {
  const expr = "objExpando.tag";
  const setup = sandbox =>
    Cu.evalInSandbox(
      `this.__proto__.objExpando = { tag: "B" };`,
      sandbox
    );
  const window = createContentWindow("http://example.com/");
  const sandbox = makeSandbox(window);
  Cu.evalInSandbox(
    `
    this.__proto__.objExpando = { tag: "A" };
    function read() { return ${expr}; }
    function warm() { let r; for (let i = 0; i < ${WARMUP}; i++) { r = read(); } return r; }
  `,
    sandbox
  );
  sandbox.warm();
  Assert.strictEqual(sandbox.read(), "A", "warm read sees the first expando");
  setup(sandbox);
  Assert.strictEqual(
    sandbox.read(),
    "B",
    "expando swap after warmup is observed"
  );
});

add_task(function test_waived_window_redefinition() {
  const mutate = (_sandbox, window) => {
    const waived = Cu.waiveXrays(window);
    Object.defineProperty(waived, "HTMLInputElement", {
      value: "redefined",
      configurable: true,
      writable: true,
    });
  };
  // Read a primitive projection: each readWith() builds its own window, so the
  // constructor objects are legitimately different identities even when the
  // behaviour is identical. `typeof` still distinguishes the failure we care
  // about, since the redefinition would surface as a string.
  const expr = "typeof HTMLInputElement";
  const cold = readWith(expr, mutate, /* warm = */ false);
  const warm = readWith(expr, mutate, /* warm = */ true);
  Assert.strictEqual(warm, cold, "warm read matches cold read");
  Assert.strictEqual(
    warm,
    "function",
    "Xray still exposes the original API, not the content redefinition"
  );
});

add_task(function test_waived_window_deletion() {
  const mutate = (_sandbox, window) => {
    const waived = Cu.waiveXrays(window);
    delete waived.HTMLInputElement;
  };
  const expr = "typeof HTMLInputElement";
  const cold = readWith(expr, mutate, /* warm = */ false);
  const warm = readWith(expr, mutate, /* warm = */ true);
  Assert.strictEqual(
    warm,
    cold,
    `deletion on waived window: warm read matches cold read (${cold})`
  );
});

add_task(function test_non_constructor_globals() {
  // Non-WebIDL-constructor globals reached through the sandbox proxy must also
  // read correctly, whether or not a stub attaches for them.
  for (const expr of ["typeof document", "typeof location", "typeof Math"]) {
    assertWarmMatchesCold(`global ${expr}`, expr, null);
  }
});

add_task(function test_missing_name_still_throws() {
  const window = createContentWindow("http://example.com/");
  const sandbox = makeSandbox(window);
  Cu.evalInSandbox(
    `
    function read() { try { return noSuchGlobalNameHere; } catch (e) { return e.name; } }
    function warm() { let r; for (let i = 0; i < ${WARMUP}; i++) { r = read(); } return r; }
  `,
    sandbox
  );
  sandbox.warm();
  Assert.strictEqual(
    sandbox.read(),
    "ReferenceError",
    "an unresolvable name still throws ReferenceError when warm"
  );
});

function createNavigableContentWindow(uri) {
  const principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(uri);
  const webnav = Services.appShell.createWindowlessBrowser(false);
  webnav.docShell.createAboutBlankDocumentViewer(principal, principal);
  return {
    webnav,
    window: webnav.document.defaultView,
    navigate() {
      webnav.docShell.createAboutBlankDocumentViewer(principal, principal);
    },
  };
}

function setupReader(window, warm) {
  const sandbox = makeSandbox(window);
  Cu.evalInSandbox(
    `
    function read() { try { return HTMLInputElement; } catch (e) { return e.name; } }
    function warm() { let r; for (let i = 0; i < ${WARMUP}; i++) { r = read(); } return r; }
  `,
    sandbox
  );
  if (warm) {
    sandbox.warm();
  }
  return sandbox;
}

add_task(function test_navigation_of_window_proxy() {
  // The sandbox prototype is an Xray to the WindowProxy, which resolves against
  // whatever inner window is current. Navigating swaps the inner window while
  // leaving the Xray, the sandbox shape and the pref generation untouched.
  for (const warm of [false, true]) {
    const { webnav, window, navigate } = createNavigableContentWindow(
      "http://example.com/"
    );
    const sandbox = setupReader(window, warm);
    const before = sandbox.read();
    Assert.strictEqual(before, window.HTMLInputElement, `warm=${warm}: before`);

    navigate();
    Assert.notStrictEqual(
      window.HTMLInputElement,
      before,
      `control (warm=${warm}): navigation produced a new inner window`
    );
    Assert.strictEqual(
      sandbox.read(),
      window.HTMLInputElement,
      `warm=${warm}: read after navigation sees the new inner window`
    );
    webnav.close();
  }
});

add_task(async function test_window_destroyed_nukes_xray() {
  // Destroying the window nukes wrappers from non-web compartments into it,
  // including the sandbox's Xray, but leaves the (expanded-principal) sandbox
  // itself scriptable. The Xray keeps its identity and reserved slots.
  //
  // The nuke happens asynchronously, and without this any GC while waiting
  // for it would discard the warm stub before it can be tested.
  Cu.getJSTestingFunctions().gcPreserveCode();
  const results = {};
  for (const warm of [false, true]) {
    const { webnav, window } = createNavigableContentWindow(
      "http://example.com/"
    );
    const sandbox = setupReader(window, warm);
    Assert.equal(typeof sandbox.read(), "function", `warm=${warm}: before`);

    webnav.close();
    await TestUtils.waitForCondition(
      () => Cu.isDeadWrapper(window),
      "window wrappers are nuked"
    );
    results[warm] = sandbox.read();
  }
  Assert.strictEqual(
    results[false],
    "TypeError",
    "control: the interpreter throws on the dead Xray"
  );
  Assert.strictEqual(
    results[true],
    results[false],
    "warm read matches cold read after the Xray is nuked"
  );
});
