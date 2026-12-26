"use strict";

const NAME = "spellcheck.lang";
const PAGE = "https://example.com/document-builder.sjs?html=page";
const FRAME = "https://example.org/document-builder.sjs?html=frame";

const gService = Cc["@mozilla.org/content-pref/service;1"].getService(
  Ci.nsIContentPrefService2
);
const gLoadContext = Cu.createLoadContext();
const gPrivateLoadContext = Cu.createPrivateLoadContext();

function getInParent(domain, isPrivate) {
  return new Promise(resolve => {
    let value;
    gService.getByDomainAndName(
      domain,
      NAME,
      isPrivate ? gPrivateLoadContext : gLoadContext,
      {
        handleResult(pref) {
          value = pref.value;
        },
        handleCompletion() {
          resolve(value);
        },
      }
    );
  });
}

function setInParent(domain, value, context = gLoadContext) {
  return new Promise(resolve => {
    gService.set(domain, NAME, value, context, { handleCompletion: resolve });
  });
}

function callInChild(browsingContext, method, ...args) {
  return SpecialPowers.spawn(
    browsingContext,
    [method, args],
    async (callee, values) => {
      let service = Cc["@mozilla.org/content-pref/service;1"].getService(
        Ci.nsIContentPrefService2
      );
      return new Promise(resolve => {
        let results = [];
        service[callee](...values, content.docShell, {
          handleResult(pref) {
            results.push([pref.domain, pref.name, pref.value]);
          },
          handleCompletion(reason) {
            resolve({ results, reason });
          },
        });
      });
    }
  );
}

async function runTest(isPrivate) {
  let win = await BrowserTestUtils.openNewBrowserWindow({ private: isPrivate });
  let tab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    `${PAGE}<iframe src="${encodeURIComponent(FRAME)}"></iframe>`
  );
  let page = tab.linkedBrowser.browsingContext;
  let [frame] = page.children;
  const { COMPLETE_OK, COMPLETE_ERROR } = Ci.nsIContentPrefCallback2;

  info("The page can use its own preferences");
  let { reason } = await callInChild(page, "set", PAGE, NAME, "a");
  is(reason, COMPLETE_OK, "The preference is set");
  is(await getInParent("example.com", isPrivate), "a", "It's in the parent");
  if (isPrivate) {
    is(await getInParent("example.com", false), undefined, "Only as private");
  }
  Assert.deepEqual(
    await callInChild(page, "getByDomainAndName", PAGE, NAME),
    { results: [["example.com", NAME, "a"]], reason: COMPLETE_OK },
    "The page gets the preference"
  );

  info("The domain that the web process passes doesn't matter");
  await callInChild(frame, "set", PAGE, NAME, "b");
  is(
    await getInParent("example.com", isPrivate),
    "a",
    "The page keeps its own"
  );
  is(await getInParent("example.org", isPrivate), "b", "The frame has another");
  Assert.deepEqual(
    (await callInChild(frame, "getByDomainAndName", PAGE, NAME)).results,
    [["example.org", NAME, "b"]],
    "The frame only gets its own"
  );
  await callInChild(frame, "removeByDomainAndName", PAGE, NAME);
  is(
    await getInParent("example.com", isPrivate),
    "a",
    "The page keeps its own"
  );
  is(await getInParent("example.org", isPrivate), undefined, "It's removed");

  await callInChild(page, "removeByDomainAndName", PAGE, NAME);
  is(await getInParent("example.com", isPrivate), undefined, "It's removed");

  info("The private browsing state that the web process passes doesn't matter");
  if (!isPrivate) {
    await setInParent("example.com", "private", gPrivateLoadContext);
    let results = await SpecialPowers.spawn(page, [NAME], async name => {
      let actor = ChromeUtils.domProcessChild.getActor("ContentPrefs");
      let received = [];
      await new Promise(resolve => {
        actor._requests.set("forged", {
          handleResult: pref => received.push(pref.value),
          handleCompletion: resolve,
        });
        actor.sendAsyncMessage("ContentPrefs:FunctionCall", {
          call: "getByDomainAndName",
          requestId: "forged",
          args: ["example.com", name, { usePrivateBrowsing: true }],
          name,
          innerWindowId: content.windowGlobalChild.innerWindowId,
        });
      });
      return received;
    });
    Assert.deepEqual(results, [], "The private preference isn't readable");
    await new Promise(resolve => {
      gService.removeByDomainAndName("example.com", NAME, gPrivateLoadContext, {
        handleCompletion: resolve,
      });
    });
  }

  info("A process can't speak for the windows of another one");
  await setInParent("example.com", "c");
  let results = await SpecialPowers.spawn(
    frame,
    [NAME, page.currentWindowGlobal.innerWindowId],
    async (name, innerWindowId) => {
      let actor = ChromeUtils.domProcessChild.getActor("ContentPrefs");
      return new Promise(resolve => {
        let received = [];
        actor._requests.set("forged", {
          handleResult: pref => received.push(pref.value),
          handleCompletion: () => resolve(received),
        });
        actor.sendAsyncMessage("ContentPrefs:FunctionCall", {
          call: "getByDomainAndName",
          requestId: "forged",
          args: ["example.com", name, null],
          name,
          innerWindowId,
        });
      });
    }
  );
  if (
    page.currentWindowGlobal.domProcess != frame.currentWindowGlobal.domProcess
  ) {
    Assert.deepEqual(results, [], "The page's preference isn't readable");
  }
  await new Promise(resolve => {
    gService.removeByDomainAndName("example.com", NAME, gLoadContext, {
      handleCompletion: resolve,
    });
  });

  info("The other methods and names aren't available");
  await SpecialPowers.spawn(page, [], () => {
    let service = Cc["@mozilla.org/content-pref/service;1"].getService(
      Ci.nsIContentPrefService2
    );
    Assert.throws(
      () => service.getByName("browser.content.full-zoom", null, {}),
      /./,
      "getByName doesn't work"
    );
    Assert.throws(
      () => service.addObserverForName("browser.content.full-zoom", {}),
      /./,
      "addObserverForName doesn't work"
    );
  });
  Assert.deepEqual(
    await callInChild(
      page,
      "getByDomainAndName",
      PAGE,
      "browser.content.full-zoom"
    ),
    { results: [], reason: COMPLETE_ERROR },
    "The zoom isn't readable"
  );

  info("Any web process can load resource: URLs");
  await BrowserTestUtils.withNewTab(
    { gBrowser: win.gBrowser, url: "resource://gre-resources/ua.css" },
    async browser => {
      Assert.deepEqual(
        await callInChild(browser.browsingContext, "set", PAGE, NAME, "d"),
        { results: [], reason: COMPLETE_ERROR },
        "They have no preferences"
      );
    }
  );

  await BrowserTestUtils.closeWindow(win);
}

add_task(async function () {
  await runTest(false);
  await runTest(true);
});
