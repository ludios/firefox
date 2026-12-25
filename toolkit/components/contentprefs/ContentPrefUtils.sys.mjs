/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function ContentPref(domain, name, value) {
  this.domain = domain;
  this.name = name;
  this.value = value;
}

ContentPref.prototype = {
  QueryInterface: ChromeUtils.generateQI(["nsIContentPref"]),
};

export function cbHandleResult(callback, pref) {
  safeCallback(callback, "handleResult", [pref]);
}

export function cbHandleCompletion(callback, reason) {
  safeCallback(callback, "handleCompletion", [reason]);
}

export function cbHandleError(callback, nsresult) {
  safeCallback(callback, "handleError", [nsresult]);
}

export function safeCallback(callbackObj, methodName, args) {
  if (!callbackObj || typeof callbackObj[methodName] != "function") {
    return;
  }
  try {
    callbackObj[methodName].apply(callbackObj, args);
  } catch (err) {
    console.error(err);
  }
}

export const _methodsCallableFromChild = new Map([
  ["getByDomainAndName", ["domain", "name", "context", "callback"]],
  ["set", ["domain", "name", "value", "context", "callback"]],
  ["removeByDomainAndName", ["domain", "name", "context", "callback"]],
]);
