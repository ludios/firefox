/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Tests that the GetProp.XrayCCW* CacheIR stubs, which cache getters, methods
// and missing properties of DOM xrays, notice every change that the interpreter
// notices. The interpreter also reads the property once before the change, since
// that caches methods and attributes on the xray's holder.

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
    sameZoneAs: window,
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
    function warm(x) {
      for (let i = 0; i < ${reads}; i++) {
        read(x);
      }
    }
  `,
    sandbox
  );
  Cu.evalInSandbox(setup, sandbox);
  sandbox.warm(sandbox.targets[target]);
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
];

for (const { name, before, expected, reads = WARMUP, ...options } of CASES) {
  add_task(function test_case() {
    info(name);
    before?.();
    const cold = readWith({ ...options, reads: 1 });
    before?.();
    const warm = readWith({ ...options, reads });
    Services.prefs.clearUserPref("dom.pointer-lock.enabled");
    Services.prefs.clearUserPref("dom.headingoffset.enabled");
    if (expected !== undefined) {
      Assert.equal(cold, expected, `${name}: the interpreter's result`);
    }
    Assert.equal(warm, cold, `${name}: the cached result`);
  });
}
