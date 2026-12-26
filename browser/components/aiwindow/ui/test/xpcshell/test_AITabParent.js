/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

do_get_profile();

const { AITabParent } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/actors/AITabParent.sys.mjs"
);
const { AITabStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/AITabStore.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

const PAGE_NAME = "a-stored-page";
const SMARTPAGE_URL = `about:smartpage?page=${PAGE_NAME}`;

const getBySlug = sinon.stub(AITabStore, "getBySlug").resolves(null);
registerCleanupFunction(() => getBySlug.restore());

/**
 * Creates the actor of a document shown in a selected tab.
 *
 * @param {object} options
 * @param {string} options.remoteType - Type of the process of the document.
 * @param {string} options.origin - What the parent process knows as its origin.
 * @param {string} options.url - The address its process reports.
 * @returns {{actor: AITabParent, tab: EventTarget}}
 */
function createActor({ remoteType, origin, url }) {
  getBySlug.resetHistory();

  const tab = new EventTarget();
  const browser = new EventTarget();
  browser.documentGlobal = new EventTarget();
  browser.documentGlobal.gBrowser = { getTabForBrowser: () => tab };
  tab.linkedBrowser = browser;
  tab.documentGlobal = browser.documentGlobal;

  const actor = new AITabParent();
  Object.defineProperties(actor, {
    manager: {
      value: {
        remoteType,
        documentPrincipal:
          Services.scriptSecurityManager.createContentPrincipalFromOrigin(
            origin
          ),
      },
    },
    browsingContext: {
      value: {
        top: { embedderElement: browser },
        currentURI: Services.io.newURI(url),
      },
    },
  });
  actor.actorCreated();
  return { actor, tab };
}

add_task(async function test_smartpage_is_answered() {
  const { actor } = createActor({
    remoteType: "privilegedabout",
    origin: "about:smartpage",
    url: SMARTPAGE_URL,
  });

  const answer = await actor.receiveMessage({ name: "AITab:GetPage" });

  Assert.deepEqual(answer, { success: true, page: null }, "Got an answer");
  Assert.deepEqual(getBySlug.args, [[PAGE_NAME]], "The page was looked up");
});

add_task(async function test_smartpage_looks_for_updates() {
  const { tab } = createActor({
    remoteType: "privilegedabout",
    origin: "about:smartpage",
    url: SMARTPAGE_URL,
  });

  tab.dispatchEvent(new Event("TabSelect"));
  await TestUtils.waitForCondition(() => getBySlug.called);

  Assert.deepEqual(getBySlug.args, [[PAGE_NAME]], "The page was looked up");
});

add_task(async function test_ai_document_is_answered() {
  const { actor } = createActor({
    remoteType: "webIsolated=ai://a-stored-page",
    origin: `ai://${PAGE_NAME}`,
    url: `ai://${PAGE_NAME}/`,
  });

  const answer = await actor.receiveMessage({ name: "AITab:GetPageInfo" });

  Assert.deepEqual(
    answer,
    { createdAtLabel: "", editable: false },
    "Got an answer"
  );
  Assert.deepEqual(getBySlug.args, [[PAGE_NAME]], "The page was looked up");
});

// A web process can claim that one of its documents is about:smartpage.
add_task(async function test_web_process_is_not_answered() {
  const { actor } = createActor({
    remoteType: "webIsolated=https://example.com",
    origin: "https://example.com",
    url: SMARTPAGE_URL,
  });

  const answer = await actor.receiveMessage({ name: "AITab:GetPage" });

  Assert.equal(answer, null, "Got no answer");
  Assert.ok(!getBySlug.called, "No page was looked up");
});

add_task(async function test_web_process_gets_no_updates() {
  const { tab } = createActor({
    remoteType: "webIsolated=https://example.com",
    origin: "https://example.com",
    url: SMARTPAGE_URL,
  });

  tab.dispatchEvent(new Event("TabSelect"));
  await TestUtils.waitForTick();

  Assert.ok(!getBySlug.called, "No page was looked up");
});
