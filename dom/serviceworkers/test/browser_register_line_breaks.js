/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The URL parser skips line breaks. But the file with the registrations has one
// string per line, so they must not get there from a content process.
add_task(async function test_line_breaks() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.serviceWorkers.testing.enabled", true]],
  });
  const root = getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  );
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(root),
    {}
  );
  const swm = Cc["@mozilla.org/serviceworkers/manager;1"].getService(
    Ci.nsIServiceWorkerManager
  );
  const registration = (
    await swm.registerForTest(
      principal,
      `${root}\nsco\rpe/`,
      `${root}emp\nty.js`
    )
  ).QueryInterface(Ci.nsIServiceWorkerRegistrationInfo);
  is(registration.scope, `${root}scope/`, "The scope has no line breaks");
  is(registration.scriptSpec, `${root}empty.js`, "Nor has the script");

  await new Promise((resolve, reject) =>
    swm.unregister(
      principal,
      { unregisterSucceeded: resolve, unregisterFailed: reject },
      registration.scope
    )
  );
});
