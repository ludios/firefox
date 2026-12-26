"use strict";

/**
 * Tests that the popup of a sandboxed document is sandboxed if
 * browser.link.open_newwindow makes it use an existing window.
 */

add_task(async function test_sandboxed_popup_in_existing_window() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.link.open_newwindow", 1],
      ["browser.link.open_newwindow.restriction", 2],
      ["dom.disable_open_during_load", false],
    ],
  });
  await BrowserTestUtils.withNewTab("https://example.com/", async browser => {
    const opened = BrowserTestUtils.waitForNewWindow();
    const results = await SpecialPowers.spawn(browser, [], async () => {
      const isReused = content.wrappedJSObject.eval(`
        popup = open("", "", "width=400,height=400");
        const frame = popup.document.createElement("iframe");
        frame.sandbox = "allow-scripts allow-popups allow-same-origin";
        popup.document.body.append(frame);
        frame.contentWindow.open("about:blank?popup") === popup;
      `);
      const popup = Cu.unwaiveXrays(content.wrappedJSObject.popup);
      await ContentTaskUtils.waitForCondition(
        () => popup.document.URL == "about:blank?popup",
        "Waiting for the document of the popup"
      );
      return { isReused, flags: popup.document.sandboxFlagsAsString };
    });
    Assert.deepEqual(
      results,
      {
        isReused: true,
        flags: "allow-same-origin allow-scripts allow-popups",
      },
      "The new document in the window is sandboxed like the frame"
    );
    await BrowserTestUtils.closeWindow(await opened);
  });
});
