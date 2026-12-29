/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Exercise the checks against JSProcessActor and Transport layer
// around actor IDs and prefixes.
//
// This iframe is loaded in a distinct process, and will emit unexpected payloads
// (RDP packets, JSProcessActor messages) to try to confuse the parent process
// and ultimately the client/frontend.

const TEST_URI = `https://example.com/document-builder.sjs?html=${encodeURIComponent(`
  <title>Test page</title>
  <h1>Test page</h1>
  <iframe src="https://example.org/document-builder.sjs?html=<body>Iframe doc</body>"></iframe>
`)}`;

add_task(async function () {
  const tab = await addTab(TEST_URI);

  const commands = await CommandsFactory.forTab(tab);
  const { targetCommand } = commands;
  await targetCommand.startListening();
  const { targetFront } = targetCommand;

  let targets = targetCommand.getAllTargets(targetCommand.ALL_TYPES);
  is(
    targets.length,
    2,
    "The test page involves two targets: one for the top document and another one for the iframe"
  );
  const [topTargetFront, iframeTargetFront] = targets;
  is(topTargetFront, targetFront);

  const iframeBrowsingContext = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.document.querySelector("iframe").browsingContext
  );

  const topInnerWindowId =
    tab.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;
  is(
    topTargetFront.innerWindowId,
    topInnerWindowId,
    "Top target inner window id is the tab's one"
  );
  is(
    iframeTargetFront.innerWindowId,
    iframeBrowsingContext.currentWindowGlobal.innerWindowId,
    "Iframe target inner window id is the iframe's one"
  );

  // Retrieve the content process data object only once for all the tests
  const data = await SpecialPowers.spawn(iframeBrowsingContext, [], () => {
    const { ContentProcessWatcherRegistry } = ChromeUtils.importESModule(
      "resource://devtools/server/connectors/js-process-actor/ContentProcessWatcherRegistry.sys.mjs"
    );
    const watcherDataObjects = Array.from(
      ContentProcessWatcherRegistry.getAllExistingWatchersDataObjects()
    );
    is(
      watcherDataObjects.length,
      1,
      "We only have one watcher registered in the content process"
    );

    const { watcherActorID, forwardingPrefix } = watcherDataObjects[0];
    return { watcherActorID, forwardingPrefix };
  });

  info("Emit unexpected payload from the content process");

  info("Send a valid, but fake actor");
  await SpecialPowers.spawn(
    iframeBrowsingContext,
    [data.watcherActorID, data.forwardingPrefix],
    (watcherActorID, forwardingPrefix) => {
      const processActor =
        ChromeUtils.domProcessChild.getActor("DevToolsProcess");
      processActor.sendAsyncMessage("DevToolsProcessChild:targetAvailable", {
        watcherActorID,
        forwardingPrefix,
        targetActorForm: {
          // This doesn't impersonate any other process target and is considered legit
          actor: forwardingPrefix + "fakeActorID",
          threadActor: forwardingPrefix + "someActorID",
          targetType: "frame",
          innerWindowId: content.windowGlobalChild.innerWindowId,
          browsingContextID: content.browsingContext.id,
        },
      });
    }
  );

  info("Wait for the fake target front");
  await waitFor(
    () => targetCommand.getAllTargets(targetCommand.ALL_TYPES).length == 3
  );

  info(
    "Send a valid, but fake RDP packet as if it was coming from the iframe target front"
  );
  const onFakeScrolled = iframeTargetFront.once("contentScrolled");
  await SpecialPowers.spawn(
    iframeBrowsingContext,
    [data.forwardingPrefix, iframeTargetFront.actorID],
    (forwardingPrefix, iframeTargetActorID) => {
      const processActor =
        ChromeUtils.domProcessChild.getActor("DevToolsProcess");

      processActor.sendAsyncMessage("DevToolsProcessChild:packet", {
        prefix: forwardingPrefix,
        packet: {
          type: "contentScrolled",
          from: iframeTargetActorID,
          deltaY: 42,
        },
      });
    }
  );
  await onFakeScrolled;

  info(
    "Send an actor impersonating the top level target, by using its actor ID as well as its innerWindowId."
  );
  const onException = waitForParentProcessException(
    "doesn't relate to this process"
  );
  await SpecialPowers.spawn(
    iframeBrowsingContext,
    [
      data.watcherActorID,
      data.forwardingPrefix,
      topInnerWindowId,
      topTargetFront.actorID,
    ],
    (watcherActorID, forwardingPrefix, innerWindowId, topTargetActorID) => {
      const processActor =
        ChromeUtils.domProcessChild.getActor("DevToolsProcess");

      processActor.sendAsyncMessage("DevToolsProcessChild:targetAvailable", {
        watcherActorID,
        forwardingPrefix,
        targetActorForm: {
          actor: topTargetActorID,
          threadActor: forwardingPrefix + "someActorID",
          // The WindowGlobal matching this ID won't match the iframe JSProcessActor's process
          // and will be rejected
          innerWindowId,
          targetType: "frame",
        },
      });
    }
  );
  await onException;

  info(
    "Wait a bit to ensure we may process the unexpected payloads in the client"
  );
  await wait(500);

  info(
    "Assert that nothing expected happened after the emission of the unexpected payloads"
  );
  targets = targetCommand.getAllTargets(targetCommand.ALL_TYPES);
  is(targets.length, 3);
  is(targets[0], targetFront, "The top level target didn't change");
  is(targets[1], iframeTargetFront, "The iframe target didn't change");
  is(
    targets[2].actorID,
    data.forwardingPrefix + "fakeActorID",
    "We got an additional fake target"
  );

  info(
    "Evaluate JS on both targets to ensure they are still the expected ones"
  );
  const consoleFront = await targetFront.getFront("console");
  const onEvaluationResult = consoleFront.once("evaluationResult");
  await consoleFront.evaluateJSAsync({ text: "document.title" });
  const result = await onEvaluationResult;
  is(
    JSON.stringify(result.result),
    `"Test page"`,
    "The top target evaluation is correct"
  );

  const iframeConsoleFront = await iframeTargetFront.getFront("console");
  const onIframeEvaluationResult = iframeConsoleFront.once("evaluationResult");
  await iframeConsoleFront.evaluateJSAsync({ text: "document.body.innerHTML" });
  const iframeResult = await onIframeEvaluationResult;
  is(
    JSON.stringify(iframeResult.result),
    `"Iframe doc"`,
    "The iframe target evaluation is correct"
  );

  await commands.destroy();
});

add_task(async function test_messages_about_other_processes() {
  const { commands, topTarget, iframeTarget, topContext, iframeContext } =
    await openTestTab();
  const { watcherFront } = commands;
  const watcherActorID = watcherFront.actorID;
  const forwardingPrefix = getForwardingPrefix(iframeTarget);

  const destroyedTargets = [];
  watcherFront.on("target-destroyed", front => destroyedTargets.push(front));
  const { ParentProcessWatcherRegistry } = ChromeUtils.importESModule(
    "resource://devtools/server/actors/watcher/ParentProcessWatcherRegistry.sys.mjs",
    { global: "shared" }
  );
  const bfcacheEvents = [];
  ParentProcessWatcherRegistry.getWatcher(watcherActorID).on(
    "bf-cache-navigation-pageshow",
    event => bfcacheEvents.push(event)
  );

  info("Send messages about the iframe from the process of the top document");
  await sendProcessActorMessage(topContext, "targetDestroyed", {
    actors: [
      { watcherActorID, targetActorForm: { actor: iframeTarget.actorID } },
    ],
    options: {},
  });
  await sendProcessActorMessage(topContext, "bf-cache-navigation-pageshow", {
    browsingContextId: iframeContext.id,
  });
  await sendProcessActorMessage(topContext, "bf-cache-navigation-pageshow", {
    browsingContextId: 0,
  });

  info("Send targets with the actors of the top document from the iframe");
  for (const attributes of [
    { actor: topTarget.actorID },
    { threadActor: topTarget.targetForm.threadActor },
    { inspectorActor: "root" },
  ]) {
    const onException = waitForParentProcessException(
      "Unexpected actor ID on target"
    );
    await sendProcessActorMessage(iframeContext, "targetAvailable", {
      watcherActorID,
      forwardingPrefix,
      targetActorForm: {
        actor: forwardingPrefix + "/fakeActorID",
        targetType: "frame",
        innerWindowId: iframeTarget.innerWindowId,
        browsingContextID: iframeContext.id,
        ...attributes,
      },
    });
    await onException;
  }

  info("Send a target of the top document from the parent process");
  const parentProcessPrefix = forwardingPrefix.replace(
    /process\d+/,
    "process0"
  );
  const onException = waitForParentProcessException(
    "doesn't relate to this process"
  );
  ChromeUtils.domProcessChild
    .getActor("DevToolsProcess")
    .sendAsyncMessage("DevToolsProcessChild:targetAvailable", {
      watcherActorID,
      forwardingPrefix: parentProcessPrefix,
      targetActorForm: {
        actor: parentProcessPrefix + "/fakeActorID",
        targetType: "frame",
        innerWindowId: topTarget.innerWindowId,
        browsingContextID: topContext.id,
        isTopLevelTarget: true,
      },
    });
  await onException;

  info("Send a message about each document from its own process");
  await sendProcessActorMessage(topContext, "bf-cache-navigation-pageshow", {
    browsingContextId: topContext.id,
  });
  const onDestroyed = watcherFront.once("target-destroyed");
  await sendProcessActorMessage(iframeContext, "targetDestroyed", {
    actors: [
      { watcherActorID, targetActorForm: { actor: iframeTarget.actorID } },
    ],
    options: {},
  });
  await onDestroyed;
  await waitFor(() => bfcacheEvents.length);

  Assert.deepEqual(
    destroyedTargets,
    [iframeTarget],
    "The iframe target was only destroyed by its own process"
  );
  Assert.deepEqual(
    bfcacheEvents.map(({ windowGlobal }) => windowGlobal.browsingContext),
    [topContext],
    "The bfcache event was only emitted for the process of its document"
  );

  await commands.destroy();
});

// WebExtensions get their top level target from TabDescriptor.getTarget
// instead of the watcher.
add_task(async function test_destroy_of_target_created_by_descriptor() {
  const { commands, topTarget, topContext, iframeContext } = await openTestTab({
    isWebExtension: true,
  });
  const { watcherFront } = commands;

  const destroyedTargets = [];
  watcherFront.on("target-destroyed", front => destroyedTargets.push(front));
  const message = {
    actors: [
      {
        watcherActorID: watcherFront.actorID,
        targetActorForm: { actor: topTarget.actorID },
      },
    ],
    options: {},
  };

  info("Destroy the top level target from the process of the iframe");
  const onException = waitForParentProcessException("Unsupported message");
  await sendProcessActorMessage(iframeContext, "targetDestroyed", message);
  await sendProcessActorMessage(iframeContext, "unknown", {});
  await onException;
  // Wait for a roundtrip, to have received all previous events.
  await watcherFront.getParentBrowsingContextID(iframeContext.id);
  Assert.deepEqual(destroyedTargets, [], "The target wasn't destroyed");

  info("Destroy the top level target from its own process");
  const onDestroyed = watcherFront.once("target-destroyed");
  await sendProcessActorMessage(topContext, "targetDestroyed", message);
  is(await onDestroyed, topTarget, "The target was destroyed");

  await commands.destroy();
});

add_task(async function test_targets_of_other_tabs() {
  const { commands, topTarget, iframeTarget, iframeContext } =
    await openTestTab({ listenForWorkers: true });
  const { targetCommand } = commands;
  const getTargets = () => targetCommand.getAllTargets(targetCommand.ALL_TYPES);

  const otherTab = await addTab(
    "https://example.net/document-builder.sjs?html=Other%20tab"
  );
  const context = otherTab.linkedBrowser.browsingContext;
  const { innerWindowId } = context.currentWindowGlobal;

  info("Send a target of a type which isn't watched");
  await sendTarget(commands, context, { targetType: "process" });

  info("Send targets which are related to the document of the other tab");
  for (const attributes of [
    {
      targetType: "frame",
      innerWindowId,
      browsingContextID: context.id,
      isTopLevelTarget: true,
    },
    { targetType: "frame", innerWindowId, browsingContextID: context.id },
    { targetType: "worker", relatedDocumentInnerWindowId: innerWindowId },
  ]) {
    const onException = waitForParentProcessException(
      "isn't part of the debugged context"
    );
    await sendTarget(commands, context, attributes);
    await onException;
  }

  // Wait for a roundtrip, to have received all previous events.
  await commands.watcherFront.getParentBrowsingContextID(context.id);
  Assert.deepEqual(
    getTargets(),
    [topTarget, iframeTarget],
    "The toolbox didn't get any target from the other tab"
  );
  is(targetCommand.targetFront, topTarget, "The top level target is the same");

  info("Spawn a real worker in the debugged tab");
  await SpecialPowers.spawn(iframeContext, [], () => {
    content.testWorker = new content.Worker("data:text/javascript,");
  });
  await waitFor(() => getTargets().length == 3);
  is(getTargets()[2].targetType, "worker", "Got the target of the worker");

  await commands.destroy();
});

add_task(async function test_target_of_document_in_bfcache() {
  const { commands, topTarget, topContext } = await openTestTab();
  const { targetCommand } = commands;
  const { innerWindowId } = topTarget;

  info("Navigate the debugged tab to another site");
  const onSwitched = targetCommand.once("switched-target");
  BrowserTestUtils.startLoadingURIString(
    gBrowser.selectedBrowser,
    "https://example.net/document-builder.sjs?html=Next%20page"
  );
  await onSwitched;
  const newTarget = targetCommand.targetFront;
  isnot(newTarget, topTarget, "Got the target of the next page");
  ok(topContext.isInBFCache, "The first document is in the bfcache");

  info("Send a target of the first document");
  const onException = waitForParentProcessException(
    "is no longer the current one"
  );
  await sendTarget(commands, topContext, {
    targetType: "frame",
    innerWindowId,
    browsingContextID: topContext.id,
    isTopLevelTarget: true,
  });
  await onException;
  is(targetCommand.targetFront, newTarget, "The top level target is the same");

  await commands.destroy();
});

add_task(async function test_worker_in_extension_toolbox() {
  const extension = ExtensionTestUtils.loadExtension({
    useAddonManager: "temporary",
  });
  await extension.startup();
  const commands = await CommandsFactory.forAddon(extension.id);
  const { targetCommand } = commands;
  targetCommand.listenForWorkers = true;
  await targetCommand.startListening();

  const tab = await addTab(TEST_URI);
  const context = tab.linkedBrowser.browsingContext;
  const onException = waitForParentProcessException(
    "isn't part of the debugged context"
  );
  const { domProcess, documentPrincipal, innerWindowId } =
    context.currentWindowGlobal;
  await sendTarget(commands, context, {
    targetType: "worker",
    relatedDocumentInnerWindowId: innerWindowId,
  });
  await onException;

  info("Look at a page that claims to be the fallback window of the extension");
  const { getAddonIdForWindowGlobal, WEBEXTENSION_FALLBACK_DOC_URL } =
    ChromeUtils.importESModule(
      "resource://devtools/server/actors/watcher/browsing-context-helpers.sys.mjs"
    );
  const addonId = getAddonIdForWindowGlobal({
    browsingContext: context,
    domProcess,
    documentPrincipal,
    documentURI: Services.io.newURI(
      `${WEBEXTENSION_FALLBACK_DOC_URL}#${extension.id}`
    ),
  });
  is(addonId, null, "The page doesn't belong to the extension");

  await commands.destroy();
  await extension.unload();
});

async function openTestTab({ listenForWorkers = false, ...options } = {}) {
  const tab = await addTab(TEST_URI);
  const commands = await CommandsFactory.forTab(tab, options);
  const { targetCommand } = commands;
  targetCommand.listenForWorkers = listenForWorkers;
  await targetCommand.startListening();

  const topTarget = targetCommand.targetFront;
  const [iframeTarget] = targetCommand
    .getAllTargets([targetCommand.TYPES.FRAME])
    .filter(target => target != topTarget);
  const topContext = tab.linkedBrowser.browsingContext;
  const [iframeContext] = topContext.children;
  return { commands, topTarget, iframeTarget, topContext, iframeContext };
}

// Prefix for all actors of the process in which the target runs.
function getForwardingPrefix({ actorID }) {
  return actorID.slice(0, actorID.lastIndexOf("/"));
}

function sendProcessActorMessage(browsingContext, name, data) {
  return SpecialPowers.spawn(
    browsingContext,
    [`DevToolsProcessChild:${name}`, data],
    (messageName, messageData) => {
      ChromeUtils.domProcessChild
        .getActor("DevToolsProcess")
        .sendAsyncMessage(messageName, messageData);
    }
  );
}

// Send a new target from the process of the given document.
function sendTarget(commands, browsingContext, attributes) {
  const { childID } = browsingContext.currentWindowGlobal.domProcess;
  const forwardingPrefix = getForwardingPrefix(
    commands.targetCommand.targetFront
  ).replace(/process\d+/, `process${childID}`);
  return sendProcessActorMessage(browsingContext, "targetAvailable", {
    watcherActorID: commands.watcherFront.actorID,
    forwardingPrefix,
    targetActorForm: {
      actor: forwardingPrefix + "/fakeActorID",
      traits: {},
      ...attributes,
    },
  });
}

async function waitForParentProcessException(errorText) {
  const { promise, resolve } = Promise.withResolvers();
  const consoleListener = {
    observe(msg) {
      if (
        msg.QueryInterface(Ci.nsIScriptError).errorMessage.includes(errorText)
      ) {
        Services.console.unregisterListener(consoleListener);
        resolve();
      }
    },
  };

  Services.console.registerListener(consoleListener);
  return promise;
}
