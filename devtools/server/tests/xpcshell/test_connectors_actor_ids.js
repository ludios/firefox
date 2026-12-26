/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Check that other processes and workers can only expose, and speak for, their own actors.

const {
  connectToContentProcess,
} = require("resource://devtools/server/connectors/content-process-connector.js");
const {
  connectToFrame,
} = require("resource://devtools/server/connectors/frame-connector.js");
const {
  connectToWorker,
} = require("resource://devtools/server/connectors/worker-connector.js");

function createStubConnection() {
  DevToolsServer.init();
  DevToolsServer.registerAllActors();
  const conn = DevToolsServer.connectPipe()._serverConnection;
  const sentPackets = [];
  conn.send = packet => sentPackets.push(packet);
  return { conn, sentPackets };
}

function createStubMessageManager() {
  const listeners = new Map();
  return {
    addMessageListener: (name, listener) => listeners.set(name, listener),
    removeMessageListener: name => listeners.delete(name),
    loadFrameScript() {},
    sendAsyncMessage(name, { prefix }) {
      this.prefix = prefix;
    },
    receive(name, data) {
      const listener = listeners.get(name);
      const message = { data, json: data };
      try {
        (listener.receiveMessage || listener).call(listener, message);
      } catch (e) {
        info(`The message was refused: ${e}`);
      }
    },
  };
}

function checkForwardedPackets(sentPackets, prefix, receivePacket) {
  receivePacket({ from: "root", type: "forwardingCancelled", prefix: "" });
  receivePacket({ from: `${prefix}2/threadActor1`, type: "resumed" });
  receivePacket({ type: "resumed" });
  Assert.deepEqual(sentPackets, [], "Packets of unrelated actors are ignored");

  const packet = { from: `${prefix}/threadActor1`, type: "resumed" };
  receivePacket(packet);
  Assert.deepEqual(sentPackets, [packet], "Other packets reach the client");
}

async function checkMessageManagerConnector(messageName, connect) {
  const { conn, sentPackets } = createStubConnection();
  const mm = createStubMessageManager();
  const onForm = connect(conn, mm);
  const { prefix } = mm;

  mm.receive(messageName, {
    prefix,
    actor: { actor: `${prefix}/target1`, consoleActor: "root" },
  });
  mm.receive(messageName, {
    prefix: "other",
    actor: { actor: "other/target1" },
  });
  const actor = { actor: `${prefix}/target1`, url: "https://example.com/" };
  mm.receive(messageName, { prefix, actor });
  Assert.deepEqual(await onForm, actor, "Only the last form is accepted");

  const receivePacket = packet => mm.receive(`debug:${prefix}:packet`, packet);
  receivePacket({ from: `${prefix}/threadActor1`, value: new Map() });
  checkForwardedPackets(sentPackets, prefix, receivePacket);
  conn.close();
}

add_task(async function test_frame() {
  await checkMessageManagerConnector("debug:actor", (conn, mm) =>
    connectToFrame(conn, { messageManager: mm })
  );
});

add_task(async function test_content_process() {
  await checkMessageManagerConnector(
    "debug:content-process-actor",
    (conn, mm) => connectToContentProcess(conn, mm)
  );
});

add_task(async function test_worker() {
  const { conn, sentPackets } = createStubConnection();
  const listeners = new Set();
  const dbg = {
    isClosed: false,
    isInitialized: true,
    type: Ci.nsIWorkerDebugger.TYPE_SERVICE,
    url: "https://example.com/worker.js",
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    postMessage() {},
  };
  const receive = message => {
    for (const listener of listeners) {
      try {
        listener.onMessage(JSON.stringify(message));
      } catch (e) {
        info(`The message was refused: ${e}`);
      }
    }
  };

  const sendForm = (prefix, workerTargetForm) =>
    receive({ type: "connected", forwardingPrefix: prefix, workerTargetForm });

  const refusedPrefix = conn.allocID("workerDescriptor");
  const onRefused = connectToWorker(conn, dbg, refusedPrefix, {});
  sendForm(refusedPrefix, { consoleActor: "root" });
  await Assert.rejects(
    onRefused,
    /Unexpected actor ID on target/,
    "A form with the actor of another thread is refused"
  );
  equal(listeners.size, 0, "The connector no longer listens to the worker");

  const prefix = conn.allocID("workerDescriptor");
  const onConnected = connectToWorker(conn, dbg, prefix, {});
  sendForm(prefix, {
    consoleActor: `${prefix}/consoleActor1`,
    targetType: "frame",
    url: "https://example.org/",
    relatedDocumentInnerWindowId: 1,
  });
  const { workerTargetForm } = await onConnected;
  Assert.deepEqual(
    JSON.parse(JSON.stringify(workerTargetForm)),
    {
      consoleActor: `${prefix}/consoleActor1`,
      targetType: "service_worker",
      type: dbg.type,
      url: dbg.url,
    },
    "The worker only defines its actors"
  );

  checkForwardedPackets(sentPackets, prefix, message =>
    receive({ type: "message", id: prefix, message })
  );
  conn.close();
});
