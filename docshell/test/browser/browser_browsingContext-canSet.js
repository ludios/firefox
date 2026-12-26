/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PAGE =
  "https://example.com/browser/docshell/test/browser/dummy_page.html";
const FRAME =
  "https://example.org/browser/docshell/test/browser/dummy_page.html";

const SANDBOXED_NAVIGATION = 0x1;
const SANDBOXED_SCRIPTS = 0x80;

function addSandboxedFrame(browser) {
  return SpecialPowers.spawn(browser, [FRAME], async url => {
    const iframe = content.document.createElement("iframe");
    iframe.sandbox = "allow-scripts";
    iframe.src = url;
    const loaded = ContentTaskUtils.waitForEvent(iframe, "load");
    content.document.body.append(iframe);
    await loaded;
    return iframe.browsingContext;
  });
}

add_task(async function test_sandbox_flags() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const top = browser.browsingContext;
    const frame = await addSandboxedFrame(browser);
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

add_task(async function test_sandbox_flags_of_nested_frame() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const frame = await addSandboxedFrame(browser);
    const frameFlags = frame.sandboxFlags;

    const addNestedFrame = () =>
      SpecialPowers.spawn(frame, [], () => {
        const iframe = content.document.createElement("iframe");
        content.document.body.append(iframe);
        return iframe.browsingContext;
      });

    const nested = await addNestedFrame();
    is(nested.sandboxFlags, frameFlags, "A nested frame is sandboxed too");

    await SpecialPowers.spawn(frame, [], () => {
      content.document.querySelector("iframe").browsingContext.sandboxFlags = 0;
    });
    is(
      nested.sandboxFlags,
      frameFlags,
      "A sandboxed frame can't lift the sandbox of a nested one"
    );

    await SpecialPowers.spawn(browser, [], () => {
      content.document.querySelector("iframe").sandbox = "";
    });
    isnot(frame.sandboxFlags, frameFlags, "The frame's flags have changed");
    is(
      (await addNestedFrame()).sandboxFlags,
      frameFlags,
      "Flags added after the load don't apply to the loaded document"
    );

    await SpecialPowers.spawn(browser, [], () => {
      content.document.querySelector("iframe").removeAttribute("sandbox");
    });
    is(frame.sandboxFlags, 0, "The frame's flags have been removed");
    is(
      (await addNestedFrame()).sandboxFlags,
      frameFlags,
      "The loaded document stays sandboxed"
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

add_task(async function test_fields_that_only_the_parent_sets() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    await SpecialPowers.spawn(browser, [`${PAGE}#hash`], async url => {
      const bc = content.browsingContext;
      bc.useGlobalHistory = false;
      ok(bc.useGlobalHistory, "useGlobalHistory is unchanged");

      bc.timezoneOverride = "Pacific/Apia";
      is(bc.timezoneOverride, "", "timezoneOverride is unchanged");

      const changed = ContentTaskUtils.waitForEvent(content, "hashchange");
      content.docShell
        .QueryInterface(Ci.nsIWebNavigation)
        .loadURI(Services.io.newURI(url), {
          triggeringPrincipal: content.document.nodePrincipal,
          isCaptivePortalTab: true,
        });
      await changed;
      is(content.location.hash, "#hash", "loadURI ignores isCaptivePortalTab");
    });
  });
});
