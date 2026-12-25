/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PAGE =
  "https://example.com/browser/docshell/test/browser/dummy_page.html";
const FRAME =
  "https://example.org/browser/docshell/test/browser/dummy_page.html";

const SANDBOXED_NAVIGATION = 0x1;
const SANDBOXED_SCRIPTS = 0x80;

add_task(async function test_sandbox_flags() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const top = browser.browsingContext;
    const frame = await SpecialPowers.spawn(browser, [FRAME], async url => {
      const iframe = content.document.createElement("iframe");
      iframe.sandbox = "allow-scripts";
      iframe.src = url;
      const loaded = ContentTaskUtils.waitForEvent(iframe, "load");
      content.document.body.append(iframe);
      await loaded;
      return iframe.browsingContext;
    });
    isnot(
      frame.currentWindowGlobal.osPid,
      top.currentWindowGlobal.osPid,
      "The frame runs in another process"
    );

    const frameFlags = frame.sandboxFlags;
    ok(frameFlags & SANDBOXED_NAVIGATION, "The frame is sandboxed");
    is(top.sandboxFlags, 0, "The toplevel page isn't sandboxed");

    await SpecialPowers.spawn(frame, [], () => {
      content.browsingContext.sandboxFlags = 0;
      content.browsingContext.top.sandboxFlags = 0xffffffff;
    });
    is(frame.sandboxFlags, frameFlags, "A frame can't lift its own sandbox");
    is(top.sandboxFlags, 0, "A frame can't sandbox its embedder");

    await SpecialPowers.spawn(browser, [], () => {
      content.document.querySelector("iframe").sandbox = "";
    });
    ok(frame.sandboxFlags & SANDBOXED_SCRIPTS, "The embedder can add flags");

    await SpecialPowers.spawn(browser, [], () => {
      content.document.querySelector("iframe").removeAttribute("sandbox");
    });
    is(frame.sandboxFlags, 0, "The embedder can remove flags");

    await SpecialPowers.spawn(browser, [SANDBOXED_NAVIGATION], flag => {
      content.browsingContext.sandboxFlags = flag;
      content.browsingContext.sandboxFlags = 0;
    });
    is(
      top.sandboxFlags,
      SANDBOXED_NAVIGATION,
      "A toplevel page can add flags to itself, but not remove them"
    );
  });
});

add_task(async function test_tracking_protection() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const setFromContent = value =>
      SpecialPowers.spawn(browser, [value], useTrackingProtection => {
        content.browsingContext.useTrackingProtection = useTrackingProtection;
      });

    await setFromContent(true);
    ok(browser.browsingContext.useTrackingProtection, "A page can turn it on");

    await setFromContent(false);
    ok(
      browser.browsingContext.useTrackingProtection,
      "A page can't turn it off"
    );

    browser.browsingContext.useTrackingProtection = false;
    ok(!browser.browsingContext.useTrackingProtection, "The parent can");
  });
});
