/*
 * This test checks that keyboard navigation for tabs isn't blocked by content
 */
add_task(async function test() {
  let testPage1 =
    "data:text/html,<html id='tab1'><body><button id='button1'>Tab 1</button></body></html>";
  let testPage2 =
    "data:text/html,<html id='tab2'><body><button id='button2'>Tab 2</button><script>function preventDefault(event) { event.preventDefault(); event.stopImmediatePropagation(); } window.addEventListener('keydown', preventDefault, true); window.addEventListener('keypress', preventDefault, true);</script></body></html>";
  let testPage3 =
    "data:text/html,<html id='tab3'><body><button id='button3'>Tab 3</button></body></html>";

  let tab1 = await BrowserTestUtils.openNewForegroundTab(gBrowser, testPage1);
  let browser1 = gBrowser.getBrowserForTab(tab1);
  let tab2 = await BrowserTestUtils.openNewForegroundTab(gBrowser, testPage2);
  let tab3 = await BrowserTestUtils.openNewForegroundTab(gBrowser, testPage3);

  await SpecialPowers.pushPrefEnv({
    set: [["browser.ctrlTab.sortByRecentlyUsed", false]],
  });

  // Disable tab animations
  gReduceMotionOverride = true;

  gBrowser.selectedTab = tab1;
  browser1.focus();

  is(gBrowser.selectedTab, tab1, "Tab1 should be activated");
  EventUtils.synthesizeKey("VK_TAB", { ctrlKey: true });
  is(
    gBrowser.selectedTab,
    tab2,
    "Tab2 should be activated by pressing Ctrl+Tab on Tab1"
  );

  EventUtils.synthesizeKey("VK_TAB", { ctrlKey: true });
  is(
    gBrowser.selectedTab,
    tab3,
    "Tab3 should be activated by pressing Ctrl+Tab on Tab2"
  );

  EventUtils.synthesizeKey("VK_TAB", { ctrlKey: true, shiftKey: true });
  is(
    gBrowser.selectedTab,
    tab2,
    "Tab2 should be activated by pressing Ctrl+Shift+Tab on Tab3"
  );

  EventUtils.synthesizeKey("VK_TAB", { ctrlKey: true, shiftKey: true });
  is(
    gBrowser.selectedTab,
    tab1,
    "Tab1 should be activated by pressing Ctrl+Shift+Tab on Tab2"
  );

  gBrowser.selectedTab = tab1;
  browser1.focus();

  is(gBrowser.selectedTab, tab1, "Tab1 should be activated");
  EventUtils.synthesizeKey("VK_PAGE_DOWN", { ctrlKey: true });
  is(
    gBrowser.selectedTab,
    tab2,
    "Tab2 should be activated by pressing Ctrl+PageDown on Tab1"
  );

  EventUtils.synthesizeKey("VK_PAGE_DOWN", { ctrlKey: true });
  is(
    gBrowser.selectedTab,
    tab3,
    "Tab3 should be activated by pressing Ctrl+PageDown on Tab2"
  );

  EventUtils.synthesizeKey("VK_PAGE_UP", { ctrlKey: true });
  is(
    gBrowser.selectedTab,
    tab2,
    "Tab2 should be activated by pressing Ctrl+PageUp on Tab3"
  );

  EventUtils.synthesizeKey("VK_PAGE_UP", { ctrlKey: true });
  is(
    gBrowser.selectedTab,
    tab1,
    "Tab1 should be activated by pressing Ctrl+PageUp on Tab2"
  );

  if (gBrowser.tabbox._handleMetaAltArrows) {
    gBrowser.selectedTab = tab1;
    browser1.focus();

    let ltr = window.getComputedStyle(gBrowser.tabbox).direction == "ltr";
    let advanceKey = ltr ? "VK_RIGHT" : "VK_LEFT";
    let reverseKey = ltr ? "VK_LEFT" : "VK_RIGHT";

    is(gBrowser.selectedTab, tab1, "Tab1 should be activated");
    EventUtils.synthesizeKey(advanceKey, { altKey: true, metaKey: true });
    is(
      gBrowser.selectedTab,
      tab2,
      "Tab2 should be activated by pressing Ctrl+" + advanceKey + " on Tab1"
    );

    EventUtils.synthesizeKey(advanceKey, { altKey: true, metaKey: true });
    is(
      gBrowser.selectedTab,
      tab3,
      "Tab3 should be activated by pressing Ctrl+" + advanceKey + " on Tab2"
    );

    EventUtils.synthesizeKey(reverseKey, { altKey: true, metaKey: true });
    is(
      gBrowser.selectedTab,
      tab2,
      "Tab2 should be activated by pressing Ctrl+" + reverseKey + " on Tab3"
    );

    EventUtils.synthesizeKey(reverseKey, { altKey: true, metaKey: true });
    is(
      gBrowser.selectedTab,
      tab1,
      "Tab1 should be activated by pressing Ctrl+" + reverseKey + " on Tab2"
    );

    EventUtils.synthesizeKey("VK_DOWN", { altKey: true, metaKey: true });
    is(
      gBrowser.selectedTab,
      tab2,
      "Tab2 should be activated by pressing Ctrl+down on Tab1"
    );

    EventUtils.synthesizeKey("VK_UP", { altKey: true, metaKey: true });
    is(
      gBrowser.selectedTab,
      tab1,
      "Tab1 should be activated by pressing Ctrl+down on Tab2"
    );
  }

  gBrowser.selectedTab = tab2;
  is(gBrowser.selectedTab, tab2, "Tab2 should be activated");
  is(gBrowser.tabContainer.selectedIndex, 2, "Tab2 index should be 2");

  EventUtils.synthesizeKey("VK_PAGE_DOWN", { ctrlKey: true, shiftKey: true });
  is(
    gBrowser.selectedTab,
    tab2,
    "Tab2 should be activated after Ctrl+Shift+PageDown"
  );
  is(
    gBrowser.tabContainer.selectedIndex,
    3,
    "Tab2 index should be 1 after Ctrl+Shift+PageDown"
  );

  EventUtils.synthesizeKey("VK_PAGE_UP", { ctrlKey: true, shiftKey: true });
  is(
    gBrowser.selectedTab,
    tab2,
    "Tab2 should be activated after Ctrl+Shift+PageUp"
  );
  is(
    gBrowser.tabContainer.selectedIndex,
    2,
    "Tab2 index should be 2 after Ctrl+Shift+PageUp"
  );

  if (navigator.platform.indexOf("Mac") == 0) {
    gBrowser.selectedTab = tab1;
    browser1.focus();

    // XXX Currently, Command + "{" and "}" don't work if keydown event is
    //     consumed because following keypress event isn't fired.

    let ltr = window.getComputedStyle(gBrowser.tabbox).direction == "ltr";
    let advanceKey = ltr ? "}" : "{";
    let reverseKey = ltr ? "{" : "}";

    is(gBrowser.selectedTab, tab1, "Tab1 should be activated");

    EventUtils.synthesizeKey(advanceKey, { metaKey: true });
    is(
      gBrowser.selectedTab,
      tab2,
      "Tab2 should be activated by pressing Ctrl+" + advanceKey + " on Tab1"
    );

    EventUtils.synthesizeKey(advanceKey, { metaKey: true });
    is(
      gBrowser.selectedTab,
      tab3,
      "Tab3 should be activated by pressing Ctrl+" + advanceKey + " on Tab2"
    );

    EventUtils.synthesizeKey(reverseKey, { metaKey: true });
    is(
      gBrowser.selectedTab,
      tab2,
      "Tab2 should be activated by pressing Ctrl+" + reverseKey + " on Tab3"
    );

    EventUtils.synthesizeKey(reverseKey, { metaKey: true });
    is(
      gBrowser.selectedTab,
      tab1,
      "Tab1 should be activated by pressing Ctrl+" + reverseKey + " on Tab2"
    );
  } else {
    gBrowser.selectedTab = tab2;
    EventUtils.synthesizeKey("VK_F4", { type: "keydown", ctrlKey: true });

    isnot(
      gBrowser.selectedTab,
      tab2,
      "Tab2 should be closed by pressing Ctrl+F4 on Tab2"
    );
    is(
      gBrowser.tabs.length,
      3,
      "The count of tabs should be 3 since tab2 should be closed"
    );

    // NOTE: keypress event shouldn't be fired since the keydown event should
    //       be consumed by tab2.
    EventUtils.synthesizeKey("VK_F4", { type: "keyup", ctrlKey: true });
    is(
      gBrowser.tabs.length,
      3,
      "The count of tabs should be 3 since renaming key events shouldn't close other tabs"
    );
  }

  gBrowser.selectedTab = tab3;
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeCurrentTab();
  }
});

/*
 * Ctrl+Tab and Ctrl+arrows start from the selected tab, also when the tab strip
 * had keyboard focus before another tab was selected.
 */
add_task(async function test_keyboard_focus_follows_selection() {
  await SpecialPowers.pushPrefEnv({
    set: [["browser.ctrlTab.sortByRecentlyUsed", false]],
  });

  let tab1 = gBrowser.selectedTab;
  let [tab2, tab3, tab4, tab5, tab6] = Array.from({ length: 5 }, () =>
    BrowserTestUtils.addTab(gBrowser)
  );
  let { tabContainer } = gBrowser;

  Services.focus.setFocus(tab1, Services.focus.FLAG_BYKEY);
  is(tabContainer.ariaFocusedItem, tab1, "Tab1 has the keyboard focus");

  info("Select another tab while the tab strip has the focus");
  await BrowserTestUtils.switchTab(gBrowser, tab3);
  is(document.activeElement, tab3, "The focus moved to tab3");
  is(tabContainer.ariaFocusedItem, tab3, "Keyboard focus moved to tab3");
  ok(
    !tab1.hasAttribute("aria-activedescendant"),
    "Tab1 no longer has an active descendant"
  );
  EventUtils.synthesizeKey("VK_TAB", { ctrlKey: true });
  is(gBrowser.selectedTab, tab4, "Ctrl+Tab selected the tab after tab3");

  await BrowserTestUtils.switchTab(gBrowser, tab5);
  EventUtils.synthesizeKey("KEY_ArrowRight", { accelKey: true });
  is(tabContainer.ariaFocusedItem, tab6, "Ctrl+arrow moved on from tab5");
  is(gBrowser.selectedTab, tab5, "Tab5 is still selected");

  info("Select another tab after the focus left the tab strip");
  gBrowser.selectedBrowser.focus();
  await BrowserTestUtils.switchTab(gBrowser, tab2);
  is(tabContainer.ariaFocusedItem, null, "No tab has the keyboard focus");
  EventUtils.synthesizeKey("VK_TAB", { ctrlKey: true });
  is(gBrowser.selectedTab, tab3, "Ctrl+Tab selected the tab after tab2");

  for (let tab of [tab2, tab3, tab4, tab5, tab6]) {
    BrowserTestUtils.removeTab(tab);
  }
});
