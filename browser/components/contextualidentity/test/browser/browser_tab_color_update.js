/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

async function openTabInUserContext(uri, userContextId) {
  // open the tab in the correct userContextId
  let tab = BrowserTestUtils.addTab(gBrowser, uri, { userContextId });

  let browser = gBrowser.getBrowserForTab(tab);
  await BrowserTestUtils.browserLoaded(browser, false, uri);
  return tab;
}

/**
 * When a container's colour changes, the tab colour should update.
 */
add_task(async function test_tab_color_updates() {
  const kId = 2;
  let tab = await openTabInUserContext("https://example.com/", kId);
  let contextIdInfo = ContextualIdentityService.getPublicIdentityFromId(kId);
  ok(
    tab.classList.contains("identity-color-" + contextIdInfo.color),
    `Should use color ${contextIdInfo.color} for tab`
  );

  // The container has a localized name which isn't in the contextIdInfo object.
  // We need to pass a valid name for the update to go through, so make one up.
  let name = "Foo";
  // Don't hardcode a colour so changes in defaults won't cause the following
  // test to fail or be a no-op.
  let otherColor = contextIdInfo.color == "green" ? "orange" : "green";
  registerCleanupFunction(() => ContextualIdentityService.resetDefault());
  ContextualIdentityService.update(kId, name, contextIdInfo.icon, otherColor);

  ok(
    tab.classList.contains("identity-color-" + otherColor),
    `Should use color ${otherColor} for tab after update`
  );

  BrowserTestUtils.removeTab(tab);
});

/**
 * The line that marks a tab as belonging to a container has the container's
 * color.
 */
add_task(async function test_context_line_color() {
  for (const nova of [false, true]) {
    await SpecialPowers.pushPrefEnv({ set: [["browser.nova.enabled", nova]] });
    // The style sheets notice the change of the pref in the next frame.
    await new Promise(resolve => requestAnimationFrame(resolve));
    for (const {
      userContextId,
      color,
    } of ContextualIdentityService.getPublicIdentities()) {
      const tab = BrowserTestUtils.addTab(gBrowser, "about:blank", {
        userContextId,
      });
      const reference = document.createXULElement("box");
      reference.className = `identity-color-${color}`;
      reference.style.backgroundColor = nova
        ? "var(--identity-color)"
        : "var(--identity-tab-color)";
      tab.append(reference);
      is(
        getComputedStyle(tab.querySelector(".tab-context-line"))
          .backgroundColor,
        getComputedStyle(reference).backgroundColor,
        `The line of a ${color} tab has the right color with nova=${nova}`
      );
      isnot(
        getComputedStyle(reference).backgroundColor,
        "rgba(0, 0, 0, 0)",
        "The reference has a color"
      );
      BrowserTestUtils.removeTab(tab);
    }
    await SpecialPowers.popPrefEnv();
  }
});
