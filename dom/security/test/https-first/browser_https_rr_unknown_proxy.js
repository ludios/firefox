/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// HTTPS-First looks up the HTTPS record of the host so that it doesn't send an
// HTTP request to a host that has one. It must not do so directly if the host is
// loaded through a proxy that resolves names, even if an extension takes a while
// to choose the proxy.

"use strict";

const HOST = "https-rr-unknown-proxy.example.com";

const proxyService = Cc[
  "@mozilla.org/network/protocol-proxy-service;1"
].getService(Ci.nsIProtocolProxyService);

// Accepts connections, remembers the first line of what it receives, and never
// answers.
class SilentServer {
  requests = [];
  #transports = [];
  #socket = Cc["@mozilla.org/network/server-socket;1"].createInstance(
    Ci.nsIServerSocket
  );

  constructor() {
    this.#socket.init(-1, true, -1);
    this.#socket.asyncListen(this);
  }

  get port() {
    return this.#socket.port;
  }

  onSocketAccepted(_socket, transport) {
    this.#transports.push(transport);
    const input = transport
      .openInputStream(0, 0, 0)
      .QueryInterface(Ci.nsIAsyncInputStream);
    input.asyncWait(
      {
        onInputStreamReady: stream => {
          try {
            const bytes = new BinaryInputStream(stream);
            const data = bytes.readBytes(stream.available());
            this.requests.push(data.split("\r\n")[0]);
          } catch {
            // The browser closed the connection.
          }
        },
      },
      0,
      0,
      Services.tm.mainThread
    );
  }

  onStopListening() {}

  close() {
    this.#socket.close();
    for (const transport of this.#transports) {
      transport.close(Cr.NS_OK);
    }
  }
}

const BinaryInputStream = Components.Constructor(
  "@mozilla.org/binaryinputstream;1",
  "nsIBinaryInputStream",
  "setInputStream"
);

async function withSlowProxyFilter(proxyInfo, callback) {
  const filter = {
    QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyChannelFilter"]),
    applyFilter(channel, defaultProxyInfo, proxyCallback) {
      if (channel.URI.host != HOST) {
        proxyCallback.onProxyFilterResult(defaultProxyInfo);
        return;
      }
      // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
      setTimeout(() => proxyCallback.onProxyFilterResult(proxyInfo), 50);
    },
  };
  proxyService.registerChannelFilter(filter, 0);

  const lookups = [];
  const observer = (_subject, _topic, host) => {
    if (host.includes(HOST)) {
      lookups.push(host);
    }
  };
  Services.obs.addObserver(observer, "dns-resolution-request");

  await BrowserTestUtils.withNewTab("about:blank", async browser => {
    BrowserTestUtils.startLoadingURIString(browser, `http://${HOST}/`);
    await callback(lookups);
    browser.stop();
  });

  Services.obs.removeObserver(observer, "dns-resolution-request");
  proxyService.unregisterChannelFilter(filter);
}

let server;

add_setup(async function () {
  server = new SilentServer();
  registerCleanupFunction(() => server.close());
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.security.https_first", true],
      ["dom.security.https_first_add_exception_on_failure", false],
      ["dom.security.https_only_fire_http_request_background_timer_ms", 1000],
      ["network.dns.notifyResolution", true],
    ],
  });
});

add_task(async function test_proxy() {
  server.requests = [];
  const proxyInfo = proxyService.newProxyInfo(
    "http",
    "127.0.0.1",
    server.port,
    "",
    "",
    Ci.nsIProxyInfo.TRANSPARENT_PROXY_RESOLVES_HOST,
    -1,
    null
  );
  await withSlowProxyFilter(proxyInfo, async lookups => {
    await TestUtils.waitForCondition(
      () => server.requests.some(request => request.startsWith("GET ")),
      "Waiting for the HTTP request in the background"
    );
    Assert.ok(
      server.requests.some(request => request.startsWith("CONNECT ")),
      "The HTTPS request went to the proxy"
    );
    Assert.deepEqual(lookups, [], "The host was not looked up");
  });
});

add_task(async function test_no_proxy() {
  server.requests = [];
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride
  );
  override.addIPOverride(HOST, "127.0.0.1");
  registerCleanupFunction(() => override.clearOverrides());
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.dns.mock_HTTPS_RR_domain", HOST],
      ["network.socket.forcePort", `443=${server.port};80=${server.port}`],
    ],
  });
  await withSlowProxyFilter(null, async () => {
    await TestUtils.waitForCondition(
      () => server.requests.length,
      "Waiting for the HTTPS request"
    );
    // eslint-disable-next-line mozilla/no-arbitrary-setTimeout
    await new Promise(resolve => setTimeout(resolve, 2000));
    Assert.ok(
      !server.requests.some(request => request.startsWith("GET ")),
      "No HTTP request was sent, because the host has an HTTPS record"
    );
  });
  await SpecialPowers.popPrefEnv();
});
