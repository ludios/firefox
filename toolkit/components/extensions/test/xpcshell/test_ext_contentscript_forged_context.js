"use strict";

// A compromised content process can send any message that the Conduits actor
// accepts, for any extension.

const server = createHttpServer({ hosts: ["example.com"] });
server.registerDirectory("/data/", do_get_file("data"));

const EXT_ID = "forged@test";

// Opens a content script context from a page, like a compromised process would,
// and returns the message of the error that the parent process answered with.
function forgeContext(page, details = {}) {
  return page.spawn([EXT_ID, details], async (extensionId, contextDetails) => {
    let id = `forged-${Services.uuid.generateUUID()}`;
    let calls = new Map();
    let conduit = content.windowGlobalChild.getActor("Conduits").openConduit(
      {
        recvCallResult({ callId, error, result }) {
          calls
            .get(callId)
            .resolve(error?.message ?? result.deserialize(globalThis)[0]);
        },
      },
      {
        id,
        extensionId,
        envType: "content_child",
        query: ["CreateProxyContext"],
        send: ["APICall"],
        recv: ["CallResult"],
      }
    );
    content.forgedCall = (path, ...args) => {
      let deferred = Promise.withResolvers();
      let callId = calls.size + 1;
      calls.set(callId, deferred);
      conduit.sendAPICall({ childId: id, callId, path, args });
      return deferred.promise;
    };
    return conduit
      .queryCreateProxyContext({
        childId: id,
        extensionId,
        envType: "content_parent",
        url: content.location.href,
        principal: content.document.nodePrincipal,
        ...contextDetails,
      })
      .then(
        () => null,
        e => e.message
      );
  });
}

function forgeCall(page, ...pathAndArgs) {
  return page.spawn(pathAndArgs, (...args) => content.forgedCall(...args));
}

function loadExtension(manifest, background) {
  return ExtensionTestUtils.loadExtension({
    manifest: {
      browser_specific_settings: { gecko: { id: EXT_ID } },
      ...manifest,
    },
    background,
    files: { "cs.js": "" },
  });
}

add_task(async function test_apis_of_content_scripts() {
  let extension = loadExtension(
    {
      permissions: ["storage"],
      content_scripts: [{ matches: ["http://example.com/*"], js: ["cs.js"] }],
    },
    async function background() {
      await browser.storage.session.set({ key: "secret" });
      browser.test.onMessage.addListener(async area => {
        browser.test.sendMessage(area, await browser.storage[area].get());
      });
      browser.test.sendMessage("ready");
    }
  );
  await extension.startup();
  await extension.awaitMessage("ready");

  let page = await ExtensionTestUtils.loadContentPage(
    "http://example.com/data/file_sample.html"
  );

  let { apiManager } = ExtensionParent;
  let contextLoaded = new Promise(resolve => {
    apiManager.once("proxy-context-load", (type, context) => resolve(context));
  });
  let principal = extension.extension.principal;
  equal(await forgeContext(page, { principal }), null, "Created a context");
  equal(
    (await contextLoaded).principal.origin,
    "http://example.com",
    "The context has the principal of its window"
  );

  const UNAVAILABLE = "An unexpected error occurred";
  equal(
    await forgeCall(page, "storage.session.get", null),
    UNAVAILABLE,
    "storage.session isn't available to content scripts"
  );
  equal(
    await forgeCall(page, "storage.session.set", { key: "forged" }),
    UNAVAILABLE,
    "storage.session can't be changed by content scripts"
  );
  equal(
    await forgeCall(page, "runtime.setUninstallURL", "http://example.com/"),
    UNAVAILABLE,
    "runtime.setUninstallURL isn't available to content scripts"
  );
  equal(extension.extension.uninstallURL, null, "There is no uninstall URL");

  const LOCAL = "storage.local.callMethodInParentProcess";
  equal(
    await forgeCall(page, LOCAL, "get", [null]),
    "Unexpected method: get",
    "Only the methods that the child process uses are available"
  );
  await forgeCall(page, LOCAL, "set", [{ key: "from page" }]);

  extension.sendMessage("local");
  Assert.deepEqual(
    await extension.awaitMessage("local"),
    { key: "from page" },
    "storage.local is available to content scripts"
  );
  extension.sendMessage("session");
  Assert.deepEqual(
    await extension.awaitMessage("session"),
    { key: "secret" },
    "storage.session is unchanged"
  );

  Assert.stringContains(
    await forgeContext(page, { extensionId: "other@test" }),
    "Bad sender conduit for other@test",
    "A context can't be for another extension than its conduit"
  );
  Assert.stringContains(
    await forgeContext(page, { childId: "other" }),
    `Bad sender conduit for ${EXT_ID}`,
    "A context can't have another ID than its conduit"
  );

  await page.close();
  await extension.unload();
});
