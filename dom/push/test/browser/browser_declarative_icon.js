/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs"
);

const ICON =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const gAlerts = [];
const gRequests = [];
const gServer = new HttpServer();

add_setup(async function () {
  gServer.registerPrefixHandler("/", (request, response) => {
    gRequests.push(request.path);
    response.setHeader("Content-Type", "image/png");
    response.setHeader("Cache-Control", "no-store");
    response.write(atob(ICON));
  });
  gServer.start(-1);
  registerCleanupFunction(() => gServer.stop());

  const cid = MockRegistrar.register("@mozilla.org/alerts-service;1", {
    QueryInterface: ChromeUtils.generateQI(["nsIAlertsService"]),
    getHistory() {
      return [];
    },
    showAlertWithCallbacks(alert, callbacks) {
      gAlerts.push(alert);
      callbacks.onAlertShow();
      callbacks.onAlertClosed();
    },
    closeAlert() {},
  });
  registerCleanupFunction(() => MockRegistrar.unregister(cid));

  await SpecialPowers.pushPermissions([
    {
      type: "desktop-notification",
      allow: true,
      context: "https://example.com/",
    },
  ]);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.push.declarative.enabled", true],
      ["network.lna.blocking", true],
      ["network.lna.enabled", true],
    ],
  });
});

async function push(icon) {
  const scope = "https://example.com/";
  const message = {
    web_push: 8030,
    notification: { title: "title", navigate: scope, icon },
  };
  await Cc["@mozilla.org/push/Notifier;1"]
    .getService(Ci.nsIPushNotifier)
    .notifyPushWithData(
      scope,
      Services.scriptSecurityManager.createContentPrincipalFromOrigin(scope),
      "",
      Array.from(new TextEncoder().encode(JSON.stringify(message)))
    );
  const alert = gAlerts.pop();
  is(alert.title, "title", "The notification is shown");
  is(alert.imageURL, icon, "It names the icon");
  return !!alert.image;
}

add_task(async function test_public_icon() {
  const host = `127.0.0.1:${gServer.identity.primaryPort}`;
  await SpecialPowers.pushPrefEnv({
    set: [["network.lna.address_space.public.override", host]],
  });
  const requested = TestUtils.topicObserved(
    "http-on-modify-request",
    channel =>
      channel.QueryInterface(Ci.nsIChannel).URI.spec == `http://${host}/public`
  );
  ok(await push(`http://${host}/public`), "The icon is loaded");
  const [channel] = await requested;
  is(
    channel.loadInfo.originAttributes.partitionKey,
    "(https,example.com)",
    "The request is in the partition of the site"
  );
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_local_icon() {
  const host = `127.0.0.1:${gServer.identity.primaryPort}`;
  ok(!(await push(`http://${host}/local`)), "The icon isn't loaded");
  Assert.deepEqual(
    gRequests,
    ["/public"],
    "The site can't make requests to this machine"
  );
});
