// See https://bugzilla.mozilla.org/show_bug.cgi?id=1273251
"use strict";

add_task(async function() {
  let webnav = Services.appShell.createWindowlessBrowser(false);

  let docShell = webnav.docShell;

  docShell.createAboutBlankDocumentViewer(null, null);

  let window = webnav.document.defaultView;
  let unwrapped = Cu.waiveXrays(window);

  window.document.body.innerHTML = '<div id="foo"></div>';

  equal(window.foo, undefined, "Should not have named X-ray property access");
  equal(typeof unwrapped.foo, "object", "Should always have non-X-ray named property access");

  const namedProperties = Object.getPrototypeOf(Object.getPrototypeOf(window));
  namedProperties.bar = 1;
  equal(window.bar, 1, "Should have an expando");
  equal(unwrapped.bar, undefined, "Should not show the expando to the page");

  webnav.close();
});

