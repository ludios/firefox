/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Tests that what the browser's own UI copies in a private window is marked, so
// that clipboard managers don't keep it.

const { BrowserUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/BrowserUtils.sys.mjs"
);

const TEXT = "https://example.com/private";

const clipboardHelper = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(
  Ci.nsIClipboardHelper
);

async function check(copy, marked, message) {
  await SimpleTest.promiseClipboardChange(TEXT, copy);
  is(
    Services.clipboard.hasDataMatchingFlavors(
      ["x-kde-passwordManagerHint"],
      Ci.nsIClipboard.kGlobalClipboard
    ),
    marked,
    message
  );
}

add_task(async function test_copy_in_private_window() {
  const windowGlobal = win =>
    win.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal;

  let privateWin = await BrowserTestUtils.openNewBrowserWindow({
    private: true,
  });
  await SimpleTest.promiseFocus(privateWin);
  await check(
    () => clipboardHelper.copyString(TEXT),
    true,
    "A string that is copied while a private window is active is marked"
  );
  await check(
    () => clipboardHelper.copyString(TEXT, windowGlobal(window)),
    false,
    "A string that is copied for a normal window isn't marked"
  );
  await check(
    () => BrowserUtils.copyLink(TEXT, "Title"),
    true,
    "A link that is copied while a private window is active is marked"
  );

  await SimpleTest.promiseFocus(window);
  await check(
    () => clipboardHelper.copyString(TEXT),
    false,
    "A string that is copied while a normal window is active isn't marked"
  );
  await check(
    () => clipboardHelper.copyString(TEXT, windowGlobal(privateWin)),
    true,
    "A string that is copied for a private window is marked"
  );
  await check(
    () => BrowserUtils.copyLink(TEXT, "Title"),
    false,
    "A link that is copied while a normal window is active isn't marked"
  );

  await BrowserTestUtils.closeWindow(privateWin);
});
