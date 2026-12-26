/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * This test verifies that the requests of a worker in a foreign frame have the
 * IsInThirdPartyContext flag, so that they don't use first-party cookies.
 */

function promiseIsInThirdPartyContext(aQuery) {
  return new Promise(resolve => {
    let observer = subject => {
      let { URI, loadInfo } = subject.QueryInterface(Ci.nsIHttpChannel);
      if (URI.query == aQuery) {
        Services.obs.removeObserver(observer, "http-on-modify-request");
        resolve(loadInfo.isInThirdPartyContext);
      }
    };
    Services.obs.addObserver(observer, "http-on-modify-request");
  });
}

add_setup(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [["network.cookie.cookieBehavior", BEHAVIOR_PARTITION_FOREIGN]],
  });

  registerCleanupFunction(clearSiteTestData);
});

async function checkRequests(aFramePage, aExpected) {
  let tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_TOP_PAGE_HTTPS
  );
  let frame = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [aFramePage],
    async src => {
      let iframe = content.document.createElement("iframe");
      iframe.src = src;
      let loaded = ContentTaskUtils.waitForEvent(iframe, "load");
      content.document.body.appendChild(iframe);
      await loaded;
      return iframe.browsingContext;
    }
  );

  for (let workerType of ["Worker", "SharedWorker"]) {
    for (let type of ["XMLHttpRequest", "WebSocket", "importScripts"]) {
      let query = `${workerType}-${type}`;
      let url = new URL(`empty.js?${query}`, aFramePage);
      if (type == "WebSocket") {
        url.protocol = "wss:";
      }
      let isInThirdPartyContext = promiseIsInThirdPartyContext(query);
      await SpecialPowers.spawn(
        frame,
        [workerType, type, url.href],
        (constructor, requestType, requestUrl) => {
          let worker = new content[constructor](
            "foreignWorker_requests_worker.js"
          );
          (worker.port ?? worker).postMessage(
            Cu.cloneInto({ type: requestType, url: requestUrl }, content)
          );
        }
      );
      is(
        await isInThirdPartyContext,
        aExpected,
        `IsInThirdPartyContext of ${type} in a ${workerType}`
      );
    }
  }

  BrowserTestUtils.removeTab(tab);
}

add_task(async function test_firstPartyWorker() {
  await checkRequests(TEST_TOP_PAGE_HTTPS, false);
});

add_task(async function test_foreignWorker() {
  await checkRequests(TEST_3RD_PARTY_PAGE, true);
});
