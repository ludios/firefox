/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/*
 * The parent process only tells a content process of a visit if that has asked
 * about the URL. Test that all links get the right status nonetheless.
 */

const PATH = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  ""
);
const SENTINEL_URL = "https://example.net/sentinel";

// Adds a link, waits until the history has answered for it, and returns whether
// it's visited.
function addLink(browser, url) {
  return SpecialPowers.spawn(
    browser,
    [url, SENTINEL_URL],
    async (href, sentinelHref) => {
      // ElementState::VISITED
      const VISITED_STATE = 1 << 18;
      let link = content.document.createElement("a");
      link.href = href;
      link.textContent = "link ";
      // Links are looked up together, so the status of the first one is known
      // when the second one is visited.
      let sentinel = content.document.createElement("a");
      sentinel.href = sentinelHref;
      content.document.body.append(link, sentinel);
      let visited = el =>
        !!(content.InspectorUtils.getContentState(el) & VISITED_STATE);
      await ContentTaskUtils.waitForCondition(() => visited(sentinel));
      sentinel.remove();
      return visited(link);
    }
  );
}

function assertVisited(browser, url) {
  return assertLinkVisitedStatus(browser, url, {
    visitCount: 1,
    isVisited: true,
  });
}

// Opens two tabs of different sites.
function withTwoTabs(task) {
  return BrowserTestUtils.withNewTab(
    `https://example.com${PATH}empty_page.html`,
    browser1 =>
      BrowserTestUtils.withNewTab(
        `https://example.org${PATH}empty_page.html`,
        browser2 => {
          if (gFissionBrowser) {
            Assert.notEqual(
              browser1.frameLoader.remoteTab.osPid,
              browser2.frameLoader.remoteTab.osPid,
              "The tabs are in different processes"
            );
          }
          return task(browser1, browser2);
        }
      )
  );
}

add_setup(async function () {
  await PlacesTestUtils.addVisits(SENTINEL_URL);
  registerCleanupFunction(PlacesUtils.history.clear);
});

add_task(async function visits_added_to_history() {
  await withTwoTabs(async (browser1, browser2) => {
    const BOTH = "https://example.net/both";
    Assert.ok(!(await addLink(browser1, BOTH)));
    Assert.ok(!(await addLink(browser2, BOTH)));
    await PlacesTestUtils.addVisits(BOTH);
    await assertVisited(browser1, BOTH);
    await assertVisited(browser2, BOTH);

    const ONE = "https://example.net/one";
    Assert.ok(!(await addLink(browser1, ONE)));
    await PlacesTestUtils.addVisits(ONE);
    await assertVisited(browser1, ONE);
    await addLink(browser2, ONE);
    await assertVisited(browser2, ONE);

    const REMOVED = "https://example.net/removed";
    Assert.ok(!(await addLink(browser1, REMOVED)));
    await SpecialPowers.spawn(browser1, [REMOVED], href =>
      content.document.querySelector(`[href="${href}"]`).remove()
    );
    await PlacesTestUtils.addVisits(REMOVED);
    await addLink(browser1, REMOVED);
    await assertVisited(browser1, REMOVED);
  });
});

add_task(async function visits_by_loading_a_page() {
  function openInAnotherTab(browser, url) {
    return BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  }

  async function middleClick(browser, url) {
    let tab = gBrowser.getTabForBrowser(browser);
    if (!tab.selected) {
      await BrowserTestUtils.switchTab(gBrowser, tab);
    }
    let newTab = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
    await BrowserTestUtils.synthesizeMouseAtCenter(
      `a[href="${url}"]`,
      { button: 1 },
      browser
    );
    return newTab;
  }

  await withTwoTabs(async (browser1, browser2) => {
    for (let visit of [openInAnotherTab, middleClick]) {
      info(`Visit by ${visit.name}`);
      let url = `https://example.net${PATH}empty_page.html?${visit.name}`;

      Assert.ok(!(await addLink(browser1, url)));
      Assert.ok(!(await addLink(browser2, url)));
      let tab = await visit(browser1, url);
      await assertVisited(browser1, url);
      await assertVisited(browser2, url);
      BrowserTestUtils.removeTab(tab);

      url += "-link-added-later";
      Assert.ok(!(await addLink(browser1, url)));
      tab = await visit(browser1, url);
      await assertVisited(browser1, url);
      await addLink(browser2, url);
      await assertVisited(browser2, url);
      BrowserTestUtils.removeTab(tab);
    }
  });
});
