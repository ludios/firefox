"use strict";

/**
 * Tests that a popup that a sandboxed document opens in the parent process has
 * the sandbox flags of that document from its initial about:blank on, and that
 * a window that exists already keeps its own flags.
 */

const PRINCIPAL = Services.scriptSecurityManager.createContentPrincipal(
  Services.io.newURI("https://example.com/"),
  {}
);

async function testPopup({ openIn, sandbox, expectSandboxed }) {
  info(`Opening a popup in a new ${openIn} with sandbox="${sandbox}"`);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.link.open_newwindow", openIn == "window" ? 2 : 3],
      ["dom.disable_open_during_load", false],
    ],
  });

  const tab = BrowserTestUtils.addTab(gBrowser, "about:blank", {
    forceNotRemote: true,
  });
  const browser = tab.linkedBrowser;
  browser.docShell.createAboutBlankDocumentViewer(PRINCIPAL, PRINCIPAL);
  const doc = browser.contentDocument;

  const frame = doc.createElement("iframe");
  frame.sandbox = `allow-scripts allow-same-origin allow-popups ${sandbox}`;
  doc.body.append(frame);
  const openerFlags = frame.browsingContext.sandboxFlags;
  Assert.notEqual(openerFlags, 0, "The opener is sandboxed");

  const popup = frame.contentWindow.open("", "sandboxed-popup-test");
  Assert.ok(popup, "The popup should open");
  Assert.ok(!popup.browsingContext.currentRemoteType, "It isn't remote");
  Assert.ok(
    popup.document.nodePrincipal.equals(PRINCIPAL),
    "Its initial about:blank has the principal of the opener"
  );
  Assert.equal(
    popup.browsingContext.sandboxFlags,
    expectSandboxed ? openerFlags : 0,
    "The popup should have the right sandbox flags"
  );
  Assert.equal(
    popup.document.sandboxFlagsAsString,
    expectSandboxed ? frame.contentDocument.sandboxFlagsAsString : null,
    "Its initial about:blank should have the right sandbox flags"
  );

  Assert.equal(
    doc.defaultView.open("", "sandboxed-popup-test"),
    popup,
    "The document that isn't sandboxed gets the same window"
  );
  Assert.equal(
    popup.browsingContext.sandboxFlags,
    expectSandboxed ? openerFlags : 0,
    "This doesn't change the sandbox flags"
  );

  const popupChromeWindow = popup.browsingContext.topChromeWindow;
  if (popupChromeWindow == window) {
    BrowserTestUtils.removeTab(
      gBrowser.getTabForBrowser(popup.browsingContext.embedderElement)
    );
  } else {
    await BrowserTestUtils.closeWindow(popupChromeWindow);
  }
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
}

add_task(async function test_sandboxed_popup_in_parent_process() {
  for (const openIn of ["tab", "window"]) {
    await testPopup({ openIn, sandbox: "", expectSandboxed: true });
    await testPopup({
      openIn,
      sandbox: "allow-popups-to-escape-sandbox",
      expectSandboxed: false,
    });
  }
});
