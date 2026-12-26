/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  _methodsCallableFromChild:
    "moz-src:///toolkit/components/contentprefs/ContentPrefUtils.sys.mjs",
});

const NAMES_USABLE_FROM_CHILD = ["browser.upload.lastDir", "spellcheck.lang"];

let loadContext = Cu.createLoadContext();
let privateLoadContext = Cu.createPrivateLoadContext();

export class ContentPrefsParent extends JSProcessActorParent {
  receiveMessage(msg) {
    if (msg.name != "ContentPrefs:FunctionCall") {
      return;
    }

    let { call, name, value, innerWindowId, requestId } = msg.data;
    let callback = {
      handleResult: pref => {
        this.sendAsyncMessage("ContentPrefs:HandleResult", {
          requestId,
          contentPref: {
            domain: pref.domain,
            name: pref.name,
            value: pref.value,
          },
        });
      },
      handleError: error => {
        this.sendAsyncMessage("ContentPrefs:HandleError", { requestId, error });
      },
      handleCompletion: reason => {
        this.sendAsyncMessage("ContentPrefs:HandleCompletion", {
          requestId,
          reason,
        });
      },
    };

    let signature = lazy._methodsCallableFromChild.get(call);
    if (!signature || !NAMES_USABLE_FROM_CHILD.includes(name)) {
      callback.handleCompletion(Ci.nsIContentPrefCallback2.COMPLETE_ERROR);
      throw new Error(`Can't call ${call} for ${name} from child!`);
    }

    // The child only says which of its windows asks. The domain and the private
    // browsing state are those that the parent process knows.
    let window = WindowGlobalParent.getByInnerWindowId(innerWindowId);
    let domain = window?.domProcess == this.manager && this.#getDomain(window);
    if (!domain) {
      callback.handleCompletion(Ci.nsIContentPrefCallback2.COMPLETE_ERROR);
      return;
    }

    let args = {
      domain,
      name,
      value,
      context: window.browsingContext.usePrivateBrowsing
        ? privateLoadContext
        : loadContext,
      callback,
    };
    lazy.cps2[call](...signature.map(arg => args[arg]));
  }

  #getDomain({ documentPrincipal: principal }) {
    if (principal.isNullPrincipal) {
      principal = principal.precursorPrincipal;
    }
    // The service only looks at the host, and any process may use principals of
    // some schemes with any host.
    let isAllowed =
      principal?.isContentPrincipal &&
      (["about", "file", "http", "https"].includes(principal.scheme) ||
        principal.originNoSuffix == "resource://pdf.js" ||
        !!principal.addonPolicy);
    return isAllowed ? principal.spec : null;
  }
}

XPCOMUtils.defineLazyServiceGetter(
  lazy,
  "cps2",
  "@mozilla.org/content-pref/service;1",
  Ci.nsIContentPrefService2
);
