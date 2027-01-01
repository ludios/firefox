"use strict";

// The Local Network Access checks also apply to requests that belong to neither
// a document nor a client: violation reports and updates of service workers.

Services.scriptloader.loadSubScript(
  new URL("head_local_network_access.js", gTestPath).href,
  this
);

requestLongerTimeout(3);

const LOCAL_SERVER = "http://localhost:21555";
const ADDRESS_SPACES = {
  public: {
    override: "127.0.0.1:4443",
    status: Cr.NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED,
  },
  local: { override: "", status: Cr.NS_OK },
};
const gReports = [];

add_setup(async function () {
  await setupLnaPrefs();
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.loopback-network.prompt.testing", true],
      ["network.loopback-network.prompt.testing.allow", false],
      ["dom.reporting.delivering.timeout", 1],
      ["network.early-hints.enabled", true],
      ["network.early-hints.over-http-v1-1.enabled", true],
    ],
  });
  const server = await setupLnaServer();
  server.registerPathHandler("/report", (request, response) => {
    response.setHeader("Access-Control-Allow-Origin", "*", false);
    response.setHeader("Access-Control-Allow-Headers", "content-type", false);
    if (request.method == "POST") {
      gReports.push(request.queryString);
    }
  });
  server.registerPathHandler("/script", (request, response) => {
    response.setHeader("Content-Type", "text/javascript", false);
    response.setHeader("Cache-Control", "no-store", false);
  });
});

function responseURL(type, body, headers = {}) {
  const query = new URLSearchParams({
    headers: JSON.stringify({ "Content-Type": type, ...headers }),
    body,
  });
  return `${LNA_BASE_URL}response_from_query.sjs?${query}`;
}

const pageURL = (body, headers) =>
  responseURL("text/html", `<!DOCTYPE html><body>${body}`, headers);
const scriptURL = (body, headers) =>
  responseURL("text/javascript", body, headers);

// Calls `test` with a new URL for reports, with the page being public and local.
async function testReports(name, test) {
  for (const [space, { override, status }] of Object.entries(ADDRESS_SPACES)) {
    await SpecialPowers.pushPrefEnv({
      set: [["network.lna.address_space.public.override", override]],
    });
    const id = `${Math.random()}`;
    const url = `${LOCAL_SERVER}/report?${id}`;
    const reportStatus = requestStatus(url);
    await test(url, async () => {
      is(await reportStatus, status, `${name}, ${space}: status of the report`);
      if (status == Cr.NS_OK) {
        await TestUtils.waitForCondition(() => gReports.includes(id));
      }
    });
    is(
      gReports.includes(id),
      status == Cr.NS_OK,
      `${name}, ${space}: whether the report arrived`
    );
    await SpecialPowers.popPrefEnv();
  }
}

async function unregisterServiceWorkers() {
  const registrations =
    await content.navigator.serviceWorker.getRegistrations();
  await Promise.all(registrations.map(r => r.unregister()));
}

function testReportsOfPage(name, makePage) {
  return testReports(name, (url, waitForReport) =>
    BrowserTestUtils.withNewTab(makePage(url), async browser => {
      await waitForReport();
      await SpecialPowers.spawn(browser, [], unregisterServiceWorkers);
    })
  );
}

const EVAL = "try { eval('1') } catch {}";
const FETCH = "fetch('https://example.com/').catch(() => {});";

add_task(async function test_report_uri_of_workers() {
  const workers = {
    "dedicated worker": url => `new Worker("${url}")`,
    "shared worker": url => `new SharedWorker("${url}")`,
    "service worker": url => `navigator.serviceWorker.register("${url}")`,
  };
  for (const [name, start] of Object.entries(workers)) {
    for (const [directive, code] of [
      ["script-src 'self'", EVAL],
      ["connect-src 'none'", FETCH],
    ]) {
      await testReportsOfPage(`${name}, ${directive}`, report => {
        const url = scriptURL(code, {
          "Content-Security-Policy": `${directive}; report-uri ${report}`,
        });
        return pageURL(`<script>${start(url)}</script>`);
      });
    }
  }
});

add_task(async function test_report_uri_of_frames() {
  await testReportsOfPage("frame-src", report =>
    pageURL(`<iframe src="https://example.org/"></iframe>`, {
      "Content-Security-Policy": `frame-src 'none'; report-uri ${report}`,
    })
  );
  await testReportsOfPage("frame-ancestors", report => {
    const frame = pageURL("", {
      "Content-Security-Policy": `frame-ancestors 'none'; report-uri ${report}`,
    });
    return pageURL(`<iframe src="${frame}"></iframe>`);
  });
});

add_task(async function test_report_uri_of_early_hint() {
  await testReports("Early Hint", async (report, waitForReport) => {
    const csp = `img-src 'none'; report-uri ${report}`;
    const url = `${LNA_BASE_URL}lna_early_hint.sjs`;
    const page = `${url}?${new URLSearchParams({ csp })}`;
    const tab = BrowserTestUtils.addTab(gBrowser, page);
    await waitForReport();
    const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, {
      wantLoad: page,
    });
    await fetch(`${url}?finish`);
    await loaded;
    BrowserTestUtils.removeTab(tab);
  });
});

add_task(async function test_reporting_api() {
  const headers = (directive, report) => ({
    "Content-Security-Policy": `${directive}; report-to group`,
    "Reporting-Endpoints": `group="${report}"`,
  });
  await testReportsOfPage("report-to of a page", report =>
    pageURL(
      `<img src="https://example.com/">`,
      headers("img-src 'none'", report)
    )
  );
  await testReportsOfPage("report-to of a worker", report => {
    const url = scriptURL(FETCH, headers("connect-src 'none'", report));
    return pageURL(`<script>new Worker("${url}")</script>`);
  });
});

add_task(async function test_update_of_a_service_worker() {
  for (const [space, { override, status }] of Object.entries(ADDRESS_SPACES)) {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["network.lna.address_space.public.override", override],
        ["network.loopback-network.prompt.testing.allow", true],
      ],
    });
    await BrowserTestUtils.withNewTab(pageURL(""), async browser => {
      const script = `${LOCAL_SERVER}/script?${Math.random()}`;
      await SpecialPowers.spawn(
        browser,
        [scriptURL(`importScripts("${script}")`)],
        async url => {
          const { serviceWorker } = content.navigator;
          await serviceWorker.register(url);
          await serviceWorker.ready;
        }
      );

      await SpecialPowers.pushPrefEnv({
        set: [["network.loopback-network.prompt.testing.allow", false]],
      });
      const updateStatus = requestStatus(script);
      await SpecialPowers.spawn(browser, [], async () => {
        const registration = await content.navigator.serviceWorker.ready;
        await registration.update();
      });
      is(await updateStatus, status, `${space}: status of the imported script`);
      await SpecialPowers.popPrefEnv();
      await SpecialPowers.spawn(browser, [], unregisterServiceWorkers);
    });
    await SpecialPowers.popPrefEnv();
  }
});
