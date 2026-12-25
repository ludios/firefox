/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

/* Tests that when Report Broken Site is disabled, it will
 * send the user to webcompat.com when clicked and it the
 * relevant tab's report data.
 */

/* import-globals-from send_more_info.js */

"use strict";

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "send_more_info.js",
  this
);

add_common_setup();

const VIDEO_URL = `${BASE_URL}/videotest.mp4`;

add_task(async function testReportGoesToItsTabAfterTabSwitch() {
  ensureReportBrokenSitePreffedOff();

  await withNewTab(REPORTABLE_PAGE_URL, async (win, tab) => {
    const { gBrowser } = win;
    const listener = {
      onLocationChange(browser, _webProgress, _request, uri) {
        if (uri.spec == NEW_REPORT_ENDPOINT_TEST_URL) {
          gBrowser.removeTabsProgressListener(listener);
          gBrowser.selectedTab = tab;
        }
      },
    };
    gBrowser.addTabsProgressListener(listener);

    const newTabPromise = waitForWebcompatComTab(gBrowser);
    await AppMenu(win).clickReportBrokenSite();
    const newTab = await newTabPromise;
    const url = await SpecialPowers.spawn(
      newTab.linkedBrowser,
      [],
      async () => {
        await content.wrappedJSObject.messageArrived;
        return content.wrappedJSObject.message.message.url;
      }
    );
    is(
      url,
      `${REPORTABLE_PAGE_URL}/`,
      "The report went to the tab opened for it"
    );
    BrowserTestUtils.removeTab(newTab);
  });
});

add_task(async function testWebcompatComFallbacks() {
  ensureReportBrokenSitePreffedOff();

  await withNewTab(REPORTABLE_PAGE_URL, async (_, tab1) => {
    await testWebcompatComFallback(tab1, AppMenu());

    await navigateOnTab(tab1, REPORTABLE_PAGE_URL2);
    await testWebcompatComFallback(tab1, ProtectionsPanel());

    // also load a video to ensure system codec
    // information is loaded and properly sent
    await withNewTab(VIDEO_URL, async (__, tab2) => {
      await testWebcompatComFallback(tab2, HelpMenu());
    });
  });
});
