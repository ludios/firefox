/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

// Tests that the GetProp.XrayCCW* CacheIR stubs, which cache getters, methods
// and missing properties of DOM xrays, notice every change that the interpreter
// notices. The interpreter also reads the property once before the change, since
// that caches methods and attributes on the xray's holder. Reading the property
// of objects of many classes instead tests the cache of the xrays' handler.

const WARMUP = 10000;
// With more reads, a stub that never matches is thrown away.
const FEW = 15;

function readWith({
  expr,
  target = "div",
  uri = "http://example.com/",
  setup = "",
  script = "",
  change,
  reads,
  mixed = false,
  sameZone = true,
}) {
  const browser = Services.appShell.createWindowlessBrowser(false);
  const principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(uri);
  browser.docShell.createAboutBlankDocumentViewer(principal, principal);
  const window = browser.document.defaultView;
  const { document } = window;
  document.body.innerHTML = `<div id="d"></div><object id="o"></object><form id="f"></form>`;
  const sandbox = Cu.Sandbox(["http://example.com/", uri], {
    sandboxPrototype: window,
    ...(sameZone && { sameZoneAs: window }),
    wantXrays: true,
    isWebExtensionContentScript: true,
  });
  Cu.evalInSandbox(
    `
    var targets = {
      div: document.getElementById("d"),
      object: document.getElementById("o"),
      form: document.getElementById("f"),
      document,
      window,
    };
    function read(x) { return ${expr}; }
    var others = [];
    if (${mixed}) {
      others = ["a", "p", "ul", "li", "img", "input", "br", "table", "tr"].map(
        name => document.createElement(name)
      );
    }
    function warm(x) {
      for (let i = 0; i < ${reads}; i++) {
        read(x);
        others.forEach(read);
      }
    }
  `,
    sandbox
  );
  Cu.evalInSandbox(setup, sandbox);
  sandbox.warm(sandbox.targets[target]);
  if (mixed) {
    // Only tenured functions are cached.
    Cu.getJSTestingFunctions().minorgc();
    sandbox.warm(sandbox.targets[target]);
  }
  Cu.evalInSandbox(script, sandbox);
  const other = change?.(sandbox, window);
  // Unlike String(), "" + doesn't resolve a property of the sandbox's global.
  const result = Cu.evalInSandbox(
    `(x, name) => "" + read(x ?? targets[name])`,
    sandbox
  )(other, target);
  browser.close();
  return result;
}

const MISSING = "x.foo";
const BYTES = "var bytes = window.eval('bytes = new Uint8Array([1, 2, 3])')";
const RESIZABLE_BYTES = `
  var bytes = window.eval(
    "var buffer = new ArrayBuffer(4, { maxByteLength: 8 });" +
    "bytes = new Uint8Array(buffer)"
  )
`;
const DETACH =
  "window.eval('structuredClone(0, { transfer: [bytes.buffer] })')";

function message(expr) {
  return `(() => {
    try {
      return ${expr};
    } catch (e) {
      return e.message;
    }
  })()`;
}

function replaceBytesByDeadObject(sandbox) {
  const other = Cu.Sandbox([sandbox.window]);
  sandbox.bytes = Cu.evalInSandbox("[1, 2, 3]", other);
  Cu.nukeSandbox(other);
}

const CASES = [
  { name: "missing property", expr: MISSING, expected: "undefined" },
  {
    name: "expando on the xray",
    expr: MISSING,
    script: "targets.div.foo = 1",
    expected: "1",
  },
  {
    name: "expando on the prototype's xray",
    expr: MISSING,
    script: "window.Element.prototype.foo = 1",
    expected: "1",
  },
  {
    name: "expando on the xray of the window's Object.prototype",
    expr: MISSING,
    script: "window.Object.prototype.foo = 1",
    expected: "1",
  },
  {
    name: "function replaced in an expando on the prototype's xray",
    expr: "x.foo()",
    setup: "window.Element.prototype.foo = () => 1",
    script: "window.Element.prototype.foo = () => 2",
    expected: "2",
  },
  {
    name: "function with a symbol as its key replaced in an expando",
    expr: "x[key]()",
    setup: "var key = Symbol(); window.Element.prototype[key] = () => 1",
    script: "window.Element.prototype[key] = () => 2",
    expected: "2",
  },
  {
    name: "function with a symbol of another zone as its key replaced",
    expr: "x[key]()",
    setup: "var key = Symbol(); window.Element.prototype[key] = () => 1",
    script: "window.Element.prototype[key] = () => 2",
    sameZone: false,
    expected: "2",
  },
  {
    name: "getter replaced again in an expando on the prototype's xray",
    expr: MISSING,
    setup: `
      function defineFoo(name) {
        const { get } = Object.getOwnPropertyDescriptor(
          window.Element.prototype,
          name
        );
        Object.defineProperty(window.Element.prototype, "foo", {
          get,
          configurable: true,
        });
      }
      defineFoo("className");
      defineFoo("localName");
    `,
    script: "defineFoo('id')",
    expected: "d",
  },
  {
    name: "getter of another element's new prototype",
    expr: `(() => {
      try {
        return x.href;
      } catch (e) {
        return "threw";
      }
    })()`,
    setup: `
      var other = document.createElement("div");
      other.bar = targets.div.bar = 1;
      Object.setPrototypeOf(targets.div, window.HTMLAnchorElement.prototype);
    `,
    reads: FEW,
    change: s => s.other,
    expected: "undefined",
  },
  {
    name: "bare name of an expando on the window's xray",
    expr: "Foo === window.HTMLSpanElement",
    setup: "window.Foo = window.HTMLDivElement",
    script: "window.Foo = window.HTMLSpanElement",
    expected: "true",
  },
  {
    name: "bare name of an attribute",
    expr: "document === targets.document",
    expected: "true",
  },
  {
    name: "bare name of an attribute shadowed on the window's xray",
    expr: "origin",
    script: "Object.defineProperty(window, 'origin', { value: 7 })",
    expected: "7",
  },
  {
    name: "bare name of an attribute shadowed on the sandbox's global",
    expr: "origin",
    script: "globalThis.origin = 7",
    expected: "7",
  },
  {
    name: "bare name of an attribute shadowed by the page",
    expr: "origin === 7",
    script: `window.eval("Object.defineProperty(window, 'origin', { value: 7 })")`,
    expected: "false",
  },
  {
    name: "bare name of a method",
    expr: "getComputedStyle(x).position",
    script: "targets.div.style.position = 'fixed'",
    expected: "fixed",
  },
  {
    name: "bare name of a method shadowed on the window's xray",
    expr: "typeof getComputedStyle",
    script: "window.getComputedStyle = 7",
    expected: "number",
  },
  {
    name: "bare name of a method shadowed by the page",
    expr: "typeof getComputedStyle",
    script: "window.eval('getComputedStyle = 7')",
    expected: "function",
  },
  {
    name: "static attribute on another interface object",
    expr: "typeof x.supportedEntryTypes",
    setup: "warm(window.PerformanceObserver)",
    change: s => Cu.evalInSandbox("window.Element", s),
    expected: "undefined",
  },
  {
    name: "attribute of a window that isn't a secure context",
    target: "window",
    expr: "typeof x.cookieStore",
    uri: "https://example.com/",
    change: s => {
      s.other = createContentWindow("http://example.com/");
      return Cu.evalInSandbox("other", s);
    },
    expected: "undefined",
  },
  {
    name: "expando on a prototype behind a method that a pref enables",
    expr: "typeof x.requestPointerLock",
    before: () => Services.prefs.setBoolPref("dom.pointer-lock.enabled", false),
    setup: "window.Node.prototype.requestPointerLock = 1",
    change: () => {
      Services.prefs.setBoolPref("dom.pointer-lock.enabled", true);
    },
    expected: "function",
  },
  {
    name: "attribute that touch simulation enables",
    expr: "typeof x.ontouchstart",
    change: (s, window) => {
      window.browsingContext.touchEventsOverride = "enabled";
    },
    expected: "object",
  },
  {
    name: "property of the sandbox's own Object.prototype",
    expr: MISSING,
    script: "Object.prototype.foo = 1",
  },
  {
    name: "new prototype",
    expr: MISSING,
    script: "Object.setPrototypeOf(targets.div, { foo: 1 })",
    expected: "1",
  },
  {
    name: "new prototype further up",
    expr: MISSING,
    script: "Object.setPrototypeOf(window.Element.prototype, { foo: 1 })",
    expected: "1",
  },
  {
    name: "scripted proxy as the new prototype further up",
    expr: MISSING,
    script: `Object.setPrototypeOf(
      window.Element.prototype,
      new Proxy({}, { get: () => 1 })
    )`,
    expected: "1",
  },
  {
    name: "property set by the page",
    expr: MISSING,
    change: (s, window) => {
      window.wrappedJSObject.eval(`
        d.foo = 1;
        Element.prototype.foo = 1;
        Object.prototype.foo = 1;
      `);
    },
    expected: "undefined",
  },
  {
    name: "element of another window",
    expr: MISSING,
    change: s => {
      const other = createContentWindow("http://example.com/");
      s.other = other;
      return Cu.evalInSandbox(
        "other.Element.prototype.foo = 1; other.document.createElement('div')",
        s
      );
    },
    expected: "1",
  },
  {
    name: "method of another element's new prototype",
    expr: "x.focus === window.HTMLElement.prototype.focus",
    setup: `
      var other = document.createElement("div");
      other.bar = targets.div.bar = 1;
      Object.setPrototypeOf(targets.div, window.SVGElement.prototype);
    `,
    reads: FEW,
    change: s => s.other,
    expected: "true",
  },
  {
    name: "method",
    expr: "x.getAttribute('id')",
    expected: "d",
  },
  {
    name: "method shadowed on the xray",
    expr: "x.getAttribute('id')",
    script: "targets.div.getAttribute = () => 'new'",
    expected: "new",
  },
  {
    name: "method replaced on the prototype's xray",
    expr: "x.getAttribute('id')",
    script: "window.Element.prototype.getAttribute = () => 'new'",
    expected: "new",
  },
  {
    name: "method shadowed on a nearer prototype's xray",
    expr: "x.getAttribute('id')",
    script: "window.HTMLElement.prototype.getAttribute = () => 'new'",
    expected: "new",
  },
  {
    name: "method replaced by the page",
    expr: "x.getAttribute('id')",
    change: (s, window) => {
      window.wrappedJSObject.eval(`
        d.getAttribute = () => "page";
        Element.prototype.getAttribute = () => "page";
      `);
    },
    expected: "d",
  },
  {
    name: "method of an element of another window",
    expr: "x.getAttribute === window.Element.prototype.getAttribute",
    change: s => {
      s.other = createContentWindow("http://example.com/");
      return Cu.evalInSandbox("other.document.createElement('div')", s);
    },
    expected: "false",
  },
  {
    name: "method disabled by a pref",
    expr: "typeof x.requestPointerLock",
    before: () => Services.prefs.setBoolPref("dom.pointer-lock.enabled", true),
    change: () => {
      Services.prefs.setBoolPref("dom.pointer-lock.enabled", false);
    },
  },
  {
    name: "method enabled by a pref",
    expr: "typeof x.requestPointerLock",
    before: () => Services.prefs.setBoolPref("dom.pointer-lock.enabled", false),
    change: () => {
      Services.prefs.setBoolPref("dom.pointer-lock.enabled", true);
    },
    expected: "function",
  },
  {
    name: "attribute disabled by a pref",
    expr: "typeof x.headingReset",
    before: () => Services.prefs.setBoolPref("dom.headingoffset.enabled", true),
    change: () => {
      Services.prefs.setBoolPref("dom.headingoffset.enabled", false);
    },
  },
  {
    name: "named property of a document",
    target: "document",
    expr: MISSING,
    change: (s, window) => {
      window.document.body.innerHTML = "<img name=foo>";
    },
  },
  {
    name: "named property of a form",
    target: "form",
    expr: MISSING,
    change: (s, window) => {
      window.document.getElementById("f").innerHTML = "<input name=foo>";
    },
  },
  {
    name: "named property of a window",
    target: "window",
    expr: "typeof x.foo",
    change: (s, window) => {
      window.document.body.innerHTML = "<iframe name=foo></iframe>";
    },
  },
  {
    name: "element of a typed array",
    expr: "bytes[1]",
    setup: BYTES,
    script: "window.eval('bytes[1] = 7')",
    expected: "7",
  },
  {
    name: "element of another kind of typed array",
    expr: "bytes[1]",
    setup: BYTES,
    script: "bytes = window.eval('Float64Array.of(0, 0.5)')",
    expected: "0.5",
  },
  {
    name: "element out of bounds",
    expr: "bytes[1]",
    setup: BYTES,
    script: "bytes = new window.Uint8Array(1)",
    expected: "undefined",
  },
  {
    name: "element of a detached typed array",
    expr: "bytes[1]",
    setup: BYTES,
    script: DETACH,
    expected: "undefined",
  },
  {
    name: "element of a typed array that shrunk",
    expr: "bytes[2]",
    setup: RESIZABLE_BYTES,
    script: "window.eval('bytes.buffer.resize(1)')",
    expected: "undefined",
  },
  {
    name: "element of a dead object",
    expr: message("bytes[1]"),
    setup: BYTES,
    change: replaceBytesByDeadObject,
    expected: "can't access dead object",
  },
  {
    name: "length of a dead object",
    expr: message("bytes.length"),
    setup: BYTES,
    change: replaceBytesByDeadObject,
    expected: "can't access dead object",
  },
  {
    name: "length of a typed array",
    expr: "bytes.length",
    setup: BYTES,
    script: "bytes = new window.Uint8Array(1)",
    expected: "1",
  },
  {
    name: "length of a typed array that grew",
    expr: "bytes.length",
    setup: RESIZABLE_BYTES,
    script: "window.eval('bytes.buffer.resize(8)')",
    expected: "8",
  },
  {
    name: "length of a typed array that got out of bounds",
    expr: "bytes.length",
    setup: RESIZABLE_BYTES.replace("(buffer)", "(buffer, 0, 4)"),
    script: "window.eval('bytes.buffer.resize(1)')",
    expected: "0",
  },
  {
    name: "length of a detached typed array",
    expr: "bytes.length",
    setup: BYTES,
    script: DETACH,
    expected: "0",
  },
  {
    name: "length shadowed on the typed array's xray",
    expr: "bytes.length",
    setup: BYTES,
    script: "Object.defineProperty(bytes, 'length', { value: 7 })",
    expected: "7",
  },
  {
    name: "length shadowed on the prototype's xray",
    expr: "bytes.length",
    setup: BYTES,
    script: `
      Object.defineProperty(window.Uint8Array.prototype, "length", { value: 7 })
    `,
    expected: "7",
  },
  {
    name: "length of a typed array with another prototype",
    expr: "bytes.length",
    setup: BYTES,
    script: "Object.setPrototypeOf(bytes, { length: 7 })",
    expected: "7",
  },
  {
    name: "length shadowed by the page",
    expr: "bytes.length",
    setup: BYTES,
    script: `
      window.eval(\`
        Object.defineProperty(bytes, "length", { value: 7 });
        Object.defineProperty(Uint8Array.prototype, "length", { value: 7 });
      \`)
    `,
    expected: "3",
  },
  {
    name: "length of another window's typed array",
    expr: "bytes.length",
    setup: BYTES,
    change: s => {
      s.other = createContentWindow("http://example.com/");
      Cu.evalInSandbox(
        `
        bytes = new other.Uint8Array(2);
        Object.defineProperty(other.Uint8Array.prototype, "length", { value: 7 });
        `,
        s
      );
    },
    expected: "7",
  },
];

function clearPrefs() {
  Services.prefs.clearUserPref("dom.pointer-lock.enabled");
  Services.prefs.clearUserPref("dom.headingoffset.enabled");
  Services.prefs.clearUserPref("javascript.options.xray_caches");
}
registerCleanupFunction(clearPrefs);

for (const { name, before, expected, reads = WARMUP, ...options } of CASES) {
  add_task(function test_case() {
    info(name);
    before?.();
    Services.prefs.setBoolPref("javascript.options.xray_caches", false);
    const cold = readWith({ ...options, reads: 1 });
    Services.prefs.clearUserPref("javascript.options.xray_caches");
    before?.();
    const warm = readWith({ ...options, reads });
    before?.();
    const mixed = readWith({ ...options, reads: 100, mixed: true });
    clearPrefs();
    if (expected !== undefined) {
      Assert.equal(cold, expected, `${name}: the interpreter's result`);
    }
    Assert.equal(warm, cold, `${name}: the cached result`);
    Assert.equal(mixed, cold, `${name}: the result with many classes`);
  });
}

add_task(function test_realms_in_the_system_compartment() {
  const { body } = createContentWindow("http://example.com/").document;
  const sandbox = Cu.Sandbox(
    Services.scriptSecurityManager.getSystemPrincipal()
  );
  const typeInSandbox = Cu.evalInSandbox("x => typeof x.toSource", sandbox);
  const { Reflect } = Cu.getGlobalForObject(TestUtils);
  Assert.equal(typeInSandbox(body), "undefined", "sandboxes have no toSource");
  Assert.equal(
    typeof Reflect.get(body, "toSource"),
    "function",
    "system modules have toSource"
  );
});

add_task(async function test_destroyed_window() {
  const window = createContentWindow("http://example.com/");
  const sandbox = Cu.Sandbox(["http://example.com/"], {
    sandboxPrototype: window,
    sameZoneAs: window,
    wantXrays: true,
    isWebExtensionContentScript: true,
  });
  window.wrappedJSObject.eval(`
    frame = document.createElement("iframe");
    document.body.append(frame);
    div = frame.contentDocument.createElement("div");
  `);
  const getDiv = () => Cu.unwaiveXrays(window.wrappedJSObject.div);
  const read = Cu.evalInSandbox(
    "x => `${x.foo} ${x.constructor.name}`",
    sandbox
  );
  Cu.evalInSandbox(
    "x => { Object.getPrototypeOf(x).foo = 1; }",
    sandbox
  )(getDiv());
  Assert.equal(read(getDiv()), "1 HTMLDivElement", "with the frame");
  // Only tenured objects are cached.
  Cu.forceGC();
  read(getDiv());

  // This nukes the sandbox's wrappers for objects of the frame. The div gets a
  // new xray, whose prototype's xray has no expandos.
  const { innerWindowId } = window.frames[0].windowGlobalChild;
  const nuked = TestUtils.topicObserved(
    "inner-window-nuked",
    subject =>
      subject.QueryInterface(Ci.nsISupportsPRUint64).data == innerWindowId
  );
  window.wrappedJSObject.eval("frame.remove()");
  await nuked;
  Assert.equal(read(getDiv()), "undefined HTMLDivElement", "without the frame");
});
