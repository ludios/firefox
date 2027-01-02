/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PAGE = "https://example.com/document-builder.sjs?html=<h1>MLS</h1>";
const OTHER = `https://example.org/document-builder.sjs?html=${encodeURIComponent(
  `<iframe src="${PAGE}"></iframe>`
)}`;

function createClient(context) {
  return SpecialPowers.spawn(context, [], async () => {
    const mls = new content.MLS();
    const identity = await mls.generateIdentity();
    const credential = await mls.generateCredential("alice");
    return [identity, credential].map(({ content: bytes }) =>
      Array.from(Cu.waiveXrays(bytes))
    );
  });
}

function canUseClient(context, client) {
  return SpecialPowers.spawn(context, [client], async clientBytes => {
    const mls = new content.MLS();
    const [identity, credential] = clientBytes.map(bytes =>
      Cu.cloneInto(new Uint8Array(bytes), content)
    );
    try {
      await mls.generateKeyPackage(identity, credential);
      return true;
    } catch {
      return false;
    }
  });
}

add_task(async function test_partition() {
  await SpecialPowers.pushPrefEnv({
    set: [
      [
        "network.cookie.cookieBehavior",
        Ci.nsICookieService.BEHAVIOR_PARTITION_FOREIGN,
      ],
    ],
  });

  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    const client = await createClient(browser);
    ok(await canUseClient(browser, client), "A site can use its client");

    await BrowserTestUtils.withNewTab(OTHER, async otherBrowser => {
      const [frame] = otherBrowser.browsingContext.children;
      ok(
        !(await canUseClient(frame, client)),
        "Its frame in another site can't use the client"
      );

      const frameClient = await createClient(frame);
      ok(await canUseClient(frame, frameClient), "The frame has its own");
      ok(
        !(await canUseClient(browser, frameClient)),
        "The site can't use that"
      );
    });
  });
});

add_task(async function test_blocked() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.cookie.cookieBehavior", Ci.nsICookieService.BEHAVIOR_REJECT],
    ],
  });

  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    await SpecialPowers.spawn(browser, [], () => {
      Assert.throws(
        () => new content.MLS(),
        /SecurityError/,
        "MLS can't be used if storage is blocked"
      );
    });
  });
});
