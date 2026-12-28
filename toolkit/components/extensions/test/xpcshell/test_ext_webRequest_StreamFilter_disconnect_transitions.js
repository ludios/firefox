"use strict";

// Regression test for bug 2065230: filter.write() + filter.disconnect() from
// filter.onstart should preserve the expected order of the remaining response
// body. Data should not be reordered or dropped upon disconnect(). For more
// details, see https://bugzilla.mozilla.org/show_bug.cgi?id=2065230#c3
//
// The two failure modes are detected by the describeCorruption() helper:
// - "reordered" reproduced quite reliably without the fix.
// - "lost data" is a race condition that was much harder to trigger. To make
//    the race condition more likely to trigger, the response body required
//    compression (BODY -> DEFLATE_BYTES) and tuning of the body sizes, to make
//    the IO thread busier (spending time on decompression/inflating opposed to
//    reading from the socket; simultaneously the compressed body should be
//    sufficiently large such that the whole body does not arrive before the
//    race condition is triggered in FinishDisconnect).
//    For emphasis (already mentioned in the bugzilla comment above in more
//    detail), the race scenario was: actor thread sets state to Disconnected
//    (in StreamFilterParent::FinishDisconnect) while the IO thread runs Read()
//    (in StreamFilterParent::OnDataAvailable).
//
// The later tests do the same for filter.suspend() and filter.resume().

const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

const server = createHttpServer({ hosts: ["example.com"] });

// 1 MB of BODY consisting of 64 byte lines, DEFLATE compression, resulting in
// DEFLATE_BYTES of ~41 KB (compression ratio ~1:25).
const DEFLATE_BYTES = []; // Populated by setup_generate_body from BODY.
let BODY = "";
for (let i = 0; i < 16_384; i++) {
  // Each line is unique for ease of data corruption detection.
  BODY += `/*${String(i).padStart(8, "0").padEnd(59, "x")}*/\n`;
}

server.registerPathHandler("/big.js", (request, response) => {
  response.setStatusLine(request.httpVersion, 200, "OK");
  response.setHeader("Content-Type", "text/javascript", false);
  response.setHeader("Content-Encoding", "deflate", false);
  response.setHeader("Cache-Control", "no-store", false);
  let bos = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
    Ci.nsIBinaryOutputStream
  );
  bos.setOutputStream(response.bodyOutputStream);
  bos.writeByteArray(DEFLATE_BYTES);
});

server.registerPathHandler("/dummy", (request, response) => {
  response.setStatusLine(request.httpVersion, 200, "OK");
  response.setHeader("Content-Type", "text/html", false);
  response.write("<!DOCTYPE html>Dummy");
});

add_setup(async function setup_generate_body() {
  const inStream = new Blob([BODY]).stream();
  const csStream = inStream.pipeThrough(new CompressionStream("deflate"));
  for await (const chunk of csStream) {
    DEFLATE_BYTES.push(...chunk);
  }

  // Verify that the compression achieves the characteristics as described at
  // the top of the file; reminder: compression is merely to increase the
  // likelihood of triggering the original bug.
  const compressionRatio = BODY.length / DEFLATE_BYTES.length;
  info(`BODY size: ${BODY.length}; Compression ratio: ${compressionRatio}`);
  // If the compression ratios ever differ due to compression implementation
  // changes, try reverting the fix to bug 2065230 and see what BODY is needed
  // to still observe failures; see also describeCorruption.
  Assert.greater(compressionRatio, 24, "Expected 1:25 compression ratio");
  Assert.less(compressionRatio, 26, "Expected 1:25 compression ratio");

  // Sanity check that DEFLATE_BYTES decodes to BODY.
  const text = await ExtensionTestUtils.fetch(
    "http://example.com/dummy",
    "http://example.com/big.js?sanity_check"
  );
  // Using ok() instead of is() to avoid flooding the output with 1MB strings.
  // eslint-disable-next-line mozilla/no-comparison-or-assignment-inside-ok
  ok(text === BODY, "Sanity check: fixture decodes to expected body");
});

// For ease of debugging, when the response body is unexpected, describe what
// happened, as there may be multiple reasons for data corruption.
function describeCorruption(text, expected) {
  let i = 0;
  while (i < text.length && i < expected.length && text[i] === expected[i]) {
    i++;
  }
  // See top of this test file for an explanation of these scenarios.
  let kind = text.length === expected.length ? "reordered" : "lost data";
  return (
    `${kind}: length ${text.length} (expected ${expected.length}), ` +
    `first difference at ${i}: got ${JSON.stringify(text.substr(i, 10))}, ` +
    `expected ${JSON.stringify(expected.substr(i, 10))}`
  );
}

// Number chosen such that the test failed reliably on my machine, without
// needing to depend on --verify or --repeat. As noted at the top of the file
// the "reordered" failure reproduced quite reliably, but the "lost data"
// race condition was more rare, resulting in the need for many iterations:
const REQUESTS = 32;

async function checkFilteredBody(background, expected) {
  let extension = ExtensionTestUtils.loadExtension({
    manifest: {
      permissions: ["webRequest", "webRequestBlocking", "http://example.com/*"],
    },
    background,
  });

  await extension.startup();

  let corrupted = [];
  for (let i = 0; i < REQUESTS; ++i) {
    const text = await ExtensionTestUtils.fetch(
      "http://example.com/dummy",
      `http://example.com/big.js?n=${i}`
    );
    if (text !== expected) {
      // Collect all observed failures instead of an Assert call that would
      // fail on the first failure, to make it easier to see their prevalence
      // and the kinds of failures.
      corrupted.push(`request ${i}: ${describeCorruption(text, expected)}`);
    }
  }

  await extension.unload();

  for (let problem of corrupted) {
    info(problem);
  }
  // When this fails, check the info() printed above, from describeCorruption.
  equal(
    corrupted.length,
    0,
    `${corrupted.length}/${REQUESTS} responses were corrupted`
  );
}

add_task(async function test_disconnect_keeps_body_intact() {
  await checkFilteredBody(() => {
    const prefix = new TextEncoder().encode("/*PREFIX_FROM_FILTER_WRITE*/");
    browser.webRequest.onBeforeRequest.addListener(
      details => {
        let filter = browser.webRequest.filterResponseData(details.requestId);
        filter.onstart = () => {
          filter.write(prefix);
          filter.disconnect();
        };
        filter.onerror = () => {
          browser.test.fail(`Unexpected filter error: ${filter.error}`);
        };
      },
      { urls: ["http://example.com/big.js*"] },
      ["blocking"]
    );
  }, "/*PREFIX_FROM_FILTER_WRITE*/" + BODY);
});

// Checks the body with an extension that calls ondata(filter, data, encoder) for
// each piece of the response, and close() at its end.
async function checkBodyWithDataListener(ondata, expected) {
  const background = listener => {
    window.addEventListener("error", event => {
      browser.test.fail(`Unexpected exception: ${event.message}`);
    });
    const encoder = new TextEncoder();
    browser.webRequest.onBeforeRequest.addListener(
      details => {
        let filter = browser.webRequest.filterResponseData(details.requestId);
        filter.ondata = event => listener(filter, event.data, encoder);
        filter.onstop = () => filter.close();
        filter.onerror = () => {
          browser.test.fail(`Unexpected filter error: ${filter.error}`);
        };
      },
      { urls: ["http://example.com/big.js*"] },
      ["blocking"]
    );
  };
  info(`Checking ${ondata}`);
  await checkFilteredBody(`(${background})(${ondata})`, expected);
}

// The parent's answers to suspend() and resume() arrive while there is more data
// on its way, and at the end of the response after the notification about that.
add_task(async function test_suspend_keeps_body_intact() {
  for (const ondata of [
    (filter, data) => {
      filter.suspend();
      setTimeout(() => {
        filter.write(data);
        filter.resume();
      }, 0);
    },
    (filter, data) => {
      filter.write(data);
      filter.suspend();
      setTimeout(() => filter.resume(), 0);
    },
    (filter, data) => {
      filter.suspend();
      filter.write(data);
      filter.resume();
    },
    (filter, data) => {
      filter.suspend();
      filter.resume();
      filter.write(data);
    },
    (filter, data) => {
      filter.suspend();
      filter.resume();
      filter.suspend();
      filter.resume();
      filter.write(data);
    },
    (filter, data) => {
      filter.write(data);
      filter.suspend();
      filter.disconnect();
    },
    (filter, data) => {
      if (filter.done) {
        filter.write(data);
        return;
      }
      filter.suspend();
      setTimeout(() => {
        filter.write(data);
        filter.done = true;
        // This can call ondata before it returns.
        filter.resume();
        filter.disconnect();
      }, 0);
    },
  ]) {
    await checkBodyWithDataListener(ondata, BODY);
  }
});

add_task(async function test_stop_during_ondata() {
  server.registerPathHandler("/slow", (request, response) => {
    response.processAsync();
    do_timeout(500, () => response.finish());
  });

  let extension = ExtensionTestUtils.loadExtension({
    manifest: {
      permissions: ["webRequest", "webRequestBlocking", "http://example.com/*"],
    },
    background() {
      browser.webRequest.onBeforeRequest.addListener(
        details => {
          let filter = browser.webRequest.filterResponseData(details.requestId);
          filter.ondata = event => {
            // The notification about the end of the response arrives meanwhile.
            const xhr = new XMLHttpRequest();
            xhr.open("GET", "http://example.com/slow", false);
            xhr.send();
            filter.write(event.data);
          };
          filter.onstop = () => filter.close();
        },
        { urls: ["http://example.com/dummy?filtered"] },
        ["blocking"]
      );
    },
  });
  await extension.startup();
  equal(
    await ExtensionTestUtils.fetch(
      "http://example.com/dummy",
      "http://example.com/dummy?filtered"
    ),
    "<!DOCTYPE html>Dummy",
    "The stop event waited for the data listener"
  );
  await extension.unload();
});

add_task(async function test_close_while_suspended() {
  const finished = new Set();
  const observer = subject => {
    finished.add(subject.QueryInterface(Ci.nsIChannel).URI.spec);
  };
  Services.obs.addObserver(observer, "http-on-stop-request");

  for (const ondata of [
    (filter, data, encoder) => {
      filter.write(encoder.encode("closed"));
      filter.suspend();
      filter.close();
    },
    (filter, data, encoder) => {
      filter.suspend();
      setTimeout(() => {
        filter.write(encoder.encode("closed"));
        filter.close();
      }, 0);
    },
    (filter, data, encoder) => {
      if (filter.done) {
        return;
      }
      filter.suspend();
      setTimeout(() => {
        filter.write(encoder.encode("closed"));
        filter.done = true;
        // This can call ondata before it returns.
        filter.resume();
        filter.close();
      }, 0);
    },
  ]) {
    finished.clear();
    await checkBodyWithDataListener(ondata, "closed");
    await TestUtils.waitForCondition(
      () => finished.size >= REQUESTS,
      "The channels aren't suspended anymore"
    );
  }

  Services.obs.removeObserver(observer, "http-on-stop-request");
});

// The request has to finish when the extension's process is gone.
add_task(
  { skip_if: () => !WebExtensionPolicy.useRemoteWebExtensions },
  async function test_kill_process() {
    const processTools = Cc["@mozilla.org/processtools-service;1"].getService(
      Ci.nsIProcessToolsService
    );

    let unfinished;
    server.registerPathHandler("/unfinished", (request, response) => {
      response.processAsync();
      response.setHeader("Content-Type", "text/plain", false);
      response.write("unfinished");
      unfinished = response;
    });
    const page = await ExtensionTestUtils.loadContentPage(
      "http://example.com/dummy"
    );

    for (const onstart of [
      // The channel is suspended.
      filter => {
        filter.suspend();
        setTimeout(() => browser.test.sendMessage("ready"), 200);
      },
      // The call of suspend() arrives, but the page's main thread is too busy to
      // suspend the channel.
      filter => {
        browser.test.sendMessage("ready");
        setTimeout(() => filter.suspend(), 200);
      },
      // The call of disconnect() arrives, but this process never answers with
      // StreamFilterChild::SendFlushedData().
      filter => {
        setTimeout(() => {
          filter.disconnect();
          browser.test.sendMessage("ready");
          while (true) {
            // Wait for the end of the process.
          }
        }, 0);
      },
    ]) {
      info(`Checking ${onstart}`);
      const background = listener => {
        browser.webRequest.onBeforeRequest.addListener(
          details => {
            const filter = browser.webRequest.filterResponseData(
              details.requestId
            );
            filter.onstart = () => listener(filter);
          },
          { urls: ["http://example.com/unfinished"] },
          ["blocking"]
        );
      };
      let extension = ExtensionTestUtils.loadExtension({
        manifest: {
          permissions: [
            "webRequest",
            "webRequestBlocking",
            "http://example.com/*",
          ],
        },
        background: `(${background})(${onstart})`,
      });
      await extension.startup();
      const { osPid } =
        extension.extension.backgroundContext.xulBrowser.browsingContext
          .currentWindowGlobal;

      const rejected = Assert.rejects(
        page.fetch("http://example.com/unfinished"),
        /AbortError/,
        "The request finished"
      );
      await extension.awaitMessage("ready");
      const unblocked = page.spawn([], () => {
        const end = Date.now() + 1200;
        while (Date.now() < end) {
          // Wait.
        }
      });
      do_timeout(600, () => processTools.kill(osPid));
      await unblocked;
      await rejected;

      unfinished.finish();
      await extension.unload();
    }
    await page.close();
  }
);
