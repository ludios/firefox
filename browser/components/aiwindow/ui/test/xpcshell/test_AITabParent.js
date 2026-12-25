/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

do_get_profile();

const { AITabParent } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/actors/AITabParent.sys.mjs"
);

// A web process can claim that one of its documents is about:smartpage.
add_task(async function test_messages_from_other_processes() {
  for (const [remoteType, scheme, accepted] of [
    ["privilegedabout", "moz-nullprincipal", true],
    ["webIsolated=https://example.com", "https", false],
    ["web", "moz-nullprincipal", false],
    ["web", "ai", true],
  ]) {
    const actor = new AITabParent();
    Object.defineProperty(actor, "manager", {
      value: {
        remoteType,
        documentPrincipal: { schemeIs: s => s == scheme },
      },
    });
    const answer = await actor.receiveMessage({ name: "AITab:GetHeadingFont" });
    Assert.equal(
      !!answer,
      accepted,
      `Answer to a ${scheme} document in a ${remoteType} process`
    );
  }
});
