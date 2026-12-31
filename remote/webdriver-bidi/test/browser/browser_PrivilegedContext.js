/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { RemoteAgent: RemoteAgentModule } = ChromeUtils.importESModule(
  "chrome://remote/content/components/RemoteAgent.sys.mjs"
);
const { WebDriverBiDi } = ChromeUtils.importESModule(
  "chrome://remote/content/webdriver-bidi/WebDriverBiDi.sys.mjs"
);

const PRIVILEGED_URL = "about:certificate";
const WEB_URL = "https://example.com/";

const PAGES = [
  { url: PRIVILEGED_URL, remoteType: "privilegedabout", isPrivileged: true },
  { url: WEB_URL, remoteType: "web", isPrivileged: false },
];

const ALLOW_SYSTEM_ACCESS_KEY = "RemoteAgent:AllowSystemAccess";

// The test harness always allows system access.
function setAllowSystemAccess(allow) {
  Object.defineProperty(RemoteAgentModule, "allowSystemAccess", {
    configurable: true,
    value: allow,
  });
  Services.ppmm.sharedData.set(ALLOW_SYSTEM_ACCESS_KEY, allow);
  Services.ppmm.sharedData.flush();
}

async function withSession(allowSystemAccess, callback) {
  setAllowSystemAccess(allowSystemAccess);
  const wdBiDi = new WebDriverBiDi(RemoteAgentModule);
  try {
    await wdBiDi.createSession({}, new Set(["bidi"]));
    await callback(wdBiDi.session);
  } finally {
    wdBiDi.deleteSession();
    setAllowSystemAccess(true);
    delete RemoteAgentModule.allowSystemAccess;
  }
}

add_setup(function () {
  ok(RemoteAgentModule.allowSystemAccess, "System access is allowed");
  ok(
    Services.ppmm.sharedData.get(ALLOW_SYSTEM_ACCESS_KEY),
    "Content processes know that system access is allowed"
  );
});

add_task(async function test_session_data() {
  for (const allowSystemAccess of [true, false]) {
    await withSession(allowSystemAccess, async session => {
      await session.execute("script", "addPreloadScript", {
        functionDeclaration: "() => { window.preloadScriptRan = true; }",
      });
      await session.execute("moz:debugging", "setDebuggerEnabled", {
        enabled: true,
      });
      await session.execute("session", "subscribe", {
        events: ["browsingContext.load", "log.entryAdded"],
      });

      const loadedUrls = [];
      const logEntries = [];
      session.messageHandler.on(
        "message-handler-protocol-event",
        (_, { name, data }) => {
          if (name == "browsingContext.load") {
            loadedUrls.push(data.url);
          } else if (name == "log.entryAdded") {
            logEntries.push(data.text);
          }
        }
      );

      for (const { url, remoteType, isPrivileged } of PAGES) {
        const message = `Page: ${url}, system access: ${allowSystemAccess}`;
        info(message);

        await BrowserTestUtils.withNewTab(url, async browser => {
          ok(
            browser.remoteType.startsWith(remoteType),
            `The page runs in a ${remoteType} process`
          );

          const { preloadScriptRan, debuggerEnabled } =
            await SpecialPowers.spawn(
              browser,
              [session.messageHandler.internalSessionId, message],
              async (internalSessionId, text) => {
                content.wrappedJSObject.console.log(text);

                const messageHandler = content.windowGlobalChild
                  .getActor("MessageHandlerFrame")
                  ._registry.getExistingMessageHandler(internalSessionId);
                let debuggerEnabled = true;
                try {
                  await messageHandler.handleCommand({
                    moduleName: "moz:debugging",
                    commandName: "_listScripts",
                    destination: { type: "WINDOW_GLOBAL" },
                  });
                } catch {
                  debuggerEnabled = false;
                }
                return {
                  preloadScriptRan:
                    content.wrappedJSObject.preloadScriptRan === true,
                  debuggerEnabled,
                };
              }
            );

          const expected = allowSystemAccess || !isPrivileged;
          is(preloadScriptRan, expected, "Preload script ran");
          is(debuggerEnabled, expected, "Debugger is enabled");
          await TestUtils.waitForCondition(
            () => loadedUrls.includes(url),
            "Wait for the load event, which doesn't need system access"
          );
          if (expected) {
            await TestUtils.waitForCondition(
              () => logEntries.includes(message),
              "Wait for the log entry"
            );
          }
        });
      }

      is(
        logEntries.some(text => text.includes(PRIVILEGED_URL)),
        allowSystemAccess,
        "Client gets the log entry of the privileged page"
      );
    });
  }
});

add_task(async function test_getRealms() {
  await withSession(false, async session => {
    await BrowserTestUtils.withNewTab(PRIVILEGED_URL, async () => {
      await BrowserTestUtils.withNewTab(WEB_URL, async () => {
        const { realms } = await session.execute("script", "getRealms", {});
        ok(
          realms.some(realm => realm.origin === "https://example.com"),
          "The realm of the web page is listed"
        );
        ok(
          !realms.some(realm => realm.origin.startsWith("about:")),
          "The realm of the privileged page is not listed"
        );
      });
    });
  });
});
