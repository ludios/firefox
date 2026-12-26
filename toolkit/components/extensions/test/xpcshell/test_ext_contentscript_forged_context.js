"use strict";

// A compromised content process can send any message that the Conduits actor
// accepts, for any extension.

const { ExtensionPermissions } = ChromeUtils.importESModule(
  "resource://gre/modules/ExtensionPermissions.sys.mjs"
);

const server = createHttpServer({
  hosts: ["example.com", "example.net", "example.org"],
});
server.registerDirectory("/data/", do_get_file("data"));
server.registerPathHandler("/sandboxed", (request, response) => {
  response.setHeader("Content-Security-Policy", "sandbox");
  response.setHeader("Content-Type", "text/html");
});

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

function loadPage(url, options) {
  return ExtensionTestUtils.loadContentPage(url, options);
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

  let page = await loadPage("http://example.com/data/file_sample.html");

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
  for (let path of ["storage.local.toString", `${LOCAL}.constructor`]) {
    equal(
      await forgeCall(page, path),
      UNAVAILABLE,
      `${path} doesn't lead to a prototype`
    );
  }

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

add_task(async function test_context_in_unrelated_window() {
  let extension = loadExtension({
    permissions: ["storage", "http://example.net/*"],
    content_scripts: [{ matches: ["http://example.com/path"], js: ["cs.js"] }],
  });
  await extension.startup();

  for (let [host, allowed] of [
    ["example.com", true],
    ["example.net", true],
    ["example.org", false],
  ]) {
    let page = await loadPage(`http://${host}/data/file_sample.html`);
    let { messages } = await promiseConsoleOutput(async () => {
      let error = await forgeContext(page);
      if (allowed) {
        equal(error, null, `Created a context in ${host}`);
      } else {
        Assert.stringContains(
          error,
          "Unknown sender or wrong actor for recvCreateProxyContext",
          `Didn't create a context in ${host}`
        );
      }
    });
    equal(
      messages.some(m =>
        m.message?.includes(`Bad window for content_child of ${EXT_ID}`)
      ),
      !allowed,
      `The parent process logged a refused conduit in ${host}`
    );
    await page.close();
  }

  await extension.unload();
});

add_task(async function test_conduit_without_extension() {
  let extension = loadExtension({}, () => {
    browser.runtime.onMessageExternal.addListener(() => {
      browser.test.fail("Received a message from a page");
    });
    browser.test.sendMessage("ready");
  });
  await extension.startup();
  await extension.awaitMessage("ready");

  let page = await loadPage("http://example.com/data/file_sample.html");
  for (let envType of ["addon_child", "content_child"]) {
    let error = await page.spawn(
      [EXT_ID, envType],
      async (extensionId, type) => {
        let conduit = content.windowGlobalChild
          .getActor("Conduits")
          .openConduit(
            {},
            {
              id: `forged-${Services.uuid.generateUUID()}`,
              extensionId: "",
              envType: type,
              query: ["RuntimeMessage"],
            }
          );
        const { StructuredCloneHolder } = Cu.getGlobalForObject(Services);
        const holder = new StructuredCloneHolder("message", null, {});
        return conduit.queryRuntimeMessage({ extensionId, holder }).then(
          () => null,
          e => e.message
        );
      }
    );
    Assert.stringContains(
      error,
      "Unknown sender or wrong actor for recvRuntimeMessage",
      `A page can't send messages as ${envType} without an extension`
    );
  }

  await page.close();
  await extension.unload();
});

add_task(async function test_mayRunInWindow() {
  const SAMPLE = "/data/file_sample.html";
  let pages = {
    static: await loadPage(`http://example.com${SAMPLE}`),
    optional: await loadPage(`http://example.net${SAMPLE}`),
    unrelated: await loadPage(`http://example.org${SAMPLE}`),
    sandboxed: await loadPage("http://example.com/sandboxed"),
    unrelatedSandboxed: await loadPage("http://example.org/sandboxed"),
    data: await loadPage("data:text/html,"),
    private: await loadPage(`http://example.com${SAMPLE}`, {
      privateBrowsing: true,
    }),
  };

  function checkPages(extension, expected, description) {
    let actual = Object.keys(pages).filter(name =>
      extension.extension.mayRunInWindow(
        pages[name].browsingContext.currentWindowGlobal
      )
    );
    Assert.deepEqual(actual, expected, description);
  }

  let extension = loadExtension({
    content_scripts: [{ matches: ["http://example.com/path"], js: ["cs.js"] }],
    optional_permissions: ["http://example.net/*"],
  });
  await extension.startup();
  let matching = ["static", "sandboxed"];
  checkPages(extension, matching, "Pages that match a content script");

  let permissions = { origins: ["http://example.net/*"], permissions: [] };
  await ExtensionPermissions.add(EXT_ID, permissions, extension.extension);
  matching = ["static", "optional", "sandboxed"];
  checkPages(extension, matching, "Pages with a new host permission");

  await ExtensionPermissions.remove(EXT_ID, permissions, extension.extension);
  checkPages(extension, matching, "Scripts still run without the permission");

  extension.extension.activatedWindows.add(
    pages.unrelated.browsingContext.currentWindowGlobal
  );
  matching = ["static", "optional", "unrelated", "sandboxed"];
  checkPages(extension, matching, "The user activated the extension in a page");
  await extension.unload();

  extension = ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["<all_urls>"] },
  });
  await extension.startup();
  matching = Object.keys(pages).filter(name => name != "private");
  checkPages(extension, matching, "Everything but private windows");
  await extension.unload();

  for (let page of Object.values(pages)) {
    await page.close();
  }
});
