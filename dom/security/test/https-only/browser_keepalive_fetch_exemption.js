/* eslint-disable sdl/no-insecure-url */
// A frame of an exempt page is exempt too, although its own origin isn't.
"use strict";

const PATH = "/browser/dom/security/test/https-only/file_iframe_test.sjs?";

add_task(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [["dom.security.https_only_mode", true]],
  });
  await SpecialPowers.pushPermissions([
    {
      type: "https-only-load-insecure",
      allow: true,
      context: "http://example.com",
    },
  ]);

  await BrowserTestUtils.withNewTab(
    `http://example.com${PATH}keepalive`,
    async browser => {
      const frame = browser.browsingContext.children.find(
        bc => bc.currentURI.host == "example.org"
      );
      for (const keepalive of [false, true]) {
        const url = `http://example.org${PATH}org-fetch-${keepalive}`;
        const result = await SpecialPowers.spawn(
          frame,
          [url, keepalive],
          (...args) =>
            content.fetch(args[0], { keepalive: args[1] }).then(
              response => response.url,
              error => error.message
            )
        );
        is(result, url, `The fetch with keepalive=${keepalive} isn't upgraded`);
      }
    }
  );

  await SpecialPowers.popPermissions();
});
