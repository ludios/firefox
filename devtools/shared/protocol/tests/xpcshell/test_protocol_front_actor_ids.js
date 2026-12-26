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
const {
  getAdHocFrontOrPrimitiveGrip,
  ObjectFront,
} = require("resource://devtools/client/fronts/object.js");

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

add_task(async function test_existing_front_by_id() {
  const client = createClient();
  const parent = createParentFront(client, "conn0.process6//rule1");
  const otherParent = createParentFront(client, "conn0.process7//rule1");
  const child = types
    .getType("workerDescriptor")
    .read({ actor: "conn0.process6//workerDescriptor1" }, parent);

  const type = types.getType("workerDescriptor#actorid");
  equal(type.read(child.actorID, parent), child, "The front is found");
  Assert.throws(
    () => type.read(child.actorID, otherParent),
    /because of prefix mismatch/,
    "The front of another process isn't available"
  );
});

add_task(async function test_existing_front_of_another_type() {
  const client = createClient();
  const parent = createParentFront(client, "conn0.process6//console1");
  const descriptor = types
    .getType("workerDescriptor")
    .read({ actor: "conn0.process6//workerDescriptor1", url: "a" }, parent);

  Assert.throws(
    () =>
      types
        .getType("longstring")
        .read(
          { actor: descriptor.actorID, initial: "b", length: 3, url: "b" },
          parent
        ),
    /Unexpected 'workerDescriptor' front/,
    "The form of another type is refused"
  );
  equal(descriptor.url, "a", "The front didn't change");
});

add_task(async function test_existing_front_in_form() {
  const client = createClient();
  const parent = createParentFront(client, "conn0.process6//layout1");
  const node = createParentFront(client, "conn0.process6//domnode1");
  createParentFront(client, "conn0.process7//domnode1");

  const flexbox = types
    .getType("flexbox")
    .read({ actor: "conn0.process6//flexbox1" }, parent);
  equal(flexbox.containerNodeFront, null);
  flexbox.form({ containerNodeActorID: node.actorID });
  equal(flexbox.containerNodeFront, node, "The front is found");
  flexbox.form({ containerNodeActorID: "conn0.process7//domnode1" });
  Assert.throws(
    () => flexbox.containerNodeFront,
    /because of prefix mismatch/,
    "The front of another process isn't available"
  );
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

add_task(async function test_object_grips_with_existing_front() {
  const client = createClient();
  const root = createParentFront(client, "root");
  const parent = createParentFront(client, "conn0.process6//console1");
  const otherParent = createParentFront(client, "conn0.process7//console1");

  const read = (grip, parentFront) =>
    getAdHocFrontOrPrimitiveGrip({ type: "object", ...grip }, parentFront);

  const object = read({ actor: "conn0.process6//obj1", class: "A" }, parent);
  equal(object.getGrip().class, "A", "The grip is set");
  equal(read({ actor: object.actorID, class: "B" }, parent), object);
  equal(object.getGrip().class, "B", "The grip is updated by its own process");

  const string = read(
    { type: "longString", actor: "conn0.process6//longstr1", initial: "a" },
    parent
  );
  equal(
    read({ type: "longString", actor: string.actorID, initial: "b" }, parent),
    string
  );
  equal(string.initial, "b", "The string is updated by its own process");

  Assert.throws(
    () => read({ actor: object.actorID, class: "C" }, otherParent),
    /because of prefix mismatch/,
    "A grip from another process can't update the object"
  );
  Assert.throws(
    () => read({ actor: "root", from: "conn0.process6//obj1" }, parent),
    /because of prefix mismatch/,
    "A grip can't update the root front"
  );
  Assert.throws(
    () => read({ actor: object.actorID, typeName: "obj" }, otherParent),
    /because of prefix mismatch/,
    "A grip can't pretend to be a front"
  );
  equal(object.getGrip().class, "B", "The grip didn't change");
  equal(root.actorID, "root", "The root front didn't change");

  const descriptor = types
    .getType("workerDescriptor")
    .read({ actor: "conn0.process6//workerDescriptor1", url: "a" }, parent);
  Assert.throws(
    () => read({ actor: descriptor.actorID, url: "b" }, parent),
    /Unexpected 'workerDescriptor' front/,
    "A grip can't update a front which isn't an object nor a string"
  );
  equal(descriptor.url, "a", "The other front didn't change");
});
