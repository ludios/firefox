/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// A compromised content process can send any arguments with a prompt. It must
// not be able to show the prompt as another site's.
add_task(async function test_child_cannot_choose_origin() {
  await SpecialPowers.pushPrefEnv({
    set: [["privacy.authPromptSpoofingProtection", true]],
  });

  await BrowserTestUtils.withNewTab("https://example.com/", async browser => {
    const { label } = gBrowser.selectedTab;
    const urlbarValue = gURLBar.value;

    const answer = SpecialPowers.spawn(
      browser,
      [Services.prompt.MODAL_TYPE_TAB],
      async modalType => {
        const bank =
          Services.scriptSecurityManager.createContentPrincipalFromOrigin(
            "https://bank.example"
          );
        const args = await content.windowGlobalChild
          .getActor("Prompt")
          .sendQuery("Prompt:Open", {
            modalType,
            promptType: "promptUserAndPass",
            title: "bank.example",
            useTitle: true,
            text: "Sign in",
            channel: bank,
            authOrigin: "bank.example",
            isTopLevelCrossDomainAuth: true,
            headerIconCSSValue:
              "url('chrome://branding/content/document_pdf.svg')",
            promptPrincipal: bank,
            _remoteId: "forged",
          });
        return args.ok;
      }
    );
    const dialogManager = gBrowser
      .getTabDialogBox(browser)
      .getTabDialogManager();
    const dialog = await TestUtils.waitForCondition(
      () => dialogManager.dialogs[0],
      "waiting for the dialog"
    );
    await dialog._dialogReady;

    const root = dialog.frameContentWindow.document.documentElement;
    Assert.equal(
      JSON.parse(root.getAttribute("headertitle")).raw,
      "example.com",
      "the dialog names the page's origin"
    );
    Assert.ok(
      !root.style.getPropertyValue("--icon-url").includes("document_pdf"),
      "the dialog doesn't have the icon"
    );
    Assert.equal(gURLBar.value, urlbarValue, "the address bar is unchanged");
    Assert.equal(gBrowser.selectedTab.label, label, "the tab is unchanged");

    dialog.frameContentWindow.Dialog.ui.button1.click();
    Assert.ok(!(await answer), "the prompt was cancelled");
  });
});
