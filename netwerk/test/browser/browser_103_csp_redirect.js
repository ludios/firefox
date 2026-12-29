/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

Services.prefs.setBoolPref("network.early-hints.enabled", true);

const DIR = "https://example.com/browser/netwerk/test/browser/";
const OTHER_DIR = "https://example.org/browser/netwerk/test/browser/";
const COUNT_URL = DIR + "early_hint_pixel_count.sjs";

// Hints an image that redirects from example.com to example.org, and opens a
// page that uses it.
async function loadHintedRedirect({ hintCSP = "", csp = "" }) {
  await fetch(COUNT_URL, { headers: { "X-Early-Hint-Count-Start": "" } });

  const params = new URLSearchParams({
    as: "image",
    csp,
    csp_in_early_hint: hintCSP,
    // Mostly enough for the preload to get to the redirect before the page is
    // there, but the results below don't depend on it.
    delay: 300,
    host: `${DIR}early_hint_redirect.sjs?${OTHER_DIR}`,
  });
  const result = await BrowserTestUtils.withNewTab(
    `${DIR}early_hint_csp_options_html.sjs?${params}`,
    async browser => {
      const loaded = await SpecialPowers.spawn(
        browser,
        [],
        () => content.document.getElementById("test_image").naturalWidth > 0
      );
      const count = await fetch(COUNT_URL).then(response => response.json());
      return { loaded, ...count };
    }
  );
  Services.cache2.clear();
  return result;
}

const ONLY_COM = "img-src https://example.com";
const BOTH = "img-src https://example.com https://example.org";

add_task(async function test_redirect_allowed() {
  for (const policies of [{}, { hintCSP: BOTH, csp: BOTH }, { csp: BOTH }]) {
    Assert.deepEqual(
      await loadHintedRedirect(policies),
      { loaded: true, hinted: 2, normal: 0 },
      `the preload is used with ${JSON.stringify(policies)}`
    );
  }
});

add_task(async function test_redirect_forbidden_by_early_hint() {
  const { loaded, hinted } = await loadHintedRedirect({ hintCSP: ONLY_COM });
  Assert.ok(loaded, "the page can load the image itself");
  Assert.equal(hinted, 1, "the preload only requests the allowed host");
});

add_task(async function test_redirect_forbidden_by_both() {
  const { loaded, hinted, normal } = await loadHintedRedirect({
    hintCSP: ONLY_COM,
    csp: ONLY_COM,
  });
  Assert.ok(!loaded, "the page doesn't get the image");
  Assert.equal(hinted, 1, "the preload only requests the allowed host");
  Assert.lessOrEqual(normal, 1, "the page only requests the allowed host");
});

add_task(async function test_redirect_forbidden_by_page() {
  const { loaded } = await loadHintedRedirect({ csp: ONLY_COM });
  Assert.ok(!loaded, "the page doesn't get the image from the forbidden host");
});

add_task(async function test_one_report_per_redirect() {
  let reports = 0;
  const observer = channel => {
    channel.QueryInterface(Ci.nsIHttpChannel);
    if (channel.URI.filePath.endsWith("/csp-report")) {
      reports++;
    }
  };
  Services.obs.addObserver(observer, "http-on-modify-request");

  const csp = `${ONLY_COM}; report-uri ${DIR}csp-report`;
  for (const policies of [{ csp }, { hintCSP: csp, csp }]) {
    reports = 0;
    await loadHintedRedirect(policies);
    await TestUtils.waitForCondition(() => reports, "waiting for the report");
    Assert.equal(reports, 1, `one report with ${JSON.stringify(policies)}`);
  }

  Services.obs.removeObserver(observer, "http-on-modify-request");
});
