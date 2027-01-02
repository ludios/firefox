/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A server may only send ALTSVC frames for origins that its certificate covers.

const { NodeHTTP2Server } = ChromeUtils.importESModule(
  "resource://testing-common/NodeServer.sys.mjs"
);
const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

const HOST = "own.altsvc-frame.example";
const COVERED_HOST = "covered.altsvc-frame.example";
const OTHER_HOST = "other.example";

add_task(async function test_altsvc_frame_origin() {
  do_get_profile();
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride
  );
  for (const host of [HOST, COVERED_HOST, OTHER_HOST]) {
    override.addIPOverride(host, "127.0.0.1");
  }
  const server = new NodeHTTP2Server();
  await server.start(0, [HOST, COVERED_HOST]);
  registerCleanupFunction(async () => {
    override.clearOverrides();
    await server.stop();
  });

  const origins = [
    `https://${OTHER_HOST}`,
    `https://${HOST}:443@${OTHER_HOST}`,
    `https://${HOST}@${OTHER_HOST}`,
    `https://${COVERED_HOST}`,
  ];
  await server.execute(
    `global.altSvcFrames = ${JSON.stringify({
      value: `h2="${HOST}:${server.port()}"; ma=3600`,
      origins,
    })}`
  );
  await server.registerPathHandler("/", (req, resp) => {
    const { value, origins: frameOrigins } = global.altSvcFrames;
    for (const origin of frameOrigins) {
      // Node takes the origin of an object as it is.
      resp.stream.session.altsvc(value, { origin });
    }
    resp.writeHead(200, { "Content-Type": "text/plain" });
    resp.end("done");
  });

  const channel = NetUtil.newChannel({
    uri: `https://${HOST}:${server.port()}/`,
    loadUsingSystemPrincipal: true,
  });
  await new Promise(resolve =>
    channel.asyncOpen(new ChannelListener(resolve, null, CL_ALLOW_UNKNOWN_CL))
  );

  const hasMapping = host =>
    Services.io
      .getProtocolHandler("http")
      .QueryInterface(Ci.nsIHttpProtocolHandler)
      .altSvcCacheKeys.some(key => key.startsWith(`https:${host}:`));
  await TestUtils.waitForCondition(
    () => hasMapping(COVERED_HOST),
    "The frame for a covered origin, which came last, is used"
  );
  Assert.ok(!hasMapping(OTHER_HOST), "Frames for another site are ignored");
});
