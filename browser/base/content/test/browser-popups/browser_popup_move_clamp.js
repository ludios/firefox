/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The largest values must not overflow and move a window off the screen.
add_task(async function test_move_clamped_to_screen() {
  let tab = await BrowserTestUtils.openNewForegroundTab(
    window.gBrowser,
    "https://example.net"
  );

  await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    let win = this.content.open(
      "https://example.net",
      "",
      "width=200,height=200"
    );
    await ContentTaskUtils.waitForEvent(win, "load");
    // Callers with the system principal aren't limited, so waive the Xray.
    let page = win.wrappedJSObject;

    let waitForPosition = async (x, y, msg) => {
      await ContentTaskUtils.waitForCondition(
        () => win.screenX == x && win.screenY == y,
        msg
      );
      Assert.ok(true, msg);
    };
    let { availLeft, availTop, availWidth, availHeight } = win.screen;
    let maxX = availLeft + availWidth - win.outerWidth;
    let maxY = availTop + availHeight - win.outerHeight;

    for (let method of ["moveTo", "moveBy"]) {
      page.moveTo(availLeft + 50, availTop + 50);
      await waitForPosition(availLeft + 50, availTop + 50, "Reset position.");
      page[method](0x7fffffff, 0x7fffffff);
      await waitForPosition(maxX, maxY, `${method}() to the lower right.`);
      page[method](-0x80000000, -0x80000000);
      await waitForPosition(
        availLeft,
        availTop,
        `${method}() to the upper left.`
      );
    }

    win.close();
  });

  BrowserTestUtils.removeTab(tab);
});
