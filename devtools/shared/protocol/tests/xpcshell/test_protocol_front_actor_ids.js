/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * Test that fronts can only be managed by a front whose actor runs in the same
 * process or thread, according to the prefix of their actor IDs.
 */

const { types } = require("resource://devtools/shared/protocol.js");
const {
  LongStringFront,
} = require("resource://devtools/client/fronts/string.js");
const { ObjectFront } = require("resource://devtools/client/fronts/object.js");

function createClient() {
  return new DevToolsClient({ ready() {}, send() {}, close() {} });
}

function createParentFront(client, actorID) {
  const front = new LongStringFront(client);
  front.actorID = actorID;
  front.manage(front);
  return front;
}

add_task(async function test_front_with_unrelated_actor_id() {
  const client = createClient();

  for (const [parentID, childID] of [
    ["conn0.watcher2.process6//console1", "conn0.watcher2.process7//obj1"],
    ["conn0.watcher2.process6//console1", "conn0.watcher2.process66//obj1"],
    ["conn0.watcher2.process6//console1", "conn0.obj1"],
    ["conn0.watcher2.process6//console1", "root"],
    ["conn0.child7/console1", "conn0.child70/obj1"],
    ["conn0.child7/console1", "conn0.child7"],
  ]) {
    info(`Check that ${childID} can't be a child of ${parentID}`);
    const parent = createParentFront(client, parentID);
    const grip = { type: "object", actor: childID };
    const expected = /because of prefix mismatch/;

    Assert.throws(
      () => types.getType("longstring").read(grip, parent),
      expected,
      "Reading an actor form throws"
    );
    Assert.throws(
      () => new ObjectFront(client, null, parent, grip),
      expected,
      "Creating an object front throws"
    );
    ok(!client.getFrontByID(childID), "The front isn't registered");
    parent.destroy();
  }
});

add_task(async function test_front_with_related_actor_id() {
  const client = createClient();

  for (const [parentID, childID] of [
    ["conn0.watcher2.process6//console1", "conn0.watcher2.process6//obj1"],
    ["conn0.watcher2.process6//console1", "conn0.watcher2.process6//w1/obj1"],
    ["conn0.watcher2", "conn0.watcher2.process6//windowGlobalTarget1"],
    ["root", "conn0.tabDescriptor1"],
  ]) {
    info(`Check that ${childID} can be a child of ${parentID}`);
    const parent = createParentFront(client, parentID);
    const form = { actor: childID, initial: "foo", length: 3 };
    const child = types.getType("longstring").read(form, parent);
    equal(client.getFrontByID(childID), child, "The front is registered");
    equal(child.initial, "foo", "The form is set");

    form.initial = "bar";
    equal(types.getType("longstring").read(form, parent), child);
    equal(child.initial, "bar", "The form is updated");
    child.destroy();
    parent.destroy();
  }
});

add_task(async function test_worker_descriptor_children() {
  const client = createClient();
  const root = createParentFront(client, "root");
  const worker = types
    .getType("workerDescriptor")
    .read({ actor: "conn0.workerDescriptor1" }, root);

  const object = new ObjectFront(client, worker, worker, {
    actor: "conn0.workerDescriptor1/obj1",
  });
  equal(client.getFrontByID(object.actorID), object, "The front is registered");

  for (const actor of ["conn0.workerDescriptor10/obj1", "conn0.obj1", "root"]) {
    Assert.throws(
      () => new ObjectFront(client, worker, worker, { actor }),
      /because of prefix mismatch/,
      `${actor} can't be a child of the worker`
    );
  }
});
