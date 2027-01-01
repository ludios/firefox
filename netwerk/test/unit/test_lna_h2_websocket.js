/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A WebSocket that is dispatched onto an existing HTTP/2 connection to a
// private address needs the same permission as one that opens a connection.

"use strict";

/* import-globals-from head_websocket.js */

const { NodeWebSocketHttp2Server } = ChromeUtils.importESModule(
  "resource://testing-common/NodeServer.sys.mjs"
);

const ALLOWED_ORIGIN = "https://public.example.com";
const DENIED_ORIGIN = "https://denied.example.com";
const MESSAGE = "test";

let server = new NodeWebSocketHttp2Server();

add_setup(async () => {
  let certdb = Cc["@mozilla.org/security/x509certdb;1"].getService(
    Ci.nsIX509CertDB
  );
  addCertFromFile(certdb, "http2-ca.pem", "CTu,u,u");

  await server.start();
  await server.registerMessageHandler((data, ws) => {
    ws.send(data);
  });

  Services.prefs.setBoolPref("network.http.http2.websockets", true);
  Services.prefs.setBoolPref("network.lna.blocking", true);
  Services.prefs.setBoolPref("network.lna.websocket.enabled", true);
  Services.prefs.setBoolPref("network.localnetwork.prompt.testing", false);

  for (let [origin, action] of [
    [ALLOWED_ORIGIN, Services.perms.ALLOW_ACTION],
    [DENIED_ORIGIN, Services.perms.DENY_ACTION],
  ]) {
    for (let type of ["local-network", "loopback-network"]) {
      Services.perms.addFromPrincipal(
        Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin),
        type,
        action
      );
    }
  }

  registerCleanupFunction(async () => {
    Services.perms.removeAll();
    Services.prefs.clearUserPref("network.http.http2.websockets");
    Services.prefs.clearUserPref("network.lna.blocking");
    Services.prefs.clearUserPref("network.lna.websocket.enabled");
    Services.prefs.clearUserPref("network.localnetwork.prompt.testing");
    Services.prefs.clearUserPref("network.lna.address_space.private.override");
    await server.stop();
  });
});

function openWebSocket(origin) {
  let principal =
    Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
  let chan = Cc["@mozilla.org/network/protocol;1?name=wss"]
    .getService(Ci.nsIWebSocketProtocolHandler)
    .newWebSocketChannel();
  chan.initLoadInfo(
    null,
    principal,
    principal,
    Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
    Ci.nsIContentPolicy.TYPE_WEBSOCKET
  );
  chan.loadInfo.parentIpAddressSpace = Ci.nsILoadInfo.Public;
  return openWebSocketChannelPromise(
    chan,
    `wss://localhost:${server.port()}/`,
    MESSAGE
  );
}

async function runTest() {
  Services.obs.notifyObservers(null, "net:cancel-all-connections");

  // This opens the HTTP/2 connection.
  Assert.deepEqual(
    await openWebSocket(ALLOWED_ORIGIN),
    [Cr.NS_OK, MESSAGE],
    "A WebSocket with the permission works"
  );
  Assert.deepEqual(
    await openWebSocket(DENIED_ORIGIN),
    [Cr.NS_ERROR_WEBSOCKET_CONNECTION_REFUSED, null],
    "A WebSocket without the permission fails on the existing connection"
  );
  Assert.deepEqual(
    await openWebSocket(ALLOWED_ORIGIN),
    [Cr.NS_OK, MESSAGE],
    "A WebSocket with the permission still works"
  );
}

add_task(async function test_private_address() {
  Services.prefs.setCharPref(
    "network.lna.address_space.private.override",
    `127.0.0.1:${server.port()},::1:${server.port()}`
  );
  await runTest();
});

add_task(async function test_loopback_address() {
  Services.prefs.clearUserPref("network.lna.address_space.private.override");
  await runTest();
});
