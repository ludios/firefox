/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

const PATH = "/browser/toolkit/components/extensions/test/browser/";
const REMOTE = `https://example.org${PATH}file_remote_css.sjs`;

function css(id) {
  return `
    @import "${REMOTE}?${id}";
    #${id} { display: block; width: fit-content; content: url("${REMOTE}?image"); }
  `;
}

async function testStyles(browser) {
  await SpecialPowers.spawn(browser, [], async () => {
    for (const id of ["file", "code"]) {
      const element = content.document.createElement("div");
      element.id = id;
      content.document.body.append(element);
      await ContentTaskUtils.waitForCondition(
        () => element.getBoundingClientRect().width == 37,
        `The remote image is loaded for "${id}"`
      );
      is(
        content.getComputedStyle(element).color,
        "rgb(1, 2, 3)",
        `The remote sheet is imported for "${id}"`
      );
    }
  });
}

// The CSS of an extension may use sheets and images of any site, also in the
// processes for containers and private windows.
add_task(async function test_remote_css_of_extension() {
  const extension = ExtensionTestUtils.loadExtension({
    incognitoOverride: "spanning",
    manifest: {
      permissions: ["*://example.com/*"],
      content_scripts: [
        {
          matches: ["*://example.com/*"],
          css: ["style.css"],
          js: ["script.js"],
        },
      ],
    },
    background() {
      browser.runtime.onMessage.addListener(async (code, { tab }) => {
        await browser.tabs.insertCSS(tab.id, { code });
        browser.test.sendMessage("ready");
      });
    },
    files: {
      "style.css": css("file"),
      // Scripts wait for the sheets.
      "script.js": `browser.runtime.sendMessage(${JSON.stringify(css("code"))});`,
    },
  });
  await extension.startup();

  const privateWindow = await BrowserTestUtils.openNewBrowserWindow({
    private: true,
  });
  for (const [win, options] of [
    [window, {}],
    [window, { userContextId: 1 }],
    [privateWindow, {}],
  ]) {
    const url = `https://example.com${PATH}`;
    const tab = BrowserTestUtils.addTab(win.gBrowser, url, options);
    await extension.awaitMessage("ready");
    await testStyles(tab.linkedBrowser);
    BrowserTestUtils.removeTab(tab);
  }
  await BrowserTestUtils.closeWindow(privateWindow);

  await extension.unload();
});
