"use strict";

// The change events of cookieStore only tell of cookies that the page can read.

const TEST_URL_OTHER_SITE =
  "https://example.org/" + TEST_PATH + "file_empty.html";

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      [
        "network.cookie.cookieBehavior",
        Ci.nsICookieService.BEHAVIOR_PARTITION_FOREIGN,
      ],
      ["network.cookieJarSettings.unblocked_for_testing", true],
      ["network.cookie.CHIPS.enabled", true],
      // The events depend on the cookies that a process gets, so have the
      // documents of a site in one process.
      ["dom.ipc.processCount.webIsolated", 1],
    ],
  });
  registerCleanupFunction(() => Services.cookies.removeAll());
});

function listen(browserOrBC) {
  return SpecialPowers.spawn(browserOrBC, [], () => {
    let log = (content.cookieChanges = []);
    content.cookieStore.addEventListener("change", event => {
      log.push(...event.changed.map(c => `${c.name}=${c.value}`));
      log.push(...event.deleted.map(c => `-${c.name}`));
    });
  });
}

// Waits for the last change, and returns all that the page heard of.
function waitForChange(browserOrBC, last) {
  return SpecialPowers.spawn(browserOrBC, [last], async lastChild => {
    await ContentTaskUtils.waitForCondition(
      () => content.cookieChanges.includes(lastChild),
      `event for ${lastChild}`
    );
    return content.cookieChanges;
  });
}

function setCookie(browserOrBC, cookie) {
  return SpecialPowers.spawn(browserOrBC, [cookie], cookieChild => {
    content.document.cookie = cookieChild;
  });
}

async function openTabWithFrame() {
  let tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_TOP_PAGE
  );
  await SpecialPowers.spawn(
    tab.linkedBrowser,
    [TEST_URL_OTHER_SITE],
    async url => {
      let frame = content.document.createElement("iframe");
      frame.src = url;
      let loaded = ContentTaskUtils.waitForEvent(frame, "load");
      content.document.body.append(frame);
      await loaded;
    }
  );
  let frame = tab.linkedBrowser.browsingContext.children[0];
  await listen(frame);
  return { tab, frame };
}

async function setFirstPartyCookies(browser) {
  await SpecialPowers.spawn(browser, [], async () => {
    content.document.cookie = "document=1; path=/; Secure; SameSite=None";
    await content.cookieStore.set({
      name: "store",
      value: "1",
      sameSite: "none",
    });
    await content.fetch("setFetchCookie.sjs");
    await content.cookieStore.delete("document");
  });
}

const FIRST_PARTY_CHANGES = [
  "document=1",
  "store=1",
  "thirdPartyFetch=value",
  "-document",
];

add_task(async function test_third_party_frame() {
  Services.cookies.removeAll();
  let firstParty = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_URL_OTHER_SITE
  );
  await listen(firstParty.linkedBrowser);
  let { tab, frame } = await openTabWithFrame();

  await setFirstPartyCookies(firstParty.linkedBrowser);
  Assert.deepEqual(
    await waitForChange(firstParty.linkedBrowser, "-document"),
    FIRST_PARTY_CHANGES,
    "the first party hears of its cookies"
  );

  Assert.deepEqual(
    await SpecialPowers.spawn(frame, [], () => content.cookieChanges),
    [],
    "the third-party frame doesn't hear of them"
  );
  await setCookie(frame, "partitioned=1; Secure; SameSite=None; Partitioned");
  Assert.deepEqual(
    await waitForChange(frame, "partitioned=1"),
    ["partitioned=1"],
    "the third-party frame only hears of its partitioned cookie"
  );

  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(firstParty);
});

add_task(async function test_third_party_frame_with_storage_access() {
  Services.cookies.removeAll();
  await SpecialPowers.pushPermissions([
    {
      type: "3rdPartyStorage^https://example.org",
      allow: true,
      context: "https://example.com",
    },
  ]);
  let firstParty = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_URL_OTHER_SITE
  );
  let { tab, frame } = await openTabWithFrame();

  await setFirstPartyCookies(firstParty.linkedBrowser);
  Assert.deepEqual(
    await waitForChange(frame, "-document"),
    FIRST_PARTY_CHANGES,
    "the frame hears of the cookies that it has access to"
  );

  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(firstParty);
  await SpecialPowers.popPermissions();
});

add_task(async function test_path() {
  Services.cookies.removeAll();
  let tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    TEST_TOP_PAGE
  );
  await listen(tab.linkedBrowser);
  await setCookie(tab.linkedBrowser, "elsewhere=1; path=/elsewhere");
  await setCookie(tab.linkedBrowser, "last=1");
  Assert.deepEqual(
    await waitForChange(tab.linkedBrowser, "last=1"),
    ["last=1"],
    "the page doesn't hear of a cookie of another path"
  );
  BrowserTestUtils.removeTab(tab);
});
