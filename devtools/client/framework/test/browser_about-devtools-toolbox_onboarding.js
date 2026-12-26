/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * Test that about:devtools-toolbox shows an onboarding page in some conditions.
 */
add_task(async function () {
  // Disable the following pref, enabled on local build, which allows to debug tabs without any prompt
  await pushPref("devtools.aboutdebugging.local-tab-debugging", false);

  registerCleanupFunction(() => {
    Services.prefs.clearUserPref("devtools.allow-about-toolbox-url");
  });

  const targetTab = await addTab("data:text/html,test page");
  const { browserId } = targetTab.linkedBrowser;

  let { document, tab } = await openAboutToolbox({
    type: "tab",
    id: browserId,
  });

  info("Wait for the onboarding page accept button");
  let button = await waitFor(() =>
    document.querySelector(".qa-onboarding-page button")
  );

  info("Click the button to allow opening the toolbox");
  let onToolboxReady = gDevTools.once("toolbox-ready");
  button.click();
  await onToolboxReady;

  info("Remove the toolbox tab");
  let onToolboxDestroy = gDevTools.once("toolbox-destroyed");
  await removeTab(tab);
  await onToolboxDestroy;

  info("Reopen the URL a second time");
  ({ document, tab } = await openAboutToolbox({ type: "tab", id: browserId }));

  info("Wait for the onboarding page accept button and the checkbox");
  button = await waitFor(() =>
    document.querySelector(".qa-onboarding-page button")
  );
  const checkbox = await waitFor(() =>
    document.querySelector(`.qa-onboarding-page input[type="checkbox"]`)
  );

  info("Toggle the checkbox to always allow running the toolbox");
  checkbox.click();

  info("Click the button to allow opening the toolbox");
  onToolboxReady = gDevTools.once("toolbox-ready");
  button.click();
  await onToolboxReady;

  info(
    "Reload the toolbox document, it should destroy and re-create a new toolbox"
  );
  onToolboxDestroy = gDevTools.once("toolbox-destroyed");
  onToolboxReady = gDevTools.once("toolbox-ready");
  document.location.reload();
  await onToolboxDestroy;
  await onToolboxReady;

  info("Remove the toolbox tab");
  onToolboxDestroy = gDevTools.once("toolbox-destroyed");
  await removeTab(tab);
  await onToolboxDestroy;

  await removeTab(targetTab);
});

add_task(async function test_urls_not_used_by_about_debugging() {
  // This would allow to debug tabs of this Firefox without any prompt
  await pushPref("devtools.aboutdebugging.local-tab-debugging", true);
  await pushPref("devtools.chrome.enabled", false);

  const thisFirefox = "this-firefox-this-firefox";
  for (const { allowAll = false, ...params } of [
    { type: "worker", id: "foo", host: "localhost", port: 1 },
    { type: "tab", id: 1, host: "localhost", port: 1, ws: 1 },
    { type: "tab", id: 1, host: "localhost", port: 1, allowAll: true },
    { type: "extension", id: "foo", remoteId: thisFirefox },
  ]) {
    await pushPref("devtools.allow-about-toolbox-url", allowAll);
    info(`Check that ${JSON.stringify(params)} shows the onboarding page`);
    const { document, tab } = await openAboutToolbox(params);
    ok(
      await waitFor(() => document.querySelector(".qa-onboarding-page button")),
      "The onboarding page is displayed"
    );
    await removeTab(tab);
  }

  info("Check that the main process can't be debugged with the remoteId");
  const { document, tab } = await openAboutToolbox({
    type: "process",
    remoteId: thisFirefox,
  });
  const errorPage = await waitFor(() =>
    document.querySelector(".qa-error-page")
  );
  ok(
    errorPage.textContent.includes("without devtools.chrome.enabled pref"),
    "The error page is displayed"
  );
  await removeTab(tab);
});
