/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/
 */

// After a frame has navigated to another site, its old process can keep the old
// window for a while and send messages as that window.

"use strict";

const { LoginManagerParent } = ChromeUtils.importESModule(
  "resource://gre/modules/LoginManagerParent.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);

const OLD_ORIGIN = "https://example.com";
const NEW_ORIGIN = "https://example.org";

const SEARCH = {
  actionOrigin: "",
  searchString: "",
  previousResult: null,
  forcePasswordGeneration: true,
  hasBeenTypePassword: true,
  isProbablyANewPasswordField: true,
  scenarioName: "",
  inputMaxLength: -1,
};

/**
 * Navigates a frame to NEW_ORIGIN while its old process is too busy to let go
 * of the old window, and has the old window send a message.
 *
 * @param {string} actorName
 * @param {string} message
 * @param {object} data
 * @param {function(WindowGlobalParent): Promise} check
 *        Called with the new window before the old one goes away.
 */
async function sendFromOldWindow(actorName, message, data, check) {
  const url = OLD_ORIGIN + DIRECTORY_PATH + "empty.html";
  await BrowserTestUtils.withNewTab(url, async browser => {
    const getFrame = () =>
      browser.browsingContext.children[0]?.currentWindowGlobal;
    const hasNavigated = () =>
      getFrame()?.documentPrincipal.originNoSuffix == NEW_ORIGIN;
    let checked = false;
    browser.messageManager.addMessageListener("Test:GetState", () => ({
      navigated: hasNavigated(),
      checked,
    }));

    const oldProcess = SpecialPowers.spawn(
      browser,
      [
        url,
        NEW_ORIGIN + DIRECTORY_PATH + "empty.html",
        actorName,
        message,
        data,
      ],
      async (oldURL, newURL, actorName, message, data) => {
        const frame = content.document.createElement("iframe");
        frame.src = oldURL;
        const loaded = ContentTaskUtils.waitForEvent(frame, "load");
        content.document.body.append(frame);
        await loaded;

        const actor = frame.contentWindow.windowGlobalChild.getActor(actorName);
        frame.src = newURL;
        const getState = () =>
          docShell.messageManager.sendSyncMessage("Test:GetState")[0];
        while (!getState().navigated) {
          // Ask again.
        }
        actor.sendAsyncMessage(message, data);
        while (!getState().checked) {
          // Ask again.
        }
      }
    );

    try {
      await TestUtils.waitForCondition(hasNavigated, "Waiting for navigation");
      await check(getFrame());
    } finally {
      checked = true;
    }
    await oldProcess;
  });
}

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["signon.generation.available", true],
      ["signon.generation.enabled", true],
    ],
  });
  await LoginTestUtils.addLogin({
    origin: NEW_ORIGIN,
    username: "user",
    password: "secret",
  });
});

add_task(async function test_saved_logins() {
  const spy = sinon.spy(
    LoginManagerParent.prototype,
    "searchAutoCompleteEntries"
  );
  await sendFromOldWindow(
    "AutoComplete",
    "AutoComplete:StartSearch",
    {
      searchString: "",
      data: [
        {
          actorName: "LoginManager",
          options: { ...SEARCH, forcePasswordGeneration: false },
        },
      ],
    },
    async () => {
      await TestUtils.waitForCondition(() => spy.called, "Waiting for search");
      const { logins } = await spy.firstCall.returnValue;
      Assert.deepEqual(logins, [], "No logins of the new page's site");
      is(spy.firstCall.thisValue.origin, OLD_ORIGIN, "Searched as old window");
    }
  );
  spy.restore();
});

add_task(async function test_generated_password() {
  const spy = sinon.spy(LoginManagerParent.prototype, "getGeneratedPassword");
  await sendFromOldWindow(
    "LoginManager",
    "PasswordManager:autoCompleteLogins",
    SEARCH,
    async newWindow => {
      await TestUtils.waitForCondition(() => spy.called, "Waiting for search");
      const oldPassword = await spy.firstCall.returnValue;
      const newPassword = await newWindow
        .getActor("LoginManager")
        .getGeneratedPassword();
      ok(oldPassword, "The old window gets a password");
      ok(newPassword, "The new window gets a password");
      isnot(oldPassword, newPassword, "Each site has its own password");
    }
  );
  spy.restore();
});
