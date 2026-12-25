/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

/**
 * Check that all incoming values from the content processes are JSON-like.
 *
 * @param {any} obj
 * @param {object} global
 *        Self defined argument to be used recursively.
 *        Helps compute the packet's global only once.
 *        We have to care about the packet's global in the context of the browser toolbox
 *        where "Object" in the current scope, may not be the same as packet's one.
 */
function assertJSON(obj, global = Cu.getGlobalForObject(obj)) {
  const type = typeof obj;
  // All these types are fine, no matter what the actual value
  if (
    type === "string" ||
    type === "boolean" ||
    type === "number" ||
    type === "undefined"
  ) {
    return;
  }

  // Reject all other types: bigint, function, symbol
  if (type !== "object") {
    throw new Error("Invalid object type: " + type);
  }

  if (obj === null) {
    return;
  }

  const proto = Object.getPrototypeOf(obj);
  if (proto !== global.Object.prototype && proto !== global.Array.prototype) {
    throw new Error("Invalid object with non object proto: " + proto);
  }

  for (const name in obj) {
    assertJSON(obj[name], global);
  }
}
exports.assertJSON = assertJSON;

/**
 * Check that the form of a target actor only refers to actors of the process, or the
 * worker, which sent it.
 *
 * @param {object} form
 * @param {string} prefix
 *        What all the actor IDs of this process, or worker, start with.
 */
function assertFormActorIDs(form, prefix) {
  for (const name in form) {
    if (name === "actor" || name.endsWith("Actor")) {
      const actorID = form[name];
      if (actorID != null && !actorID.startsWith(prefix)) {
        throw new Error(
          `Unexpected actor ID on target. ${name}=${actorID} prefix:${prefix}`
        );
      }
    }
  }
}
exports.assertFormActorIDs = assertFormActorIDs;
