/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs"
);

add_task(async function test_share_from_background_tab() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.webshare.enabled", true],
      ["dom.webshare.requireinteraction", false],
    ],
  });

  const shared = [];
  const cid = MockRegistrar.register("@mozilla.org/sharepicker;1", {
    QueryInterface: ChromeUtils.generateQI(["nsISharePicker"]),
    openerWindow: null,
    init() {},
    async share(title) {
      shared.push(title);
    },
  });
  registerCleanupFunction(() => MockRegistrar.unregister(cid));

  const share = (browser, title) =>
    SpecialPowers.spawn(browser, [title], title =>
      content.navigator.share({ title }).then(
        () => "shared",
        e => e.name
      )
    );

  await BrowserTestUtils.withNewTab("https://example.com", async background => {
    await BrowserTestUtils.withNewTab("https://example.org", async browser => {
      await SimpleTest.promiseFocus(browser);
      is(
        await share(background, "background"),
        "NotAllowedError",
        "A page in the background can't open the share dialog"
      );
      is(
        await share(browser, "foreground"),
        "shared",
        "The page in front of the user can"
      );
      Assert.deepEqual(shared, ["foreground"], "What was shared");
    });
  });
});
