/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Ensure the buttons at the buttom of the HTTPS-Only error page do not get
// displayed in an iframe (Bug 1909396), and that the parent process ignores
// what they would send.

add_task(async function test_iframe_buttons() {
  await BrowserTestUtils.withNewTab(
    "https://example.com/browser/dom/security/test/https-only/file_iframe_buttons.html",
    async function (browser) {
      await SpecialPowers.pushPrefEnv({
        set: [["dom.security.https_only_mode", true]],
      });

      await SpecialPowers.spawn(browser, [], async function () {
        const iframe = content.document.getElementById("iframe");
        const loaded = ContentTaskUtils.waitForEvent(iframe, "load");
        // eslint-disable-next-line sdl/no-insecure-url
        iframe.src = "http://nocert.example.com";
        await loaded;

        ok(
          !!iframe.contentWindow.document.getElementById("explanation-iframe"),
          "#explanation-iframe should exist"
        );

        is(
          iframe.contentWindow.document
            .getElementById("explanation-iframe")
            .getAttribute("hidden"),
          null,
          "#explanation-iframe should not be hidden"
        );

        for (const id of ["explanation-continue", "goBack", "openInsecure"]) {
          is(
            iframe.contentWindow.document.getElementById(id),
            null,
            `#${id} should have been removed`
          );
        }

        iframe.contentWindow.document.reloadWithHttpsOnlyException();
      });

      is(
        Services.perms.testPermissionFromPrincipal(
          Services.scriptSecurityManager.createContentPrincipalFromOrigin(
            // eslint-disable-next-line sdl/no-insecure-url
            "http://example.com"
          ),
          "https-only-load-insecure"
        ),
        Services.perms.UNKNOWN_ACTION,
        "The error page in the iframe can't add an exception for the top page"
      );
    }
  );
});
