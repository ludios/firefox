/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

const EMPTY_PAGE = "/browser/toolkit/components/extensions/test/browser/";

function contentScript() {
  browser.storage.local
    .set({ key: "value" })
    .then(() => browser.storage.local.get("key"))
    .then(({ key }) => browser.runtime.sendMessage(key));
}

function loadExtension(manifest) {
  return ExtensionTestUtils.loadExtension({
    manifest: { permissions: ["storage", "<all_urls>"], ...manifest },
    background() {
      browser.runtime.onMessage.addListener(message => {
        browser.test.sendMessage("stored", message);
      });
      browser.test.onMessage.addListener(async (message, host) => {
        if (message == "register") {
          await browser.contentScripts.register({
            matches: [`*://${host}/*`],
            js: [{ file: "script.js" }],
          });
        } else {
          let [tab] = await browser.tabs.query({ active: true });
          if (message == "detect") {
            await browser.tabs.detectLanguage(tab.id);
          } else {
            await browser.tabs.executeScript(tab.id, {
              file: "script.js",
              allFrames: true,
            });
          }
        }
        browser.test.sendMessage(message);
      });
    },
    files: { "script.js": contentScript },
  });
}

function mayUse(browser, extension) {
  let { principal } = WebExtensionPolicy.getByID(extension.id).extension;
  let storagePrincipal = Services.scriptSecurityManager.principalWithOA(
    principal,
    { userContextId: -1 >>> 0 }
  );
  let { domProcess } = browser.browsingContext.currentWindowGlobal;
  let result = domProcess.validatePrincipal(principal);
  is(
    domProcess.validatePrincipal(storagePrincipal),
    result,
    "The principal for the storage is treated in the same way"
  );
  return result;
}

// A web process may use the principal of an extension, and thereby open its
// storage, only if the extension can have a content script or a page there.
add_task(async function test_principals_of_extensions_in_web_processes() {
  let matching = loadExtension({
    content_scripts: [{ matches: ["*://example.org/*"], js: ["script.js"] }],
  });
  let injecting = loadExtension({});
  let otherSchemes = loadExtension({
    content_scripts: [
      // eslint-disable-next-line sdl/no-insecure-url
      { matches: ["file://*/*", "http://example.org/*"], js: ["script.js"] },
    ],
  });
  await matching.startup();
  await injecting.startup();
  await otherSchemes.startup();

  await BrowserTestUtils.withNewTab(
    `https://example.org${EMPTY_PAGE}`,
    async browser => {
      is(await matching.awaitMessage("stored"), "value", "Static script ran");
      ok(mayUse(browser, matching), "Extension with a matching script");
      ok(!mayUse(browser, injecting), "Extension without scripts");
      ok(!mayUse(browser, otherSchemes), "Extension with http: and file:");
    }
  );

  await BrowserTestUtils.withNewTab(
    `https://example.com${EMPTY_PAGE}`,
    async browser => {
      ok(!mayUse(browser, matching), "Extension with a script for other sites");
      ok(!mayUse(browser, injecting), "Extension without scripts");

      injecting.sendMessage("detect");
      await injecting.awaitMessage("detect");
      ok(!mayUse(browser, injecting), "Extension that asked for the language");

      injecting.sendMessage("execute");
      is(
        await injecting.awaitMessage("stored"),
        "value",
        "Script was injected"
      );
      await injecting.awaitMessage("execute");
      ok(mayUse(browser, injecting), "Extension that has injected a script");
      ok(!mayUse(browser, matching), "Still not the other extension");
    }
  );

  injecting.sendMessage("register", "example.net");
  await injecting.awaitMessage("register");
  await BrowserTestUtils.withNewTab(
    `https://example.net${EMPTY_PAGE}`,
    async browser => {
      is(await injecting.awaitMessage("stored"), "value", "Registered script");
      ok(mayUse(browser, injecting), "Extension with a registered script");
      ok(!mayUse(browser, matching), "Extension with a script for other sites");
    }
  );

  await matching.unload();
  await injecting.unload();
  await otherSchemes.unload();
});

add_task(async function test_execute_in_frames_of_other_sites() {
  let extension = loadExtension({
    permissions: ["storage", "*://example.org/*"],
  });
  await extension.startup();
  await BrowserTestUtils.withNewTab(
    `https://example.com${EMPTY_PAGE}`,
    async browser => {
      let [allowed, other] = await SpecialPowers.spawn(
        browser,
        [["org", "net"].map(tld => `https://example.${tld}${EMPTY_PAGE}`)],
        urls =>
          Promise.all(
            urls.map(async url => {
              let frame = content.document.createElement("iframe");
              frame.src = url;
              let loaded = ContentTaskUtils.waitForEvent(frame, "load");
              content.document.body.append(frame);
              await loaded;
              return frame.browsingContext;
            })
          )
      );
      extension.sendMessage("execute");
      is(
        await extension.awaitMessage("stored"),
        "value",
        "Script was injected"
      );
      await extension.awaitMessage("execute");
      ok(
        mayUse({ browsingContext: allowed }, extension),
        "Frame of a site that the extension may access"
      );
      ok(
        !mayUse({ browsingContext: other }, extension),
        "Frame of a site that it may not access"
      );
      ok(!mayUse(browser, extension), "Page of a site that it may not access");
    }
  );
  await extension.unload();
});

// An extension without scripts and pages in web processes can still open
// about:blank there. This must not look like a forged principal.
add_task(async function test_about_blank_of_extension_without_scripts() {
  let extension = ExtensionTestUtils.loadExtension({
    async background() {
      browser.test.onMessage.addListener(async (message, pageUrl) => {
        let url = "about:blank";
        if (message == "window") {
          await browser.windows.create({ url });
        } else {
          let { id } = await browser.tabs.create({
            url: pageUrl,
            active: false,
            discarded: true,
          });
          await browser.tabs.update(id, { url });
        }
        browser.test.sendMessage(message);
      });
    },
  });
  await extension.startup();
  let { principal } = WebExtensionPolicy.getByID(extension.id).extension;

  let newWindow = BrowserTestUtils.waitForNewWindow();
  extension.sendMessage("window");
  let win = await newWindow;
  await extension.awaitMessage("window");
  await TestUtils.waitForCondition(() => {
    let { documentPrincipal } =
      win.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal;
    return (
      documentPrincipal.isNullPrincipal &&
      documentPrincipal.precursorPrincipal?.origin == principal.origin
    );
  }, "about:blank in a new window has a null principal");
  await BrowserTestUtils.closeWindow(win);

  extension.sendMessage("tab", `https://example.com${EMPTY_PAGE}`);
  await extension.awaitMessage("tab");
  let tab = gBrowser.tabs.at(-1);
  await TestUtils.waitForCondition(
    () =>
      tab.linkedBrowser.browsingContext?.currentWindowGlobal?.documentPrincipal.equals(
        principal
      ),
    "about:blank in a discarded tab has the principal of the extension"
  );
  is(
    tab.linkedBrowser.remoteType,
    "extension",
    "The extension's principal is used in the extension process"
  );
  BrowserTestUtils.removeTab(tab);

  await extension.unload();
});

// Loads a page like a compromised web process, with a principal of its choice.
function loadFromContent(browser, url, principalURL, inFrame) {
  return SpecialPowers.spawn(
    browser,
    [url, principalURL, inFrame],
    async (url, principalURL, inFrame) => {
      let { document } = content;
      let { scriptSecurityManager, io } = Services;
      let window = content;
      if (inFrame) {
        let frame = document.createElement("iframe");
        document.body.append(frame);
        window = frame.contentWindow;
      }
      let webNavigation = window.docShell.QueryInterface(Ci.nsIWebNavigation);
      let webProgress = webNavigation
        .QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIWebProgress);
      await new Promise(resolve => {
        this.listener = {
          QueryInterface: ChromeUtils.generateQI([
            "nsIWebProgressListener",
            "nsISupportsWeakReference",
          ]),
          onStateChange(progress, request, flags) {
            if (
              progress.DOMWindow == window &&
              flags & Ci.nsIWebProgressListener.STATE_STOP
            ) {
              webProgress.removeProgressListener(this);
              resolve();
            }
          },
        };
        webProgress.addProgressListener(
          this.listener,
          Ci.nsIWebProgress.NOTIFY_STATE_WINDOW
        );
        webNavigation.loadURI(io.newURI(url), {
          triggeringPrincipal: principalURL
            ? scriptSecurityManager.createContentPrincipal(
                io.newURI(principalURL),
                {}
              )
            : scriptSecurityManager.getSystemPrincipal(),
        });
      });
      return window.document.documentURI;
    }
  );
}

add_task(async function test_load_extension_page_from_web_process() {
  let extension = ExtensionTestUtils.loadExtension({
    manifest: {
      manifest_version: 3,
      web_accessible_resources: [
        { resources: ["accessible.html"], matches: ["*://example.com/*"] },
      ],
    },
    files: { "accessible.html": "", "private.html": "" },
  });
  await extension.startup();
  let baseURL = `moz-extension://${extension.uuid}/`;
  let ownURL = `https://example.com${EMPTY_PAGE}`;

  await BrowserTestUtils.withNewTab(ownURL, async browser => {
    for (let inFrame of [true, false]) {
      for (let principalURL of ["", baseURL, ownURL]) {
        is(
          await loadFromContent(
            browser,
            `${baseURL}private.html`,
            principalURL,
            inFrame
          ),
          inFrame ? "about:blank" : ownURL,
          `The page isn't loaded for ${principalURL || "the system"}`
        );
      }
    }
    ok(!mayUse(browser, extension), "The process didn't get its principal");

    is(
      await loadFromContent(browser, `${baseURL}accessible.html`, ownURL, true),
      `${baseURL}accessible.html`,
      "A web accessible page is loaded in a frame"
    );
    ok(mayUse(browser, extension), "The process has a page of the extension");
  });
  await extension.unload();
});
