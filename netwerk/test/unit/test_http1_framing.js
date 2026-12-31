/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

// Both ends of an HTTP/1 connection have to agree on where a message ends,
// whatever the child or an extension put into the request headers, and
// whatever the server sends. Otherwise a part of one message is taken for the
// next one, which can belong to another site.

"use strict";

const SMUGGLED = "GET /smuggled HTTP/1.1\r\n\r\n";
const BODY = "AAAAA" + SMUGGLED;
const OK = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nOK";

// Requests in the order of arrival, as a server without tolerance for
// ambiguous framing sees them: {connection, method, path, headers, body}.
let requests = [];
// Path to the response, which is a string, an array of strings to be sent one
// after the other, or a function that returns one of these for a request.
// Defaults to OK.
const responses = new Map();
let serverSocket;
let base;

function readRequest(data) {
  const end = data.indexOf("\r\n\r\n");
  if (end < 0) {
    return null;
  }
  const [requestLine, ...lines] = data.slice(0, end).split("\r\n");
  const [method, path] = requestLine.split(" ");
  const headers = lines.map(line => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 2)];
  });
  const lengths = headers.filter(([name]) => name == "content-length");
  Assert.lessOrEqual(lengths.length, 1, "at most one Content-Length");
  Assert.ok(
    !headers.some(([name]) => name == "transfer-encoding"),
    "no Transfer-Encoding"
  );
  let length = 0;
  if (lengths.length) {
    Assert.ok(/^\d+$/.test(lengths[0][1]), `valid length ${lengths[0][1]}`);
    length = Number(lengths[0][1]);
  }
  const start = end + 4;
  if (data.length < start + length) {
    return null;
  }
  return {
    size: start + length,
    method,
    path,
    headers: new Map(headers),
    body: data.slice(start, start + length),
  };
}

async function respond(output, request) {
  let response = responses.get(request.path) ?? OK;
  if (typeof response == "function") {
    response = response(request);
  }
  for (const part of [response].flat()) {
    try {
      output.write(part, part.length);
    } catch (e) {
      // The client has closed the connection.
      return;
    }
    // Let the client read this part before the next one arrives.
    await new Promise(resolve => do_timeout(100, resolve));
  }
}

add_setup(function () {
  Services.prefs.setIntPref("network.http.speculative-parallel-limit", 0);
  registerCleanupFunction(() => {
    Services.prefs.clearUserPref("network.http.speculative-parallel-limit");
    serverSocket.close();
  });

  let connections = 0;
  serverSocket = Cc["@mozilla.org/network/server-socket;1"].createInstance(
    Ci.nsIServerSocket
  );
  serverSocket.init(-1, true, -1);
  serverSocket.asyncListen({
    onSocketAccepted(socket, transport) {
      const connection = ++connections;
      const input = transport
        .openInputStream(0, 0, 0)
        .QueryInterface(Ci.nsIAsyncInputStream);
      const output = transport.openOutputStream(
        Ci.nsITransport.OPEN_BLOCKING,
        0,
        0
      );
      let data = "";
      const callback = {
        onInputStreamReady(stream) {
          try {
            data += NetUtil.readInputStreamToString(stream, stream.available());
          } catch (e) {
            output.close();
            return;
          }
          let request;
          while ((request = readRequest(data))) {
            data = data.slice(request.size);
            requests.push({ connection, ...request });
            respond(output, request);
          }
          input.asyncWait(callback, 0, 0, Services.tm.mainThread);
        },
      };
      input.asyncWait(callback, 0, 0, Services.tm.mainThread);
    },
    onStopListening() {},
  });
  base = `http://127.0.0.1:${serverSocket.port}`;
});

function makeChannel(url, body = null, headers = {}) {
  const channel = NetUtil.newChannel({
    uri: url,
    loadUsingSystemPrincipal: true,
  }).QueryInterface(Ci.nsIHttpChannel);
  channel.loadFlags |=
    Ci.nsIRequest.LOAD_BYPASS_CACHE | Ci.nsIRequest.INHIBIT_CACHING;
  if (body !== null) {
    const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
      Ci.nsIStringInputStream
    );
    stream.setByteStringData(body);
    channel
      .QueryInterface(Ci.nsIUploadChannel2)
      .explicitSetUploadStream(stream, "text/plain", body.length, "POST");
  }
  for (const [name, value] of Object.entries(headers)) {
    channel.setRequestHeader(name, value, false);
  }
  return channel;
}

async function load(channel) {
  const [request, data] = await new Promise(resolve =>
    channel.asyncOpen(
      new ChannelListener(
        (...args) => resolve(args),
        null,
        CL_ALLOW_UNKNOWN_CL | CL_IGNORE_CL
      )
    )
  );
  Assert.equal(request.status, Cr.NS_OK);
  return data;
}

// Loads the channel and then another one, which shows whether the server took
// a part of the first request for a request of its own.
async function requestsFor(channel) {
  requests = [];
  Assert.equal(await load(channel), "OK");
  Assert.equal(await load(makeChannel(`${base}/next`)), "OK");
  const next = requests.pop();
  Assert.equal(next.path, "/next");
  Assert.ok(
    !requests.some(({ path }) => path == "/smuggled"),
    "no smuggled request"
  );
  return requests;
}

const HEADERS = [
  { headers: {}, expected: BODY },
  // An empty value removes the header.
  { headers: { "Content-Length": "" }, expected: BODY },
  { headers: { "Content-Length": "5" }, expected: "AAAAA" },
  { headers: { "Content-Length": "5, 5" }, expected: BODY },
  { headers: { "Content-Length": "5\t" }, expected: BODY },
  { headers: { "Transfer-Encoding": "chunked" }, expected: BODY },
  {
    headers: { "Content-Length": "", "Transfer-Encoding": "chunked" },
    expected: BODY,
  },
];

add_task(async function test_request_with_body() {
  for (const { headers, expected } of HEADERS) {
    info(JSON.stringify(headers));
    const [request, ...rest] = await requestsFor(
      makeChannel(`${base}/post`, BODY, headers)
    );
    Assert.equal(rest.length, 0);
    Assert.equal(request.method, "POST");
    Assert.equal(request.headers.get("content-length"), expected.length);
    Assert.equal(request.body, expected);
  }
});

add_task(async function test_request_with_chunked_body() {
  const body = "0\r\n\r\n" + SMUGGLED;
  const [request, ...rest] = await requestsFor(
    makeChannel(`${base}/post`, body, { "Transfer-Encoding": "chunked" })
  );
  Assert.equal(rest.length, 0);
  Assert.equal(request.body, body);
});

add_task(async function test_request_without_body() {
  for (const method of ["GET", "POST", "DELETE"]) {
    for (const headers of [
      { "Content-Length": "40" },
      { "Transfer-Encoding": "chunked" },
    ]) {
      info(`${method} ${JSON.stringify(headers)}`);
      const channel = makeChannel(`${base}/nobody`, null, headers);
      channel.requestMethod = method;
      const [request, ...rest] = await requestsFor(channel);
      Assert.equal(rest.length, 0);
      Assert.equal(request.method, method);
      Assert.equal(
        request.headers.get("content-length"),
        method == "POST" ? "0" : undefined
      );
    }
  }
});

// As an extension does it with webRequest.
add_task(async function test_headers_changed_by_observer() {
  for (const { headers, expected } of HEADERS) {
    info(JSON.stringify(headers));
    const observer = channel => {
      channel.QueryInterface(Ci.nsIHttpChannel);
      for (const [name, value] of Object.entries(headers)) {
        channel.setRequestHeader(name, value, false);
      }
    };
    const channel = makeChannel(`${base}/post`, BODY);
    Services.obs.addObserver(observer, "http-on-before-connect");
    const promise = requestsFor(channel);
    const [request, ...rest] = await promise.finally(() =>
      Services.obs.removeObserver(observer, "http-on-before-connect")
    );
    Assert.equal(rest.length, 0);
    Assert.equal(request.body, expected);
  }
});

add_task(async function test_body_sent_again() {
  responses.set(
    "/redirect",
    "HTTP/1.1 307 Temporary Redirect\r\nLocation: /target\r\n" +
      "Content-Length: 0\r\n\r\n"
  );
  let sent = await requestsFor(makeChannel(`${base}/redirect`, BODY));
  Assert.deepEqual(
    sent.map(({ path, body }) => [path, body]),
    [
      ["/redirect", BODY],
      ["/target", BODY],
    ]
  );

  responses.set(
    "/auth",
    "HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm=a\r\n" +
      "Content-Length: 0\r\n\r\n"
  );
  Services.obs.addObserver(function observer(subject) {
    if (subject.QueryInterface(Ci.nsIHttpChannel).responseStatus == 401) {
      responses.delete("/auth");
      Services.obs.removeObserver(observer, "http-on-examine-response");
    }
  }, "http-on-examine-response");
  sent = await requestsFor(
    makeChannel(`${base.replace("//", "//user:pass@")}/auth`, BODY)
  );
  Assert.deepEqual(
    sent.map(({ path, body, headers }) => [
      path,
      body,
      headers.has("authorization"),
    ]),
    [
      ["/auth", BODY, false],
      ["/auth", BODY, true],
    ]
  );
});

// Whether the request after one for /response comes on the same connection.
async function isConnectionReused(response, body) {
  responses.set("/response", response);
  requests = [];
  Assert.equal(await load(makeChannel(`${base}/response`)), body);
  Assert.equal(await load(makeChannel(`${base}/next`)), "OK");
  Assert.equal(requests.length, 2);
  return requests[0].connection == requests[1].connection;
}

add_task(async function test_reuse_after_transfer_coding() {
  const response = codings =>
    `HTTP/1.1 200 OK\r\n${codings}Content-Length: 5\r\n\r\nhello`;
  Assert.ok(await isConnectionReused(response(""), "hello"));
  for (const coding of [
    "gzip",
    "xchunked",
    "chunked;q=1",
    "identity",
    "\rchunked",
  ]) {
    Assert.ok(
      !(await isConnectionReused(
        response(`Transfer-Encoding: ${coding}\r\n`),
        "hello"
      )),
      `not reused after ${JSON.stringify(coding)}`
    );
  }
  const chunked = "5\r\nhello\r\n0\r\n\r\n";
  for (const coding of ["chunked", "Chunked"]) {
    Assert.ok(
      await isConnectionReused(
        `HTTP/1.1 200 OK\r\nTransfer-Encoding: ${coding}\r\n\r\n${chunked}`,
        "hello"
      ),
      `reused after ${coding}`
    );
  }
});

add_task(async function test_reuse_after_excess_data() {
  Assert.ok(await isConnectionReused(OK, "OK"));
  Assert.ok(
    !(await isConnectionReused(
      `${OK}HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nevil`,
      "OK"
    ))
  );
});

// A 205 has no content, but a message body can come with it all the same.
add_task(async function test_reuse_after_reset_content() {
  const SMUGGLED_OK = "HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nevil";
  for (const status of [204, 304]) {
    Assert.ok(
      await isConnectionReused(`HTTP/1.1 ${status} Status\r\n\r\n`, ""),
      `reused after ${status}`
    );
  }
  const head = fields => `HTTP/1.1 205 Reset Content\r\n${fields}\r\n`;
  Assert.ok(await isConnectionReused(head("Content-Length: 0\r\n"), ""));
  // The parts arrive one after the other, so the transaction is already over
  // when the body comes.
  for (const [name, response] of Object.entries({
    "Content-Length": [
      head(`Content-Length: ${SMUGGLED_OK.length}\r\n`),
      SMUGGLED_OK,
    ],
    "Transfer-Encoding": [
      head("Transfer-Encoding: chunked\r\n"),
      `${SMUGGLED_OK.length.toString(16)}\r\n${SMUGGLED_OK}\r\n0\r\n\r\n`,
    ],
    "Transfer-Encoding and Content-Length": [
      head("Transfer-Encoding: chunked\r\nContent-Length: 0\r\n"),
      "0\r\n\r\n",
    ],
    "no length": [head(""), SMUGGLED_OK],
  })) {
    Assert.ok(
      !(await isConnectionReused(response, "")),
      `not reused after a 205 with ${name}`
    );
  }
});

// NTLM authenticates a connection, so all of its requests have to use the same
// one, whatever the server sends in between.
add_task(async function test_reuse_after_excess_data_during_authentication() {
  const TYPE1 = "NTLM TlRMTVNTUAABAAAA";
  const TYPE2 =
    "NTLM TlRMTVNTUAACAAAADAAMADAAAAAVgongASNFZ4mrze8AAAAAAAAAAGIAYgA8AAAAR" +
    "ABPAE0AQQBJAE4AAgAMAEQATwBNAEEASQBOAAEADABTAEUAUgBWAEUAUgAEABQAZABvAG0A" +
    "YQBpAG4ALgBjAG8AbQADACIAcwBlAHIAdgBlAHIALgBkAG8AbQBhAGkAbgAuAGMAbwBtAAA" +
    "AAAA=";
  const TYPE3 = "NTLM TlRMTVNTUAADAAAA";
  const unauthorized = challenge =>
    "HTTP/1.1 401 Unauthorized\r\n" +
    `WWW-Authenticate: ${challenge}\r\nContent-Length: 2\r\n\r\nno`;
  const prompt = {
    QueryInterface: ChromeUtils.generateQI(["nsIAuthPrompt2"]),
    promptAuth(channel, level, authInfo) {
      authInfo.username = "guest";
      authInfo.password = "guest";
      return true;
    },
    asyncPromptAuth() {
      throw Components.Exception("", Cr.NS_ERROR_NOT_IMPLEMENTED);
    },
  };

  const pref =
    "network.auth.non-web-content-triggered-resources-http-auth-allow";
  Services.prefs.setBoolPref(pref, true);
  registerCleanupFunction(() => Services.prefs.clearUserPref(pref));

  for (const excess of ["", "HTTP/1.1 200 OK\r\n"]) {
    requests = [];
    Cc["@mozilla.org/network/http-auth-manager;1"]
      .getService(Ci.nsIHttpAuthManager)
      .clearAll();
    responses.set("/ntlm", ({ headers }) => {
      const authorization = headers.get("authorization");
      if (!authorization) {
        return unauthorized("NTLM");
      }
      return authorization.startsWith(TYPE1)
        ? unauthorized(TYPE2) + excess
        : OK;
    });
    const channel = makeChannel(`${base}/ntlm`);
    channel.notificationCallbacks = {
      QueryInterface: ChromeUtils.generateQI(["nsIInterfaceRequestor"]),
      getInterface(iid) {
        if (iid.equals(Ci.nsIAuthPrompt2)) {
          return prompt;
        }
        throw Components.Exception("", Cr.NS_ERROR_NO_INTERFACE);
      },
    };
    Assert.equal(await load(channel), "OK");
    Assert.equal(await load(makeChannel(`${base}/next`)), "OK");

    const [type1, type3, next] = requests.slice(-3);
    Assert.ok(type1.headers.get("authorization").startsWith(TYPE1));
    Assert.ok(type3.headers.get("authorization").startsWith(TYPE3));
    Assert.equal(type3.connection, type1.connection);
    Assert.equal(next.path, "/next");
    Assert.equal(next.connection == type3.connection, !excess);
  }
});

add_task(async function test_carriage_return_at_the_end_of_a_read() {
  async function headersOf(response) {
    responses.set("/response", response);
    const channel = makeChannel(`${base}/response`);
    Assert.equal(await load(channel), "OK");
    const headers = [];
    channel.visitResponseHeaders((name, value) => headers.push([name, value]));
    return headers;
  }

  for (const eol of ["\r\n", "\r", "\r\r\n"]) {
    const whole =
      `HTTP/1.1 200 OK\r\nX-Header: 5${eol}0: 1\r\n` +
      "Content-Length: 2\r\n\r\nOK";
    const expected = await headersOf(whole);
    for (let i = 1; i < whole.length; i++) {
      if (whole[i - 1] == "\r") {
        Assert.deepEqual(
          await headersOf([whole.slice(0, i), whole.slice(i)]),
          expected,
          `read of ${i} bytes`
        );
      }
    }
  }
});
