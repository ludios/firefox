"use strict";

const server = createHttpServer({ hosts: ["example.com"] });
server.registerPathHandler("/", () => {});

add_setup(() => {
  Services.prefs.setBoolPref("extensions.dnr.enabled", true);
  Services.prefs.setBoolPref("extensions.userContextIsolation.enabled", true);
  Services.prefs.setStringPref(
    "extensions.userContextIsolation.defaults.restricted",
    "[1]"
  );
});

function setCookie(name, userContextId) {
  Services.cookies.add(
    "example.com",
    "/",
    name,
    "value",
    false,
    false,
    true,
    Number.MAX_SAFE_INTEGER,
    { userContextId },
    Ci.nsICookie.SAMESITE_UNSET,
    Ci.nsICookie.SCHEME_HTTP
  );
}

add_task(async function test_cookies() {
  let extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["cookies", "http://example.com/*"] },
    async background() {
      browser.cookies.onChanged.addListener(({ cookie }) => {
        browser.test.sendMessage("changed", cookie.name);
      });
      browser.test.onMessage.addListener(async () => {
        const url = "http://example.com/";
        let storeId = "firefox-container-1";
        for (let [method, details] of [
          ["get", { url, name: "restricted", storeId }],
          ["getAll", { url, storeId }],
          ["set", { url, name: "restricted", value: "new", storeId }],
          ["remove", { url, name: "restricted", storeId }],
        ]) {
          await browser.test.assertRejects(
            browser.cookies[method](details),
            "Cannot access firefox-container-1",
            `cookies.${method} has no access to the restricted container`
          );
        }

        storeId = "firefox-container-2";
        let cookies = await browser.cookies.getAll({ url, storeId });
        browser.test.assertEq(
          "allowed",
          cookies.map(cookie => cookie.name).join(),
          "cookies.getAll has access to the other container"
        );
        browser.test.sendMessage("done");
      });
      browser.test.sendMessage("ready");
    },
  });
  await extension.startup();
  await extension.awaitMessage("ready");

  setCookie("restricted", 1);
  setCookie("allowed", 2);
  equal(await extension.awaitMessage("changed"), "allowed", "onChanged");

  extension.sendMessage("run");
  await extension.awaitMessage("done");
  await extension.unload();
});

add_task(async function test_declarativeNetRequest() {
  let extension = ExtensionTestUtils.loadExtension({
    manifest: {
      manifest_version: 3,
      permissions: ["declarativeNetRequest"],
    },
    async background() {
      await browser.declarativeNetRequest.updateSessionRules({
        addRules: [{ id: 1, condition: {}, action: { type: "block" } }],
      });
      browser.test.sendMessage("ready");
    },
  });
  await extension.startup();
  await extension.awaitMessage("ready");

  for (let userContextId of [1, 2]) {
    let page = await ExtensionTestUtils.loadContentPage("http://example.com/", {
      userContextId,
    });
    let blocked = await page.legacySpawn(null, () =>
      content.fetch("http://example.com/?fetch").then(
        () => false,
        () => true
      )
    );
    equal(blocked, userContextId == 2, `Container ${userContextId}`);
    await page.close();
  }
  await extension.unload();
});
