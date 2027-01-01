/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * Records what a page of example.com does.
 *
 * @param {(browser: MozBrowser) => Promise<void>} callback
 * @returns {Promise<object>} The tables of the recording.
 */
async function recordTab(callback) {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    TrafficLog.setRecorded("example.com", true);
    await callback(browser);
  });
  await stopRecording();
  return takeOnlyRecording();
}

add_task(async function test_page() {
  let browserId;
  let started = Date.now() * 1000;
  TrafficLog.setRecorded("example.com", true);
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    browserId = browser.browserId;
    await fetchIn(browser, `${OTHER_SERVER}?case=gzip`);
  });
  await BrowserTestUtils.withNewTab(`${OTHER_SERVER}?case=page`, browser =>
    fetchIn(browser, `${SERVER}?case=target`)
  );
  await stopRecording();

  Assert.deepEqual(
    await getFiles("example.org"),
    [],
    "The other site isn't recorded"
  );
  let tables = await takeOnlyRecording();
  let [recording] = tables.recording;
  is(recording.site, "example.com", "The recording names the site");
  is(recording.end_reason, "switched off", "The recording says why it ended");
  Assert.greaterOrEqual(recording.ended, recording.started, "It has an end");

  let [page] = getCase(tables, "page");
  is(page.url, PAGE, "URL of the page");
  is(page.page_url, PAGE, "The page is its own page");
  is(page.tab, browserId, "The page knows its tab");
  is(page.destination, "document", "Destination of the page");
  is(page.method, "GET", "Method");
  is(page.status, 200, "Status");
  is(page.source, "network", "Source");
  is(page.result, "NS_OK", "Result");
  is(page.redirected_from, null, "The page isn't the target of a redirect");
  Assert.greaterOrEqual(page.started, started, "Start");
  Assert.greaterOrEqual(page.responded, page.started, "Response");
  Assert.greaterOrEqual(page.ended, page.responded, "End");
  is(
    getHeaders(page.request_headers).get("Host"),
    "example.com",
    "Request headers"
  );
  is(
    getHeaders(page.response_headers).get("Content-Type"),
    "text/html",
    "Response headers"
  );
  is(
    getText(tables, page.response_body),
    "<!doctype html><title>page</title>",
    "Body of the page"
  );

  let [gzip] = getCase(tables, "gzip");
  is(gzip.url, `${OTHER_SERVER}?case=gzip`, "Other sites' files are recorded");
  is(gzip.page_url, PAGE, "They belong to the page");
  is(gzip.destination, "fetch", "Destination of a fetch");
  let body = tables.body.find(row => row.id == gzip.response_body);
  is(body.encoding, "gzip", "The body is stored as it was sent");
  let data = getBody(tables, body.id);
  is(gzip.encoded_size, data.length, "All of it is there");
  is(
    await new Response(
      new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))
    ).text(),
    "compressed".repeat(20),
    "The body can be decoded"
  );

  is(
    getCase(tables, "target").length,
    0,
    "A request to example.com from a page of another site isn't recorded"
  );
});

add_task(async function test_exchanges() {
  let tables = await recordTab(async browser => {
    await fetchIn(browser, `${SERVER}?case=post`, {
      method: "POST",
      headers: { "Content-Encoding": "a page's own" },
      body: "Grüße",
    });
    await fetchIn(browser, `${SERVER}?case=redirect`);
    await fetchIn(browser, `${SERVER}?case=empty`);
    await fetchIn(browser, "https://closed.invalid/").catch(() => {});
  });

  let [post] = getCase(tables, "post");
  is(post.method, "POST", "Method");
  is(getText(tables, post.request_body), "Grüße", "Body of the request");
  is(
    tables.body.find(row => row.id == post.request_body).encoding,
    "a page's own",
    "Encoding of the request"
  );
  is(getText(tables, post.response_body), "posted", "Body of the response");

  let [redirect] = getCase(tables, "redirect");
  is(redirect.status, 302, "Status of the redirect");
  is(redirect.response_body, null, "The body of the redirect is unknown");
  let [target] = getCase(tables, "target");
  is(target.redirected_from, redirect.id, "The target knows the redirect");
  is(getText(tables, target.response_body), "target", "Body of the target");

  let [empty] = getCase(tables, "empty");
  ok(
    tables.body.some(row => row.id == empty.response_body),
    "An empty body has a row"
  );

  let failed = tables.exchange.find(row => row.url.includes("closed.invalid"));
  is(failed.status, null, "There was no response");
  isnot(failed.result, "NS_OK", "The request failed");
  ok(getHeaders(failed.request_headers).has("Accept"), "Request headers");
});

add_task(async function test_uploads() {
  let size = 3_000_000;
  let tables = await recordTab(browser =>
    SpecialPowers.spawn(
      browser,
      [`${SERVER}?case=post`, size],
      async (url, blobSize) => {
        let blob = new content.Blob(["x".repeat(blobSize)]);
        let form = new content.FormData();
        form.append("text", "in a form");
        form.append("file", blob, "name.txt");
        for (let body of [blob, form]) {
          await (await content.fetch(url, { method: "POST", body })).text();
        }
      }
    )
  );

  let [blob, form] = getCase(tables, "post");
  is(getText(tables, blob.request_body), "x".repeat(size), "Uploaded blob");
  let text = getText(tables, form.request_body);
  ok(text.includes("in a form"), "Uploaded text");
  ok(text.includes("x".repeat(size)), "Uploaded file");
  is(
    getHeaders(form.request_headers).get("Content-Length"),
    String(text.length),
    "The whole form is there"
  );
});

add_task(async function test_streamed_upload() {
  let tables = await recordTab(browser =>
    SpecialPowers.spawn(browser, [`${SERVER}?case=post`], async url => {
      // This fails, because it needs HTTP/2, which the test server doesn't have.
      await content.eval(`
        fetch("${url}", {
          method: "POST",
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(8));
              controller.close();
            },
          }),
          duplex: "half",
        }).catch(() => {});
      `);
    })
  );

  let [{ request_body }] = getCase(tables, "post");
  let body = tables.body.find(row => row.id == request_body);
  is(body.encoding, null, "The body is marked as incomplete");
  is(getBody(tables, request_body).length, 0, "It has no data");
});

add_task(async function test_cache() {
  // So that the test can run again in the same session.
  let token = Date.now();
  let tables = await recordTab(async browser => {
    for (let i = 0; i < 3; i++) {
      await fetchIn(browser, `${SERVER}?case=cached&${token}`);
      await fetchIn(browser, `${SERVER}?case=versions&${token}`);
    }
  });

  let cached = getCase(tables, "cached");
  Assert.deepEqual(
    cached.map(row => row.source),
    ["network", "cache", "cache"],
    "Sources"
  );
  is(
    new Set(cached.map(row => row.response_body)).size,
    1,
    "The body is stored once"
  );
  is(getText(tables, cached[2].response_body), "from the cache", "The body");

  let versions = getCase(tables, "versions");
  Assert.deepEqual(
    versions.map(row => [
      row.source,
      row.status,
      row.revalidation_status,
      getText(tables, row.response_body),
    ]),
    [
      ["network", 200, null, 'version "1"'],
      ["revalidated", 200, 304, 'version "1"'],
      ["network", 200, null, 'version "2"'],
    ],
    "A changed file isn't confused with the cached one"
  );
  is(
    versions[0].response_body,
    versions[1].response_body,
    "The unchanged body is stored once"
  );
});

add_task(async function test_webSocket() {
  let tables = await recordTab(async browser => {
    await SpecialPowers.spawn(browser, [SOCKET], async url => {
      let socket = new content.WebSocket(url);
      socket.binaryType = "arraybuffer";
      let getMessage = () =>
        new Promise(resolve => {
          socket.onmessage = event => resolve(event.data);
        });
      await new Promise(resolve => {
        socket.onopen = resolve;
      });
      for (let message of [
        "\ufeffGrüße\0",
        "",
        new Uint8Array([0, 128, 255]),
        new Uint8Array(0),
      ]) {
        socket.send(Cu.cloneInto(message, content));
        await getMessage();
      }
      await new Promise(resolve => {
        socket.onclose = resolve;
        socket.close(1000, "bye");
      });
    });
    await SpecialPowers.spawn(
      browser,
      [
        `https://example.com/${FOLDER}worker.js`,
        { url: `${SERVER}?case=target`, socketUrl: SOCKET },
      ],
      async (url, message) => {
        let worker = new content.Worker(url);
        await new Promise(resolve => {
          worker.onmessage = resolve;
          worker.postMessage(message);
        });
      }
    );
  });

  let [socket, workerSocket, ...others] = tables.exchange.filter(
    row => row.destination == "websocket"
  );
  is(others.length, 0, "There are two WebSockets");
  is(socket.status, 101, "Status of the handshake");
  let messages = tables.websocket_message.filter(
    row => row.exchange == socket.id
  );
  let isControl = ({ type }) => ["ping", "pong", "close"].includes(type);
  let text = ["text", "\ufeffGrüße\0"];
  let empty = ["text", ""];
  let binary = ["binary", new Uint8Array([0, 128, 255])];
  let emptyBinary = ["binary", new Uint8Array(0)];
  for (let direction of ["sent", "received"]) {
    Assert.deepEqual(
      messages
        .filter(row => row.direction == direction && !isControl(row))
        .map(row => [row.type, row.data]),
      [text, empty, binary, emptyBinary],
      `Messages that were ${direction}`
    );
  }
  let ping = messages.find(row => row.type == "ping");
  is(ping.direction, "received", "The server sent a ping");
  is(ping.data.length, 0, "The ping is empty");
  let close = messages.find(
    row => row.type == "close" && row.direction == "sent"
  );
  Assert.deepEqual(
    close.data,
    new Uint8Array([0x03, 0xe8, ...new TextEncoder().encode("bye")]),
    "The close frame has code and reason"
  );
  Assert.less(
    Math.abs(ping.time - Date.now() * 1000),
    10 * 60 * 1000 * 1000,
    "Times are in microseconds"
  );

  is(getCase(tables, "target").length, 1, "A worker's request is recorded");
  Assert.deepEqual(
    tables.websocket_message
      .filter(row => row.exchange == workerSocket.id && row.type == "text")
      .map(row => [row.direction, row.data]),
    [
      ["sent", "from a worker"],
      ["received", "from a worker"],
    ],
    "A worker's messages are recorded"
  );
});

add_task(async function test_private_window() {
  TrafficLog.setRecorded("example.com", true);
  let win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PAGE);
  await BrowserTestUtils.closeWindow(win);
  await stopRecording();
  Assert.deepEqual(await getFiles("example.com"), [], "Nothing is recorded");
});

add_task(async function test_body_across_files() {
  let secondDirectory = PathUtils.join(gDirectory, "second");

  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    TrafficLog.setRecorded("example.com", true);
    let slow = fetchIn(browser, `${SERVER}?case=slow`);
    await TestUtils.waitForCondition(async () => {
      let [path] = await getFiles("example.com");
      if (!path) {
        return false;
      }
      let connection;
      try {
        connection = await Sqlite.openConnection({
          path,
          openNotExclusive: true,
          readOnly: true,
        });
        let rows = await connection.execute("SELECT 1 FROM body_chunk");
        return rows.length;
      } catch {
        return false; // Firefox is still creating it.
      } finally {
        await connection?.close();
      }
    }, "The beginning is written while the response is still open");

    Services.prefs.setStringPref(PREF_DIRECTORY, secondDirectory);
    await TestUtils.waitForCondition(
      async () => (await getFiles("example.com")).length == 1,
      "The first file is finished"
    );
    await fetchIn(browser, `${SERVER}?case=release`);
    is(await slow, "beginning, end", "The page gets everything");
  });
  await stopRecording();
  Services.prefs.setStringPref(PREF_DIRECTORY, gDirectory);

  let first = await takeOnlyRecording();
  let second = await takeOnlyRecording(secondDirectory);
  is(first.recording[0].end_reason, "directory changed", "Why it ended");
  is(first.recording[0].run, second.recording[0].run, "It is the same run");

  let [firstPart] = getCase(first, "slow");
  let [secondPart] = getCase(second, "slow");
  is(firstPart.id, secondPart.id, "The exchange is in both files");
  is(firstPart.ended, null, "It is still open in the first file");
  is(secondPart.result, "NS_OK", "It has ended in the second file");
  let id = firstPart.response_body;
  is(secondPart.response_body, id, "The body is the same");
  is(getText(first, id), "beginning, ", "First part of the body");
  is(getText(second, id), "end", "Second part of the body");
  is(first.body[0].encoding, null, "The first file doesn't have the end");
  is(second.body.find(row => row.id == id).encoding, "", "The second has it");
});

add_task(async function test_interrupted() {
  let directory = PathUtils.join(gDirectory, "example.com");
  TrafficLog.setRecorded("example.com", true);
  await BrowserTestUtils.withNewTab(PAGE, async () => {
    let recorder = TrafficLog._recorders.get("example.com");
    await recorder.write();
    let { path } = recorder.file;
    let copy = PathUtils.join(directory, `2000-${PathUtils.filename(path)}`);
    for (let suffix of ["", "-wal"]) {
      await IOUtils.copy(path + suffix, copy + suffix);
    }
  });
  await stopRecording();
  let files = await getFiles("example.com");
  Assert.deepEqual(
    files.map(path => path.replace(/.*sqlite/, "")),
    ["", "-wal", ""],
    "The copy looks like a file that a crash left behind"
  );
  await IOUtils.remove(files[2]);
  let emptyDatabase = PathUtils.join(
    directory,
    `1999-${PathUtils.filename(files[2])}`
  );
  await IOUtils.writeUTF8(emptyDatabase, "");
  await IOUtils.writeUTF8(`${emptyDatabase}-wal`, "");
  let otherFile = PathUtils.join(gDirectory, "README");
  await IOUtils.writeUTF8(otherFile, "");

  TrafficLog._lastCheck = null;
  TrafficLog.setRecorded("example.com", true);
  await TestUtils.waitForCondition(
    async () => (await getFiles("example.com")).length == 2,
    "The copy and the empty database are finished"
  );
  await stopRecording();
  await IOUtils.remove(emptyDatabase);
  await IOUtils.remove(otherFile);
  let tables = await takeOnlyRecording();
  is(tables.recording[0].end_reason, "interrupted", "Why it ended");
  is(tables.recording[0].ended, null, "When it ended isn't known");
  is(getCase(tables, "page").length, 1, "The data is there");
});

add_task(async function test_open_elsewhere() {
  TrafficLog.setRecorded("example.com", true);
  let reader;
  await BrowserTestUtils.withNewTab(PAGE, async () => {
    let recorder = TrafficLog._recorders.get("example.com");
    await recorder.write();
    reader = await Sqlite.openConnection({
      path: recorder.file.path,
      openNotExclusive: true,
      readOnly: true,
      sharedMemoryCache: false,
    });
    await reader.execute("SELECT * FROM exchange");
  });
  await stopRecording();
  Assert.greater(
    (await getFiles("example.com")).length,
    1,
    "The file can't be finished while another program has it open"
  );
  await reader.close();

  TrafficLog._lastCheck = null;
  TrafficLog.setRecorded("example.com", true);
  await TestUtils.waitForCondition(
    async () => (await getFiles("example.com")).length == 1,
    "It is finished later"
  );
  await stopRecording();
  let tables = await takeOnlyRecording();
  is(tables.recording[0].end_reason, "switched off", "Why it ended");
  is(getCase(tables, "page").length, 1, "The data is there");
});
