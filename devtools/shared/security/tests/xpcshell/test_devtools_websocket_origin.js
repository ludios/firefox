/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Web pages must not be able to connect to the DevTools WebSocket server.

const ACCEPTED = "HTTP/1.1 101 Switching Protocols";
const REFUSED = "HTTP/1.1 400 Bad Request";

add_setup(() => {
  Services.prefs.setBoolPref("devtools.debugger.prompt-connection", false);
  registerCleanupFunction(() => {
    Services.prefs.clearUserPref("devtools.debugger.prompt-connection");
    Services.prefs.clearUserPref("devtools.debugger.force-local");
  });
  initTestDevToolsServer();
  // Without this, the server stops listening once its last client is gone.
  DevToolsServer.keepAlive = true;
});

add_task(async function test_handshakes() {
  const listener = new SocketListener(DevToolsServer, {
    portOrPath: -1,
    webSocket: true,
  });
  await listener.open();
  const { port } = listener;

  equal(await handshake(port, []), ACCEPTED, "A tool that isn't a browser");
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    equal(
      await handshake(port, [`Origin: http://${host}:${port}`], host),
      ACCEPTED,
      `A tool that sends the address of the server as its origin: ${host}`
    );
  }
  equal(
    await handshake(port, ["Origin: null", "Sec-Fetch-Site: none"]),
    ACCEPTED,
    "Firefox's own client"
  );

  for (const headers of [
    ["Origin: https://example.com", "Sec-Fetch-Site: cross-site"],
    ["Origin: https://example.com"],
    [`Origin: http://localhost:${port}`, "Sec-Fetch-Site: same-origin"],
    [`Origin: http://localhost:${port + 1}`],
    ["Origin: null", "Sec-Fetch-Site: cross-site"],
    ["Origin: null"],
  ]) {
    equal(await handshake(port, headers), REFUSED, headers.join(", "));
  }
  equal(
    await handshake(
      port,
      [`Origin: http://rebound.example:${port}`],
      "rebound.example"
    ),
    REFUSED,
    "A web page whose host name was rebound to the server"
  );

  Services.prefs.setBoolPref("devtools.debugger.force-local", false);
  equal(
    await handshake(port, ["Origin: null"]),
    ACCEPTED,
    "Firefox's own client on another machine"
  );
  equal(
    await handshake(port, ["Origin: https://example.com"]),
    REFUSED,
    "A web page on another machine"
  );

  listener.close();
  DevToolsServer.destroy();
});

/**
 * Sends a WebSocket handshake.
 *
 * @param {number} port
 * @param {string[]} headers - Headers to send in addition to the required ones
 * @param {string} host - The host name for the Host header
 * @returns {Promise<string>} The first line of the response
 */
async function handshake(port, headers, host = "localhost") {
  const transport = Cc["@mozilla.org/network/socket-transport-service;1"]
    .getService(Ci.nsISocketTransportService)
    .createTransport([], "127.0.0.1", port, null, null);
  const input = transport
    .openInputStream(0, 0, 0)
    .QueryInterface(Ci.nsIAsyncInputStream);
  const output = transport.openOutputStream(0, 0, 0);

  const request =
    [
      "GET / HTTP/1.1",
      `Host: ${host}:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      "Sec-WebSocket-Version: 13",
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      ...headers,
    ].join("\r\n") + "\r\n\r\n";
  output.write(request, request.length);

  await new Promise(resolve =>
    input.asyncWait(resolve, 0, 0, Services.tm.currentThread)
  );
  const response = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
    Ci.nsIScriptableInputStream
  );
  response.init(input);
  const [statusLine] = response.read(response.available()).split("\r\n");
  transport.close(Cr.NS_OK);
  return statusLine;
}
