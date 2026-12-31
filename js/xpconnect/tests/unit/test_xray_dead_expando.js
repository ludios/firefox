/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// When an iframe goes away, a sandbox's wrapper for the expando object of its
// window is nuked before the sandbox's xray of that window. The notification
// "outer-window-nuked" comes in between.
add_task(async function test_dead_expando() {
  const browser = Services.appShell.createWindowlessBrowser(false);
  const principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(
      "http://example.com/"
    );
  browser.docShell.createAboutBlankDocumentViewer(principal, principal);
  const window = browser.document.defaultView;
  const frame = window.document.createElement("iframe");
  window.document.body.append(frame);
  const sandbox = Cu.Sandbox(["http://example.com/"], {
    sandboxPrototype: window,
    sameZoneAs: window,
    wantXrays: true,
    isWebExtensionContentScript: true,
  });
  const run = expr =>
    Cu.evalInSandbox(
      `(() => { try { return String(${expr}); } catch (e) { return String(e); } })()`,
      sandbox
    );
  Cu.evalInSandbox("var w = window.frames[0]; w.foo = 1;", sandbox);
  Assert.equal(run("Object.getPrototypeOf(w)"), "[object Window]");

  const outerId = frame.contentWindow.docShell.outerWindowID;
  const results = await new Promise(resolve => {
    Services.obs.addObserver(function observer(subject, topic) {
      if (subject.QueryInterface(Ci.nsISupportsPRUint64).data != outerId) {
        return;
      }
      Services.obs.removeObserver(observer, topic);
      resolve(
        [
          "Object.getPrototypeOf(w)",
          "Object.setPrototypeOf(w, null)",
          "w instanceof Object",
          "w.foo",
          "w.foo = 2",
          "delete w.foo",
          "Object.keys(w)",
        ].map(expr => [expr, run(expr)])
      );
    }, "outer-window-nuked");
    frame.remove();
  });
  for (const [expr, result] of results) {
    Assert.equal(result, "TypeError: can't access dead object", expr);
  }
});
