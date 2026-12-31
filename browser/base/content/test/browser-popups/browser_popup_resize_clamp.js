/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

// window.resizeTo() and window.resizeBy() from content should not be able to
// make a window much larger than the screen it is on. Without that bound a page
// can ask for a window whose painting buffers do not fit in graphics memory.
// The bound is twice the screen size, since the size reported for a screen is
// not always accurate.
add_task(async function test_resize_clamped_to_screen() {
  let tab = await BrowserTestUtils.openNewForegroundTab(
    window.gBrowser,
    "https://example.net"
  );

  await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    info("Opening popup.");
    let win = this.content.open(
      "https://example.net",
      "",
      "width=200,height=200"
    );

    await ContentTaskUtils.waitForEvent(win, "load");

    // Let a resize round-trip to the parent process and back.
    let settle = async () => {
      for (let i = 0; i < 30; i++) {
        await new Promise(r => win.requestAnimationFrame(r));
      }
    };

    let maxWidth = 2 * win.screen.width;
    let maxHeight = 2 * win.screen.height;
    info(
      `Screen is ${win.screen.width}x${win.screen.height}, so the bound is ` +
        `${maxWidth}x${maxHeight}.`
    );

    // A size that fits on the screen is honored as-is.
    win.resizeTo(400, 400);
    await settle();
    is(win.outerWidth, 400, "Width within the screen is honored.");
    is(win.outerHeight, 400, "Height within the screen is honored.");

    // A size far beyond the screen is clamped to the bound, rather than to some
    // much larger graphics limit such as the maximum texture size.
    win.resizeTo(99999999, 99999999);
    await settle();
    Assert.lessOrEqual(
      win.outerWidth,
      maxWidth,
      "resizeTo() far beyond the screen is clamped in width."
    );
    Assert.lessOrEqual(
      win.outerHeight,
      maxHeight,
      "resizeTo() far beyond the screen is clamped in height."
    );

    // The same bound applies to resizeBy(), whose deltas are added to the
    // current size and could otherwise overflow.
    win.resizeTo(400, 400);
    await settle();
    win.resizeBy(99999999, 99999999);
    await settle();
    Assert.lessOrEqual(
      win.outerWidth,
      maxWidth,
      "resizeBy() far beyond the screen is clamped in width."
    );
    Assert.lessOrEqual(
      win.outerHeight,
      maxHeight,
      "resizeBy() far beyond the screen is clamped in height."
    );

    // The largest value must not overflow and end below the minimum size. Waive
    // the Xray, because callers with the system principal aren't limited.
    for (let method of ["resizeTo", "resizeBy"]) {
      win.resizeTo(400, 400);
      await settle();
      win.wrappedJSObject[method](0x7fffffff, 0x7fffffff);
      await settle();
      Assert.greater(win.outerWidth, 400, `${method}() grows the width.`);
      Assert.greater(win.outerHeight, 400, `${method}() grows the height.`);
    }

    info("Closing popup.");
    win.close();
  });

  await BrowserTestUtils.removeTab(tab);
});

// The size in the features of window.open() has the same limits.
add_task(async function test_open_with_largest_size() {
  let tab = await BrowserTestUtils.openNewForegroundTab(
    window.gBrowser,
    "https://example.net"
  );

  await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    let win = this.content.open(
      "https://example.net",
      "",
      `width=${0x7fffffff},height=${0x7fffffff}`
    );
    await ContentTaskUtils.waitForEvent(win, "load");

    let { innerWidth, innerHeight, outerWidth, outerHeight, screen } = win;
    Assert.lessOrEqual(outerWidth, screen.width, "The width fits the screen.");
    Assert.lessOrEqual(outerHeight, screen.height, "The height fits, too.");
    Assert.greaterOrEqual(innerWidth, 100, "The width is large enough.");
    Assert.greaterOrEqual(innerHeight, 100, "The height is large enough.");

    win.close();
  });

  BrowserTestUtils.removeTab(tab);
});
