/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

function sendPrompt(browser, args) {
  return SpecialPowers.spawn(browser, [args], async promptArgs => {
    const answer = await content.windowGlobalChild
      .getActor("Prompt")
      .sendQuery("Prompt:Open", promptArgs);
    return answer.ok;
  });
}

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

add_task(async function test_window_prompt_names_origin() {
  for (const [promptType, uri, page, title] of [
    [
      "promptPassword",
      "chrome://global/content/commonDialog.xhtml",
      "https://example.com/",
      "example.com",
    ],
    [
      "select",
      "chrome://global/content/selectDialog.xhtml",
      "http://mochi.test:8888/",
      "http://mochi.test:8888",
    ],
  ]) {
    await BrowserTestUtils.withNewTab(page, async browser => {
      const opened = BrowserTestUtils.promiseAlertDialogOpen(null, uri);
      const answer = sendPrompt(browser, {
        modalType: Services.prompt.MODAL_TYPE_WINDOW,
        promptType,
        title: "Password Required",
        text: "Please enter your Primary Password.",
        list: ["one"],
      });
      const win = await opened;
      Assert.equal(
        win.document.title,
        title,
        `a ${promptType} window names the page's origin`
      );
      const closed = BrowserTestUtils.windowClosed(win);
      win.document.querySelector("dialog").getButton("cancel").click();
      await closed;
      Assert.ok(!(await answer), "the prompt was cancelled");
    });
  }
});

add_task(async function test_tab_switch_checkbox_is_unchecked() {
  await BrowserTestUtils.withNewTab("https://example.com/", async browser => {
    const tab = gBrowser.selectedTab;
    const otherTab = await BrowserTestUtils.openNewForegroundTab(gBrowser);

    const opened = BrowserTestUtils.promiseAlertDialogOpen();
    const answer = sendPrompt(browser, {
      modalType: Services.prompt.MODAL_TYPE_CONTENT,
      promptType: "alertCheck",
      title: "",
      text: "Hello",
      checkLabel: "Remember me",
      checked: true,
      inPermitUnload: true,
    });
    const win = await opened;
    Assert.equal(
      gBrowser.selectedTab,
      otherTab,
      "the prompt doesn't switch to its tab"
    );
    await BrowserTestUtils.switchTab(gBrowser, tab);
    const { checkbox, button0 } = win.Dialog.ui;
    Assert.ok(BrowserTestUtils.isVisible(checkbox), "there is a checkbox");
    Assert.ok(!checkbox.checked, "the checkbox is unchecked");
    button0.click();
    await answer;
    Assert.equal(
      Services.perms.testPermissionFromPrincipal(
        browser.contentPrincipal,
        "focus-tab-by-prompt"
      ),
      Services.perms.UNKNOWN_ACTION,
      "the page can't switch to its tab"
    );

    BrowserTestUtils.removeTab(otherTab);
  });
});
