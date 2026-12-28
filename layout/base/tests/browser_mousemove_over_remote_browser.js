/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// PresShell::GetFrameForMouseMove remembers where the pointer hits a remote
// browser. This moves the mouse over a browser window in many states and checks
// that each event goes to the element that is there. A debug build also asserts
// that the remembered result is the one that hit testing would return.

const PAGE = "https://example.com/document-builder.sjs?html=<h1>Hello";

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["full-screen-api.transition-duration.enter", "0 0"],
      ["full-screen-api.transition-duration.leave", "0 0"],
    ],
  });
});

function painted() {
  return new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

/**
 * Moves the mouse in the window.
 *
 * @param {number} x
 * @param {number} y
 * @returns {?Element} The target of the event, null if this document got none.
 */
function moveTo(x, y) {
  let target = null;
  const listener = event => {
    target = event.target;
  };
  window.addEventListener("mousemove", listener, { capture: true, once: true });
  EventUtils.synthesizeMouseAtPoint(x, y, { type: "mousemove" }, window);
  window.removeEventListener("mousemove", listener, { capture: true });
  return target;
}

function describe(element) {
  return element
    ? `${element.localName}#${element.id}.${element.className}`
    : "nothing";
}

/**
 * Moves the mouse to points all over the content area and its surroundings.
 *
 * @param {string} state What the window looks like.
 * @returns {Set<Element>} The elements that got the events.
 */
function checkGrid(state) {
  const area = document.getElementById("browser").getBoundingClientRect();
  const targets = new Set();
  const wrong = [];
  const COUNT = 24;
  for (let row = 0; row <= COUNT; row++) {
    for (let column = 0; column <= COUNT; column++) {
      const x = area.left + ((area.width - 1) * column) / COUNT;
      const y = Math.max(0, area.top - 5) + ((area.height - 1) * row) / COUNT;
      let target = moveTo(x, y);
      if (target && target.ownerDocument != document) {
        // The document of the sidebar, with a remote browser of its own.
        target = target.documentGlobal.browsingContext.embedderElement;
      }
      const expected = document.elementFromPoint(x, y);
      if (!target && expected?.contentWindow) {
        continue; // The event went to a document in this process.
      }
      targets.add(target);
      if (target != expected) {
        wrong.push(
          `${x},${y}: ${describe(target)} instead of ${describe(expected)}`
        );
      }
    }
  }
  Assert.deepEqual(wrong, [], `Each event goes to the right element: ${state}`);
  return targets;
}

/**
 * Changes the window, and checks the events before and after it is painted.
 *
 * @param {string} state What the window looks like after the change.
 * @param {Function} change
 * @returns {Promise<Set<Element>>} The elements that got the events.
 */
async function checkChange(state, change) {
  await painted();
  checkGrid(`before ${state}`);
  await change();
  document.documentElement.getBoundingClientRect();
  checkGrid(`${state}, not painted yet`);
  await painted();
  return checkGrid(state);
}

function addOverlay(browser, style) {
  const overlay = document.createElement("div");
  overlay.style.cssText = `
    position: absolute; inset: 20% 30%; z-index: 100; background: lime;
    ${style}`;
  browser.closest(".browserStack").append(overlay);
  return overlay;
}

add_task(async function test_overlays() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const overlay = addOverlay(browser, "");
    let targets = await checkChange("overlay", () => {});
    Assert.ok(targets.has(overlay), "The overlay got events");
    Assert.ok(targets.has(browser), "The browser got events");

    for (const [style, isHit] of [
      ["pointer-events: none", false],
      ["pointer-events: auto", true],
      ["visibility: hidden", false],
      ["visibility: visible; opacity: 0", true],
      ["opacity: 1; transform: translate(-50px, 30px) rotate(20deg)", true],
      ["transform: none; border-radius: 50%", true],
      ["clip-path: circle(30%)", true],
      ["clip-path: none; inset: 60% 10% 10% 60%", true],
      ["transform-style: preserve-3d; transform: rotateX(30deg)", true],
      ["display: none", false],
      ["display: block; transform: none", true],
    ]) {
      targets = await checkChange(style, () => {
        overlay.style.cssText += `;${style}`;
      });
      Assert.equal(targets.has(overlay), isHit, `Overlay hit with ${style}`);
      Assert.ok(targets.has(browser), "The browser got events");
    }

    targets = await checkChange("overlay removed", () => overlay.remove());
    Assert.ok(!targets.has(overlay), "The overlay got no events");

    // A scroll container that lets events through, with a child that doesn't.
    const scroller = addOverlay(
      browser,
      "overflow: auto; pointer-events: none; background: none"
    );
    const child = document.createElement("div");
    child.style.cssText =
      "height: 50px; margin: 100px 0 2000px; pointer-events: auto";
    scroller.append(child);
    await checkChange("scroll container", () => {});
    await checkChange("scrolled", () => scroller.scrollTo(0, 80));
    await checkChange("scrolled back", () => scroller.scrollTo(0, 0));
    scroller.remove();
  });
});

add_task(async function test_animated_overlay() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const overlay = addOverlay(browser, "");
    const { left, top, width, height } = browser.getBoundingClientRect();
    const [x, y] = [left + width / 2, top + height / 2];
    const animation = overlay.animate(
      { transform: ["translateX(-10000px)", "none"] },
      { duration: 4000, easing: "steps(2, jump-none)" }
    );
    await animation.ready;
    await painted();
    info(`On the compositor: ${animation.isRunningOnCompositor}`);
    for (let i = 0; i < 8; i++) {
      Assert.equal(moveTo(x + i, y), browser, "The browser got the event");
    }
    Assert.less(animation.currentTime, 2000, "The overlay hasn't moved yet");
    await TestUtils.waitForCondition(() => animation.currentTime > 2000);
    Assert.equal(moveTo(x, y), overlay, "The overlay got the event");
    overlay.remove();
  });
});

add_task(async function test_process_switch() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const tab = gBrowser.getTabForBrowser(browser);
    for (const uri of ["about:config", PAGE]) {
      const loaded = BrowserTestUtils.browserLoaded(browser);
      await checkChange(`switching to ${uri}`, async () => {
        const switched = BrowserTestUtils.waitForEvent(
          tab,
          "TabRemotenessChange"
        );
        BrowserTestUtils.startLoadingURIString(browser, uri);
        await switched;
      });
      await loaded;
      Assert.equal(browser.isRemoteBrowser, uri == PAGE);
      await checkChange(`loaded ${uri}`, () => {});
    }
  });
});

add_task(async function test_browser_changes() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const stack = browser.closest(".browserStack");
    for (const style of [
      "border-radius: 80px; overflow: clip",
      "border-radius: 0; margin: 40px 60px",
      "margin: 0; clip-path: inset(50px round 30px)",
      "clip-path: none; transform: scale(0.7)",
      "transform: none; opacity: 0.5",
      "opacity: 1; pointer-events: none",
      "pointer-events: auto",
    ]) {
      const targets = await checkChange(style, () => {
        stack.style.cssText += `;${style}`;
      });
      Assert.equal(
        targets.has(browser),
        !style.includes("pointer-events: none"),
        `The browser gets events with ${style}`
      );
    }
    stack.style.cssText = "";
  });
});

add_task(async function test_status_panel_and_find_bar() {
  await BrowserTestUtils.withNewTab(PAGE, async () => {
    const label = document.getElementById("statuspanel-label");
    await checkChange("status panel", async () => {
      XULBrowserWindow.setOverLink("https://example.com/link");
      await TestUtils.waitForCondition(() => BrowserTestUtils.isVisible(label));
    });
    await checkChange("no status panel", () =>
      XULBrowserWindow.setOverLink("", { hideStatusPanelImmediately: true })
    );

    const findBar = await gFindBarPromise;
    const targets = await checkChange("find bar", () => findBar.open());
    Assert.ok(
      [...targets].some(target => findBar.contains(target)),
      "The find bar got events"
    );
    await checkChange("no find bar", () => findBar.close(true));
  });
});

add_task(async function test_popups() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    checkGrid("before the panel");

    const panel = document.createXULElement("panel");
    panel.setAttribute("noautohide", "true");
    const box = document.createXULElement("vbox");
    box.style.cssText = "width: 150px; height: 150px";
    panel.append(box);
    document.getElementById("mainPopupSet").append(panel);

    const shown = BrowserTestUtils.waitForPopupEvent(panel, "shown");
    panel.openPopup(browser, "overlap", 100, 100);
    await shown;
    await painted();
    const { left, top } = browser.getBoundingClientRect();
    for (let i = 0; i < 4; i++) {
      Assert.ok(
        panel.contains(moveTo(left + 160 + i, top + 160)),
        "The panel over the content got the event"
      );
      Assert.equal(
        moveTo(left + 40 + i, top + 40),
        browser,
        "The browser got the event beside the panel"
      );
    }
    const hidden = BrowserTestUtils.waitForPopupEvent(panel, "hidden");
    panel.hidePopup();
    await hidden;
    panel.remove();
    checkGrid("after the panel");

    const tooltip = document.createXULElement("tooltip");
    tooltip.setAttribute("label", "Some text in a tooltip");
    document.getElementById("mainPopupSet").append(tooltip);
    const tooltipShown = BrowserTestUtils.waitForPopupEvent(tooltip, "shown");
    tooltip.openPopup(browser, "overlap", 100, 100);
    await tooltipShown;
    await painted();
    checkGrid("tooltip");
    tooltip.hidePopup();
    tooltip.remove();
  });
});

add_task(async function test_drag_from_content() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    checkGrid("before the drag");
    const rect = browser.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const down = BrowserTestUtils.waitForContentEvent(browser, "mousedown");
    EventUtils.synthesizeMouseAtPoint(x, y, { type: "mousedown" }, window);
    await down;
    for (const [toX, toY] of [
      [x + 10, y + 10],
      [x, rect.top - 20],
      [x + 5, rect.top - 20],
      [x - 10, y - 10],
    ]) {
      EventUtils.synthesizeMouseAtPoint(
        toX,
        toY,
        { type: "mousemove", buttons: 1 },
        window
      );
    }
    const up = BrowserTestUtils.waitForContentEvent(browser, "mouseup");
    EventUtils.synthesizeMouseAtPoint(x, y, { type: "mouseup" }, window);
    await up;
    checkGrid("after the drag");
  });
});

add_task(async function test_tabs_split_view_and_zoom() {
  const tab1 = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  const tab2 = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);

  let targets = await checkChange("another tab", () =>
    BrowserTestUtils.switchTab(gBrowser, tab1)
  );
  Assert.ok(targets.has(tab1.linkedBrowser), "The selected tab got events");
  Assert.ok(!targets.has(tab2.linkedBrowser), "The other tab got none");

  await checkChange("zoomed page", () => FullZoom.enlarge(tab1.linkedBrowser));
  await checkChange("page with the normal zoom", () =>
    FullZoom.reset(tab1.linkedBrowser)
  );

  let splitView;
  targets = await checkChange("split view", async () => {
    splitView = gBrowser.addTabSplitView([tab1, tab2]);
    await TestUtils.waitForCondition(
      () =>
        splitView.hasActiveTab && gBrowser.tabpanels.hasAttribute("splitview")
    );
  });
  Assert.ok(targets.has(tab1.linkedBrowser), "The first browser got events");
  Assert.ok(targets.has(tab2.linkedBrowser), "The second browser got events");
  await checkChange("no split view", () => splitView.unsplitTabs());

  await checkChange("closed tab", () => BrowserTestUtils.removeTab(tab1));
  BrowserTestUtils.removeTab(tab2);
});

add_task(async function test_sidebar() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const extension = ExtensionTestUtils.loadExtension({
      manifest: { sidebar_action: { default_panel: "sidebar.html" } },
      useAddonManager: "temporary",
      files: {
        "sidebar.html": `<!DOCTYPE html><script src="sidebar.js"></script>`,
        "sidebar.js": `onload = () => browser.test.sendMessage("sidebar");
          browser.test.onMessage.addListener(() => {
            onmousemove = () => {
              onmousemove = null;
              browser.test.sendMessage("mousemove");
            };
            browser.test.sendMessage("listening");
          });`,
      },
    });
    const targets = await checkChange("sidebar", async () => {
      await extension.startup();
      await extension.awaitMessage("sidebar");
    });
    Assert.ok(targets.has(browser), "The browser got events");

    extension.sendMessage("listen");
    await extension.awaitMessage("listening");
    const sidebar = document.getElementById("sidebar").getBoundingClientRect();
    moveTo(sidebar.left + sidebar.width / 2, sidebar.top + sidebar.height / 2);
    await extension.awaitMessage("mousemove");
    Assert.ok(true, "The remote browser in the sidebar got an event");

    await checkChange("no sidebar", () => SidebarController.hide());
    await extension.unload();
  });
});

add_task(async function test_fullscreen() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const targets = await checkChange("fullscreen", async () => {
      const entered = BrowserTestUtils.waitForEvent(
        window,
        "MozDOMFullscreen:Entered"
      );
      await SpecialPowers.spawn(browser, [], async () => {
        content.document.notifyUserGestureActivation();
        await content.document.documentElement.requestFullscreen();
      });
      await entered;
      await TestUtils.waitForCondition(() => window.fullScreen);
    });
    Assert.ok(targets.has(browser), "The browser got events");
    await checkChange("not fullscreen", async () => {
      await SpecialPowers.spawn(browser, [], () =>
        content.document.exitFullscreen()
      );
      await TestUtils.waitForCondition(() => !window.fullScreen);
    });
  });
});
