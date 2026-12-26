/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { NodeHTTP2Server, NodeSocks5ForwardServer } = ChromeUtils.importESModule(
  "resource://testing-common/NodeServer.sys.mjs"
);

const HOSTS = ["one.coalescing.example", "two.coalescing.example"];

add_task(async function test_no_coalescing_with_proxy() {
  do_get_profile();
  Services.prefs.setIntPref("network.http.speculative-parallel-limit", 0);
  Services.prefs.setBoolPref("network.proxy.allow_hijacking_localhost", true);

  const server = new NodeHTTP2Server();
  await server.start(0, HOSTS);
  registerCleanupFunction(() => server.stop());
  const socksServer = new NodeSocks5ForwardServer();
  await socksServer.start();
  registerCleanupFunction(() => socksServer.stop());

  const urls = HOSTS.map(host => `https://${host}:${server.port()}/`);
  await server.execute(`global.origins = ${JSON.stringify(urls)}`);
  await server.execute(
    `global.server.on("session", session => session.origin(...global.origins))`
  );
  await server.registerPathHandler("/", (_request, response) => {
    response.writeHead(200);
    response.end("body");
  });

  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride
  );
  for (const host of HOSTS) {
    override.addIPOverride(host, "127.0.0.1");
  }
  registerCleanupFunction(() => override.clearOverrides());

  const load = async url => {
    const channel = NetUtil.newChannel({
      uri: url,
      loadUsingSystemPrincipal: true,
    }).QueryInterface(Ci.nsIHttpChannel);
    channel.loadFlags |= Ci.nsIRequest.LOAD_BYPASS_CACHE;
    const body = await new Promise(resolve =>
      channel.asyncOpen(
        new ChannelListener(
          (_request, data) => resolve(data),
          null,
          CL_ALLOW_UNKNOWN_CL
        )
      )
    );
    equal(body, "body", `${url} is loaded`);
  };

  for (const url of urls) {
    await load(url);
  }
  equal(await server.sessionCount(), 1, "Direct requests share a connection");

  const proxyService = Cc[
    "@mozilla.org/network/protocol-proxy-service;1"
  ].getService(Ci.nsIProtocolProxyService);
  const filter = {
    QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyFilter"]),
    applyFilter(_uri, _proxyInfo, callback) {
      callback.onProxyFilterResult(
        proxyService.newProxyInfo(
          "socks",
          "127.0.0.1",
          socksServer.port(),
          "",
          "",
          Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
          1000,
          null
        )
      );
    },
  };
  proxyService.registerFilter(filter, 10);
  registerCleanupFunction(() => proxyService.unregisterFilter(filter));

  for (const url of urls) {
    await load(url);
  }
  Assert.deepEqual(
    [...new Set(await socksServer.connectedHostnames())],
    HOSTS,
    "Requests with a proxy don't use the direct connection"
  );
});
