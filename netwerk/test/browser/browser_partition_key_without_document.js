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

add_task(async function test_notification_icons() {
  const { MockRegistrar } = ChromeUtils.importESModule(
    "resource://testing-common/MockRegistrar.sys.mjs"
  );
  const cid = MockRegistrar.register("@mozilla.org/alerts-service;1", {
    QueryInterface: ChromeUtils.generateQI(["nsIAlertsService"]),
    showAlertWithCallbacks(_alert, callbacks) {
      callbacks.onAlertShow();
      callbacks.onAlertClosed();
    },
    getHistory: () => [],
    closeAlert() {},
  });
  registerCleanupFunction(() => MockRegistrar.unregister(cid));
  await SpecialPowers.pushPermissions([
    { type: "desktop-notification", allow: true, context: SITE },
  ]);
  const icon = name =>
    responseURL(OTHER_SITE, "image/png", "", { "X-Name": name });

  await withServiceWorker("", async browser => {
    for (const [name, show] of Object.entries({
      page: url => {
        new content.Notification("title", { icon: url });
      },
      registration: async url => {
        const registration = await content.navigator.serviceWorker.ready;
        await registration.showNotification("title", { icon: url });
      },
    })) {
      const partitionKey = requestedPartitionKey(icon(name));
      await SpecialPowers.spawn(browser, [icon(name)], show);
      is(await partitionKey, PARTITION_KEY, `Icon, shown by the ${name}`);
    }
  });

  const url = icon("worker");
  const partitionKey = requestedPartitionKey(url);
  const worker = responseURL(
    SITE,
    "text/javascript",
    `new Notification("title", { icon: "${url}" })`
  );
  await withPage(`<script>new Worker("${worker}")</script>`, async () => {
    is(await partitionKey, PARTITION_KEY, "Icon, shown by a worker");
  });
  await SpecialPowers.popPermissions();
});

add_task(async function test_violation_reports() {
  const report = name =>
    responseURL(OTHER_SITE, "text/plain", "", { "X-Name": name });
  const withPolicy = (name, type, body, directive) =>
    responseURL(SITE, type, body, {
      "Content-Security-Policy": `${directive}; report-uri ${report(name)}`,
    });

  const evalWorker = withPolicy(
    "eval",
    "text/javascript",
    `try { eval("1") } catch {}`,
    "script-src 'self'"
  );
  const fetchWorker = withPolicy(
    "fetch",
    "text/javascript",
    `fetch("https://example.com/").catch(() => {})`,
    "connect-src 'none'"
  );
  const frame = withPolicy("frame", "text/html", "", "frame-ancestors 'none'");
  const names = ["eval", "fetch", "frame"];
  const partitionKeys = names.map(name => requestedPartitionKey(report(name)));
  await withPage(
    `<script>
      new Worker("${evalWorker}");
      new Worker("${fetchWorker}");
    </script>
    <iframe src="${frame}"></iframe>`,
    async () => {
      for (const [i, name] of names.entries()) {
        is(await partitionKeys[i], PARTITION_KEY, `Report: ${name}`);
      }
    }
  );
});
