"use strict";

// A navigation of one frame copies the session history entries of the others and
// of the top-level document. The copies have to stay the same, except if a new
// document takes the place of one whose frames were navigated.

const URL_BASE =
  getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "https://example.com"
  ) + "file_history_entry_copies.sjs";

// The query strings of the entries of the first frame.
function firstFrameEntries(browser) {
  const { sessionHistory } = browser.browsingContext;
  return Array.from({ length: sessionHistory.count }, (_, index) => {
    const root = sessionHistory.getEntryAtIndex(index);
    return root.GetChildAt(0).URI.query;
  });
}

async function setRedirect(query) {
  await fetch(
    `${URL_BASE}?setRedirect=${encodeURIComponent(query && "?" + query)}`
  );
}

function reloadFirstFrame(browser) {
  return SpecialPowers.spawn(browser.browsingContext.children[0], [], () => {
    content.location.reload();
  });
}

// Returns a function that ends the count and returns how often SessionStore and
// other listeners were told that an entry was replaced.
function countReplaceNotifications({ sessionHistory }) {
  let count = 0;
  const listener = {
    OnHistoryNewEntry() {},
    OnHistoryReload: () => true,
    OnHistoryGotoIndex() {},
    OnHistoryPurge() {},
    OnHistoryTruncate() {},
    OnHistoryReplaceEntry() {
      count++;
    },
    OnHistoryCommit() {},
    OnEntryUpdated() {},
    OnDocumentViewerEvicted() {},
    QueryInterface: ChromeUtils.generateQI([
      "nsISHistoryListener",
      "nsISupportsWeakReference",
    ]),
  };
  sessionHistory.addSHistoryListener(listener);
  return () => {
    sessionHistory.removeSHistoryListener(listener);
    return count;
  };
}

// Calls callback with a browser that has two entries with a copy each of the
// entry of the first frame.
async function withCopiedEntry(callback) {
  await setRedirect("");
  await BrowserTestUtils.withNewTab(URL_BASE + "?top", async browser => {
    const url = URL_BASE + "?frame=second&navigated";
    const loaded = BrowserTestUtils.browserLoaded(browser, true, url);
    await SpecialPowers.spawn(
      browser.browsingContext.children[1],
      [url],
      frameUrl => {
        content.document.notifyUserGestureActivation();
        content.location.href = frameUrl;
      }
    );
    await loaded;
    Assert.deepEqual(
      firstFrameEntries(browser),
      ["frame=first", "frame=first"],
      "The navigation of the second frame copied the entry of the first"
    );
    await callback(browser);
  });
}

registerCleanupFunction(() => setRedirect(""));

add_task(async function test_redirected_reload() {
  await withCopiedEntry(async browser => {
    const endCount = countReplaceNotifications(browser.browsingContext);
    await setRedirect("redirected");
    const loaded = BrowserTestUtils.browserLoaded(
      browser,
      true,
      URL_BASE + "?redirected"
    );
    await reloadFirstFrame(browser);
    await loaded;
    Assert.equal(endCount(), 1, "The listeners know that the entry changed");
    Assert.deepEqual(
      firstFrameEntries(browser),
      ["redirected", "redirected"],
      "The reload changed all copies"
    );
  });
});

add_task(async function test_redirected_reload_of_parent() {
  await withCopiedEntry(async browser => {
    const { sessionHistory } = browser.browsingContext;
    const entries = [0, 1].map(index => sessionHistory.getEntryAtIndex(index));
    entries.forEach(entry => {
      entry.hasUserInteraction = true;
    });
    const endCount = countReplaceNotifications(browser.browsingContext);

    await setRedirect("redirected");
    const loaded = BrowserTestUtils.browserLoaded(
      browser,
      false,
      URL_BASE + "?redirected"
    );
    browser.reload();
    await loaded;
    Assert.equal(endCount(), 1, "The listeners know that the entry changed");

    Assert.deepEqual(
      entries.map(entry => [entry.URI.query, entry.childCount]),
      [
        ["top", 2],
        ["redirected", 0],
      ],
      "Going back still leads to the old document before its frame navigated"
    );
    Assert.deepEqual(
      entries.map(entry => entry.hasUserInteraction),
      [true, true],
      "The entries keep whether the user interacted with them"
    );
  });
});

add_task(async function test_redirected_reload_without_document() {
  await withCopiedEntry(async browser => {
    await setRedirect("noContent");
    const stopped = TestUtils.topicObserved(
      "http-on-stop-request",
      channel => channel.QueryInterface(Ci.nsIChannel).URI.query == "noContent"
    );
    await reloadFirstFrame(browser);
    await stopped;
    await TestUtils.waitForTick();
    Assert.deepEqual(
      firstFrameEntries(browser),
      ["frame=first", "frame=first"],
      "The entry still describes the document that is there"
    );
  });
});

add_task(async function test_replaceState() {
  await withCopiedEntry(async browser => {
    await SpecialPowers.spawn(browser.browsingContext.children[0], [], () => {
      content.history.replaceState(null, "", "?replaced");
    });
    await TestUtils.waitForCondition(
      () => firstFrameEntries(browser)[1] == "replaced",
      "Waiting for the active entry"
    );
    Assert.deepEqual(
      firstFrameEntries(browser),
      ["replaced", "replaced"],
      "replaceState() changed all copies"
    );
  });
});
