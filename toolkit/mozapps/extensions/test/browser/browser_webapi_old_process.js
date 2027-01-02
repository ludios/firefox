/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/
 */

// The process that a tab had before it navigated to a privileged Mozilla domain
// can still send messages for the tab.

const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);

const OLD_URL = "https://example.org/";
const PRIVILEGED_URL = "https://example.com/";

function sendRequests() {
  sendAsyncMessage("WebAPIPromiseRequest", {
    type: "getAddonByID",
    callbackID: 1,
    args: ["test@example.com"],
  });
  sendAsyncMessage("WebAPICleanup", { ids: [] });
  sendAsyncMessage("Test:Sent");
}

add_task(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["extensions.webapi.testing", false],
      ["browser.tabs.remote.separatePrivilegedMozillaWebContentProcess", true],
      ["browser.tabs.remote.separatedMozillaDomains", "example.com"],
      ["fission.bfcacheInParent", true],
    ],
  });
  const { webAPI } = AddonManager;
  const getAddon = sinon.spy(webAPI, "getAddonByID");
  const clearInstalls = sinon.spy(webAPI, "clearInstalls");
  registerCleanupFunction(() => sinon.restore());

  const sendFrom = async messageManager => {
    getAddon.resetHistory();
    clearInstalls.resetHistory();
    const sent = BrowserTestUtils.waitForMessage(messageManager, "Test:Sent");
    messageManager.loadFrameScript(
      `data:application/javascript,(${encodeURI(sendRequests)})();`,
      false
    );
    await sent;
    return [getAddon.callCount, clearInstalls.callCount];
  };

  await BrowserTestUtils.withNewTab(OLD_URL, async browser => {
    const oldMessageManager = browser.messageManager;
    Assert.deepEqual(
      await sendFrom(oldMessageManager),
      [0, 0],
      "The API isn't for web pages"
    );

    BrowserTestUtils.startLoadingURIString(browser, PRIVILEGED_URL);
    await BrowserTestUtils.browserLoaded(browser, false, PRIVILEGED_URL);
    is(browser.remoteType, "privilegedmozilla", "The page is privileged");
    isnot(browser.messageManager, oldMessageManager, "The process changed");

    Assert.deepEqual(
      await sendFrom(oldMessageManager),
      [0, 0],
      "The API isn't for the previous page"
    );
    Assert.deepEqual(
      await sendFrom(browser.messageManager),
      [1, 1],
      "The API is for the privileged page"
    );
  });
});
