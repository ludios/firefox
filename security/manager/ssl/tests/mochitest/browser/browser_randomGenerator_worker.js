/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The first use of the random generator in a content process initializes NSS,
// which has to happen on the main thread. When a worker is the first one to use
// it while the main thread needs it too, the two must not wait for each other.
//
// Preallocated processes have already initialized NSS, so this disables them.
// The page is cross-origin isolated, so each site gets its own process. NSS can
// still be initialized for another reason before the worker runs. Then the page
// doesn't test anything, and the next site is tried.
//
// If the page hangs, it never finishes loading and the test times out.

const PATH =
  "/browser/security/manager/ssl/tests/mochitest/browser/randomGenerator_worker.sjs";
const SITES = [
  "https://example.com",
  "https://example.org",
  "https://example.net",
];
const MAX_TRIES = 12;

add_task(async function test_worker_uses_random_generator_first() {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.ipc.processPrelaunch.enabled", false]],
  });

  let workerWaited = false;
  for (let i = 0; i < MAX_TRIES && !workerWaited; i++) {
    let url = `${SITES[i % SITES.length]}${PATH}?${i}`;
    await BrowserTestUtils.withNewTab(url, async browser => {
      let result = await SpecialPowers.spawn(browser, [], () => {
        return content.document.documentElement.dataset.worker;
      });
      info(`${url} finished loading, worker: ${result}`);
      workerWaited = result == "waiting";
    });
  }
  ok(workerWaited, "A page finished loading although its worker had to wait");
});
