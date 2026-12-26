"use strict";
/* global browser */

// The Local Network Access checks have to use the address space of the document
// that makes a request, whatever its browsing context has loaded or tried to
// load.

Services.scriptloader.loadSubScript(
  new URL("head_local_network_access.js", gTestPath).href,
  this
);

const PUBLIC_PAGE = `${LNA_BASE_URL}lna_document.sjs`;
const LOCAL_SERVER = "http://localhost:21555";

add_setup(async function () {
  await setupLnaPrefs();
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.lna.address_space.public.override", "127.0.0.1:4443"],
      ["network.loopback-network.prompt.testing", true],
      ["network.loopback-network.prompt.testing.allow", false],
      ["dom.disable_open_during_load", false],
      ["dom.serviceWorkers.testing.enabled", true],
      ["browser.cache.disk.enable", true],
      ["browser.cache.memory.enable", true],
    ],
  });
  const server = await setupLnaServer();
  server.registerPathHandler("/no-content", (request, response) => {
    response.setStatusLine(request.httpVersion, 204, "No Content");
  });
  server.registerPathHandler("/page", (request, response) => {
    response.setHeader("Content-Type", "text/html", false);
    response.write("<!DOCTYPE html><p>local page");
  });
});

function runInPage(target, code) {
  return SpecialPowers.spawn(target, [code], async source => {
    await content.wrappedJSObject.eval(`(async () => { ${source} })()`);
  });
}

function canFetchFromLocalServer(target) {
  const url = `${LOCAL_SERVER}/?rand=${Math.random()}`;
  return SpecialPowers.spawn(target, [url], address =>
    content.fetch(address).then(
      () => true,
      () => false
    )
  );
}

function requestStatus(url) {
  return new Promise(resolve => {
    Services.obs.addObserver(function observer(subject, topic) {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      if (channel.URI.spec === url) {
        Services.obs.removeObserver(observer, topic);
        resolve(channel.status);
      }
    }, "http-on-stop-request");
  });
}

function withPublicPage(task) {
  return BrowserTestUtils.withNewTab(PUBLIC_PAGE, async browser => {
    ok(!(await canFetchFromLocalServer(browser)), "The page itself is blocked");
    await task(browser);
  });
}

add_task(async function test_local_document() {
  await BrowserTestUtils.withNewTab(`${LOCAL_SERVER}/page`, async browser => {
    ok(await canFetchFromLocalServer(browser), "A local page is allowed");
    await runInPage(
      browser,
      `await new Promise(resolve => {
         const frame = document.createElement("iframe");
         frame.src = URL.createObjectURL(new Blob([""], { type: "text/html" }));
         frame.onload = resolve;
         document.body.append(document.createElement("iframe"), frame);
       });`
    );
    for (const frame of browser.browsingContext.children) {
      ok(await canFetchFromLocalServer(frame), "Its frame is allowed");
    }
  });
});

add_task(async function test_inheriting_documents() {
  await withPublicPage(async browser => {
    await runInPage(
      browser,
      `const frames = {
         initial: {},
         blank: { src: "about:blank" },
         srcdoc: { srcdoc: "<p>srcdoc" },
         sandboxed: { srcdoc: "<p>srcdoc", sandbox: "allow-scripts" },
         data: { src: "data:text/html,<p>data" },
         blob: { src: URL.createObjectURL(new Blob([""], { type: "text/html" })) },
         script: { src: "javascript:'<p>script'" },
       };
       for (const [name, attributes] of Object.entries(frames)) {
         const frame = document.createElement("iframe");
         frame.name = name;
         for (const attribute in attributes) {
           frame.setAttribute(attribute, attributes[attribute]);
         }
         await new Promise(resolve => {
           frame.onload = resolve;
           document.body.append(frame);
         });
       }`
    );
    is(browser.browsingContext.children.length, 7, "All frames are there");
    for (const frame of browser.browsingContext.children) {
      ok(!(await canFetchFromLocalServer(frame)), `${frame.name} is blocked`);
    }
  });
});

add_task(async function test_frames_loaded_by_a_content_script() {
  const extension = ExtensionTestUtils.loadExtension({
    manifest: {
      content_scripts: [{ matches: [PUBLIC_PAGE], js: ["script.js"] }],
    },
    files: {
      "script.js": async () => {
        const load = async (name, start) => {
          const frame = document.createElement("iframe");
          frame.name = name;
          document.body.append(frame);
          await new Promise(resolve => {
            frame.onload = resolve;
            start(frame);
          });
        };
        const page = new Blob([""], { type: "text/html" });
        await load("blank", frame => {
          frame.src = "about:blank";
        });
        await load("data", frame => {
          frame.src = "data:text/html,<p>data";
        });
        await load("blob", frame => {
          frame.src = URL.createObjectURL(page);
        });
        await load("location", frame => {
          frame.contentWindow.location = "about:blank";
        });
        browser.test.sendMessage("loaded");
      },
    },
  });
  await extension.startup();
  await withPublicPage(async browser => {
    await extension.awaitMessage("loaded");
    is(browser.browsingContext.children.length, 4, "All frames are there");
    for (const frame of browser.browsingContext.children) {
      ok(!(await canFetchFromLocalServer(frame)), `${frame.name} is blocked`);
    }
  });
  await extension.unload();
});

add_task(async function test_frame_that_stays_on_its_document() {
  await withPublicPage(async browser => {
    const url = `${LOCAL_SERVER}/no-content?frame`;
    await SpecialPowers.pushPrefEnv({
      set: [["network.loopback-network.prompt.testing.allow", true]],
    });
    const status = requestStatus(url);
    await runInPage(
      browser,
      `const frame = document.createElement("iframe");
       document.body.append(frame);
       frame.contentWindow.location = "${url}";`
    );
    is(
      await status,
      Cr.NS_BINDING_ABORTED,
      "The frame's load got a response without content"
    );
    await SpecialPowers.popPrefEnv();

    const [frame] = browser.browsingContext.children;
    ok(!(await canFetchFromLocalServer(frame)), "Its document is blocked");
  });
});

add_task(async function test_page_that_stays_on_its_document() {
  await withPublicPage(async browser => {
    const url = `${LOCAL_SERVER}/no-content?top`;
    const status = requestStatus(url);
    await runInPage(browser, `location = "${url}";`);
    is(
      await status,
      Cr.NS_BINDING_ABORTED,
      "The page's load got a response without content"
    );
    ok(!(await canFetchFromLocalServer(browser)), "The page is blocked");
  });
});

add_task(async function test_popup_that_was_on_a_local_page() {
  await withPublicPage(async browser => {
    const opened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      `${LOCAL_SERVER}/page`,
      true
    );
    await runInPage(
      browser,
      `window.popup = window.open("${LOCAL_SERVER}/page");`
    );
    const tab = await opened;

    const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, {
      wantLoad: "about:blank",
    });
    await runInPage(browser, `popup.location = "about:blank";`);
    await loaded;
    ok(
      !(await canFetchFromLocalServer(tab.linkedBrowser)),
      "The page's about:blank is blocked"
    );
    BrowserTestUtils.removeTab(tab);
  });
});

add_task(async function test_popup_without_opener() {
  await withPublicPage(async browser => {
    const opened = BrowserTestUtils.waitForNewTab(
      gBrowser,
      url => url.startsWith("blob:"),
      true
    );
    await runInPage(
      browser,
      `const blob = new Blob(["<p>blob"], { type: "text/html" });
       window.open(URL.createObjectURL(blob), "_blank", "noopener");`
    );
    const tab = await opened;
    ok(
      !(await canFetchFromLocalServer(tab.linkedBrowser)),
      "The page's blob: document is blocked"
    );
    BrowserTestUtils.removeTab(tab);
  });
});

add_task(async function test_history() {
  await withPublicPage(async browser => {
    BrowserTestUtils.startLoadingURIString(browser, `${LOCAL_SERVER}/page`);
    await BrowserTestUtils.browserLoaded(browser, {
      wantLoad: `${LOCAL_SERVER}/page`,
    });
    ok(await canFetchFromLocalServer(browser), "The local page is allowed");

    let shown = BrowserTestUtils.waitForContentEvent(browser, "pageshow", true);
    browser.goBack();
    await shown;
    ok(!(await canFetchFromLocalServer(browser)), "The first page is blocked");

    shown = BrowserTestUtils.waitForContentEvent(browser, "pageshow", true);
    browser.goForward();
    await shown;
    ok(await canFetchFromLocalServer(browser), "The local page is allowed");
  });
});

add_task(async function test_documents_from_the_cache() {
  await withPublicPage(async browser => {
    const url = `${PUBLIC_PAGE}?${Math.random()}`;
    await runInPage(
      browser,
      `await (await fetch("${url}")).text();
       const frame = document.createElement("iframe");
       const object = document.createElement("object");
       frame.src = object.data = "${url}";
       object.type = "text/html";
       for (const element of [frame, object]) {
         await new Promise(resolve => {
           element.onload = resolve;
           document.body.append(element);
         });
       }`
    );
    const frames = browser.browsingContext.children;
    is(frames.length, 2, "Both documents are there");
    for (const frame of frames) {
      const fromCache = await SpecialPowers.spawn(
        frame,
        [],
        () =>
          content.performance.getEntriesByType("navigation")[0].transferSize ===
          0
      );
      ok(fromCache, "The document is from the cache");
      ok(!(await canFetchFromLocalServer(frame)), "The document is blocked");
    }
  });
});

add_task(async function test_reader_view() {
  await withPublicPage(async browser => {
    const url = `about:reader?url=${encodeURIComponent(PUBLIC_PAGE)}`;
    const loaded = BrowserTestUtils.browserLoaded(browser, { wantLoad: url });
    BrowserTestUtils.startLoadingURIString(browser, url);
    await loaded;
    const image = `${LOCAL_SERVER}/?reader`;
    const status = requestStatus(image);
    await SpecialPowers.spawn(browser, [image], src => {
      const img = content.document.createElement("img");
      img.src = src;
      content.document.body.append(img);
    });
    is(
      await status,
      Cr.NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED,
      "An image in Reader View of the page is blocked"
    );
  });
});

add_task(async function test_request_of_a_removed_frame() {
  await withPublicPage(async browser => {
    const url = `${LOCAL_SERVER}/?removed`;
    const status = requestStatus(url);
    await runInPage(
      browser,
      `const frame = document.createElement("iframe");
       document.body.append(frame);
       frame.contentWindow.fetch("${url}", { keepalive: true }).catch(() => {});
       frame.remove();`
    );
    is(
      await status,
      Cr.NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED,
      "The request is blocked"
    );
  });
});

function waitForStoredAddressSpace(addressSpace) {
  const path = PathUtils.join(PathUtils.profileDir, "serviceworker.txt");
  return TestUtils.waitForCondition(async () => {
    const text = (await IOUtils.exists(path))
      ? await IOUtils.readUTF8(path)
      : "";
    return text.includes(`\nip-address-space\n${addressSpace}\n`);
  }, `Waiting until ${addressSpace} is stored`);
}

add_task(async function test_document_from_a_service_worker() {
  const register = `const registration = await navigator.serviceWorker.register(
    "lna_document_worker.js", { scope: "lna_document_worker/" });`;
  await withPublicPage(async browser => {
    await runInPage(
      browser,
      `${register}
       const worker = registration.installing;
       await new Promise(resolve => {
         worker.onstatechange = () => worker.state == "activated" && resolve();
       });`
    );
    await BrowserTestUtils.withNewTab(
      `${LNA_BASE_URL}lna_document_worker/page`,
      async workerBrowser => {
        is(workerBrowser.contentTitle, "worker", "The worker made the page");
        ok(!(await canFetchFromLocalServer(workerBrowser)), "It is blocked");
      }
    );

    await waitForStoredAddressSpace(Ci.nsILoadInfo.Public);
    await SpecialPowers.pushPrefEnv({
      set: [
        ["network.lna.address_space.public.override", ""],
        ["network.lna.address_space.private.override", "127.0.0.1:4443"],
      ],
    });
    await BrowserTestUtils.withNewTab(PUBLIC_PAGE, privateBrowser =>
      runInPage(privateBrowser, register)
    );
    await waitForStoredAddressSpace(Ci.nsILoadInfo.Private);
    await SpecialPowers.popPrefEnv();

    await runInPage(
      browser,
      `const [registration] = await navigator.serviceWorker.getRegistrations();
       await registration.unregister();`
    );
  });
});

add_task(async function test_early_hint() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.early-hints.enabled", true],
      ["network.early-hints.over-http-v1-1.enabled", true],
    ],
  });
  const url = `${LNA_BASE_URL}lna_early_hint.sjs`;
  const status = requestStatus(`${LOCAL_SERVER}/early-hint`);
  const arrived = new Promise(resolve => {
    gLnaServer.registerPathHandler("/early-hint", () => resolve("arrived"));
  });
  const tab = BrowserTestUtils.addTab(gBrowser, url);
  is(
    await Promise.race([status, arrived]),
    Cr.NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED,
    "The preload is blocked before the page has loaded"
  );
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, {
    wantLoad: url,
  });
  await fetch(`${url}?finish`);
  await loaded;
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_window_opened_by_a_service_worker() {
  const { MockRegistrar } = ChromeUtils.importESModule(
    "resource://testing-common/MockRegistrar.sys.mjs"
  );
  const alertsService = {
    showAlertWithCallbacks(alert, callbacks) {
      Services.tm.dispatchToMainThread(() => {
        callbacks.onAlertShow();
        callbacks.onAlertClick();
      });
    },
    QueryInterface: ChromeUtils.generateQI(["nsIAlertsService"]),
    createInstance(iid) {
      return this.QueryInterface(iid);
    },
  };
  const cid = MockRegistrar.register(
    "@mozilla.org/alerts-service;1",
    alertsService
  );
  registerCleanupFunction(() => MockRegistrar.unregister(cid));
  await SpecialPowers.pushPermissions([
    {
      type: "desktop-notification",
      allow: SpecialPowers.Services.perms.ALLOW_ACTION,
      context: PUBLIC_PAGE,
    },
  ]);

  await withPublicPage(async browser => {
    const newTab = BrowserTestUtils.waitForNewTab(
      gBrowser,
      url => url.startsWith("blob:"),
      true
    );
    await runInPage(
      browser,
      `await navigator.serviceWorker.register(
         "lna_open_window_worker.js", { scope: "lna_document.sjs" });
       const registration = await navigator.serviceWorker.ready;
       const page = new Blob(["<!DOCTYPE html>"], { type: "text/html" });
       await registration.showNotification("click me", {
         data: URL.createObjectURL(page),
       });`
    );
    const tab = await newTab;
    ok(!(await canFetchFromLocalServer(tab.linkedBrowser)), "It is blocked");
    const csp = await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
      content.document.policyContainer.csp?.getPolicy(0)
    );
    is(csp, "img-src 'none'", "It has the CSP of the worker");
    const allowed = await SpecialPowers.spawn(
      tab.linkedBrowser,
      [PUBLIC_PAGE.replace("example.com", "example.org")],
      url =>
        content.fetch(url, { mode: "no-cors" }).then(
          () => true,
          () => false
        )
    );
    ok(!allowed, "It has the Cross-Origin-Embedder-Policy of the worker");
    BrowserTestUtils.removeTab(tab);
    await runInPage(
      browser,
      `await (await navigator.serviceWorker.ready).unregister();`
    );
  });
  await SpecialPowers.popPermissions();
});
