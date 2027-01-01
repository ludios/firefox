/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The DNS lookup that a WebSocket does before it connects is partitioned like
// the connection.

"use strict";

/* import-globals-from head_websocket.js */

const { NodeWebSocketPlainServer } = ChromeUtils.importESModule(
  "resource://testing-common/NodeServer.sys.mjs"
);

const HOST = "ws.example.com";

add_task(async function test_dns_partition() {
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride
  );
  override.addIPOverride(HOST, "127.0.0.1");
  const server = new NodeWebSocketPlainServer();
  await server.start();
  registerCleanupFunction(async () => {
    override.clearOverrides();
    await server.stop();
  });
  await server.registerMessageHandler((data, ws) => {
    ws.send(data);
  });

  const chan = Cc["@mozilla.org/network/protocol;1?name=ws"]
    .getService(Ci.nsIWebSocketProtocolHandler)
    .newWebSocketChannel();
  chan.initLoadInfo(
    null,
    Services.scriptSecurityManager.getSystemPrincipal(),
    null,
    Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
    Ci.nsIContentPolicy.TYPE_WEBSOCKET
  );
  const cookieJarSettings = Cc[
    "@mozilla.org/cookieJarSettings;1"
  ].createInstance(Ci.nsICookieJarSettings);
  cookieJarSettings.initWithURI(
    Services.io.newURI("https://example.org/"),
    false
  );
  chan.loadInfo.cookieJarSettings = cookieJarSettings;

  const [status] = await openWebSocketChannelPromise(
    chan,
    `ws://${HOST}:${server.port()}/`,
    "test"
  );
  Assert.equal(status, Cr.NS_OK, "The WebSocket works");

  const { entries } = await new Promise(resolve =>
    Cc["@mozilla.org/network/dashboard;1"]
      .getService(Ci.nsIDashboard)
      .requestDNSInfo(resolve)
  );
  Assert.deepEqual(
    [
      ...new Set(
        entries
          .filter(entry => entry.hostname == HOST)
          .map(entry => entry.originAttributesSuffix)
      ),
    ],
    ["^partitionKey=%28https%2Cexample.org%29"],
    "All lookups of the host are partitioned"
  );
});
