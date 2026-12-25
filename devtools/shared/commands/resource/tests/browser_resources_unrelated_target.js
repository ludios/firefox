/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Test that a target can't tamper with the resources of the other targets.

const TEST_URI = `${URL_ROOT_SSL}style_document.html`;

add_task(async function () {
  const tab = await addTab(TEST_URI);
  const { client, resourceCommand, targetCommand } =
    await initResourceCommand(tab);
  const { CONSOLE_MESSAGE, COOKIE, STYLESHEET } = resourceCommand.TYPES;

  await resourceCommand.watchResources([CONSOLE_MESSAGE, COOKIE, STYLESHEET], {
    onAvailable() {},
  });

  const topTarget = targetCommand.targetFront;
  const iframeTarget = targetCommand
    .getAllTargets([targetCommand.TYPES.FRAME])
    .find(target => target != topTarget);
  ok(iframeTarget, "The iframe has its own target");

  const getTopResource = type =>
    resourceCommand
      .getAllResources(type)
      .find(resource => resource.targetFront == topTarget);
  const stylesheet = getTopResource(STYLESHEET);
  const cookies = getTopResource(COOKIE);
  const { resourceId, ruleCount } = stylesheet;
  const cookiesActorID = cookies.actorID;

  info("Update the resources of the document from the target of the iframe");
  iframeTarget.emit("resources-updated-array", [
    [STYLESHEET, [{ resourceId, resourceUpdates: { ruleCount: 1234 } }]],
    [
      COOKIE,
      [
        {
          resourceId: cookies.resourceId,
          resourceUpdates: { actorID: iframeTarget.actorID },
        },
      ],
    ],
    // The type in the resource shouldn't be used
    [
      CONSOLE_MESSAGE,
      [
        {
          resourceType: STYLESHEET,
          resourceId,
          resourceUpdates: { ruleCount: 1234 },
        },
      ],
    ],
  ]);
  is(stylesheet.ruleCount, ruleCount, "The stylesheet wasn't updated");
  is(cookies.actorID, cookiesActorID, "The cookies front wasn't updated");

  info("Destroy the resources of the document from the target of the iframe");
  iframeTarget.emit("resources-destroyed-array", [[STYLESHEET, [resourceId]]]);
  is(getTopResource(STYLESHEET), stylesheet, "The stylesheet is still there");

  info("Update the stylesheet from its own target");
  topTarget.emit("resources-updated-array", [
    [
      STYLESHEET,
      [
        {
          resourceId,
          resourceUpdates: {
            ruleCount: 1234,
            resourceId: "foo",
            resourceType: COOKIE,
            targetFront: {},
          },
        },
      ],
    ],
  ]);
  is(stylesheet.ruleCount, 1234, "The stylesheet was updated");
  is(stylesheet.resourceId, resourceId, "Its resourceId didn't change");
  is(stylesheet.resourceType, STYLESHEET, "Its type didn't change");
  is(stylesheet.targetFront, topTarget, "Its target didn't change");

  info("Destroy the stylesheet from its own target");
  topTarget.emit("resources-destroyed-array", [[STYLESHEET, [resourceId]]]);
  ok(
    !resourceCommand.getResourceById(STYLESHEET, resourceId),
    "The stylesheet was destroyed"
  );

  info("Add resources which pretend to come from another target");
  const cookiesCount = resourceCommand.getAllResources(COOKIE).length;
  iframeTarget.emit("resources-available-array", [
    [
      COOKIE,
      [{ actor: `${iframeTarget.actorID}1`, hosts: {}, resourceId: "foo" }],
    ],
    [
      CONSOLE_MESSAGE,
      [
        {
          resourceId: "bar",
          resourceType: COOKIE,
          targetFront: { isTopLevel: true },
          arguments: [],
        },
      ],
    ],
  ]);
  is(
    resourceCommand.getAllResources(COOKIE).length,
    cookiesCount,
    "Targets can't add resources which only the watcher sends"
  );
  is(
    resourceCommand.getResourceById(CONSOLE_MESSAGE, "bar").targetFront,
    iframeTarget,
    "The resource is related to the target it comes from"
  );

  targetCommand.destroy();
  await client.close();
});
