"use strict";

// Requests that belong to neither a document nor a client have to use the
// partition of the page's site too.

const DIRECTORY = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content/",
  ""
);
const SITE = "https://example.com/";
const OTHER_SITE = "https://example.org/";
const PARTITION_KEY = "(https,example.com)";

function responseURL(site, type, body = "", headers = {}) {
  const query = new URLSearchParams({
    headers: JSON.stringify({ "Content-Type": type, ...headers }),
    body,
  });
  return `${site}${DIRECTORY}response_from_query.sjs?${query}`;
}

function requestedPartitionKey(url) {
  return new Promise(resolve => {
    Services.obs.addObserver(function observer(subject, topic) {
      const channel = subject.QueryInterface(Ci.nsIHttpChannel);
      if (channel.URI.spec === url) {
        Services.obs.removeObserver(observer, topic);
        resolve(channel.loadInfo.cookieJarSettings.partitionKey);
      }
    }, "http-on-modify-request");
  });
}

function withPage(body, test) {
  const url = responseURL(SITE, "text/html", `<!DOCTYPE html><body>${body}`);
  return BrowserTestUtils.withNewTab(url, test);
}

async function withServiceWorker(script, task) {
  await withPage("", async browser => {
    const url = responseURL(SITE, "text/javascript", script);
    await SpecialPowers.spawn(browser, [url], async address => {
      await content.navigator.serviceWorker.register(address);
      await content.navigator.serviceWorker.ready;
    });
    await task(browser);
    await SpecialPowers.spawn(browser, [], async () => {
      await (await content.navigator.serviceWorker.ready).unregister();
    });
  });
}

add_task(async function test_update_of_a_service_worker() {
  const imported = responseURL(OTHER_SITE, "text/javascript", "", {
    "Cache-Control": "no-store",
  });
  let partitionKey = requestedPartitionKey(imported);
  await withServiceWorker(`importScripts("${imported}")`, async browser => {
    is(await partitionKey, PARTITION_KEY, "First load of an imported script");
    partitionKey = requestedPartitionKey(imported);
    await SpecialPowers.spawn(browser, [], async () => {
      await (await content.navigator.serviceWorker.ready).update();
    });
    is(await partitionKey, PARTITION_KEY, "Its update");
  });
});
