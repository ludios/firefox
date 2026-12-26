/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The debugger of a worker that is in a loop has to wait until the worker is in
// its event loop or in Atomics.wait, since it runs script in the worker's global.

const wdm = Cc["@mozilla.org/dom/workers/workerdebuggermanager;1"].getService(
  Ci.nsIWorkerDebuggerManager
);

const PAGE_URL = "https://example.com/browser/dom/workers/test/empty.html";
const WORKER_URL =
  "https://example.com/browser/dom/workers/test/WorkerDebugger_busy_worker.js";
const DEBUGGER_URL =
  "chrome://mochitests/content/browser/dom/workers/test/WorkerDebugger_busy_debugger.js";

function nextMessage(dbg) {
  return new Promise(resolve => {
    dbg.addListener({
      onMessage(message) {
        dbg.removeListener(this);
        resolve(message);
      },
    });
  });
}

add_task(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.worker.remoteDebugger.enabled", true]],
  });

  const registered = new Promise(resolve => {
    wdm.addListener({
      onRegister(dbg) {
        if (dbg.url == WORKER_URL) {
          wdm.removeListener(this);
          resolve(dbg);
        }
      },
    });
  });

  await BrowserTestUtils.withNewTab(PAGE_URL, async browser => {
    await SpecialPowers.spawn(browser, [WORKER_URL], url => {
      content.worker = new content.Worker(url);
    });
    const dbg = await registered;

    let message = nextMessage(dbg);
    dbg.initialize(DEBUGGER_URL);
    is(await message, "ready", "The debugger's script runs");

    message = nextMessage(dbg);
    dbg.postMessage("state");
    is(await message, "idle", "The debugger can evaluate in an idle worker");

    await SpecialPowers.spawn(browser, [], async () => {
      const busy = ContentTaskUtils.waitForEvent(content.worker, "message");
      content.worker.postMessage("start");
      await busy;
    });
    message = nextMessage(dbg);
    dbg.postMessage("state");
    is(await message, "waiting", "The debugger had to wait for the loop");

    await SpecialPowers.spawn(browser, [], () => content.worker.terminate());
  });
});
