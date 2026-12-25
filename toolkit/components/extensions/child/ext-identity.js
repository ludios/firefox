/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

XPCOMUtils.defineLazyGlobalGetters(this, ["URL"]);

this.identity = class extends ExtensionAPI {
  getAPI(context) {
    let { extension } = context;
    return {
      identity: {
        getRedirectURL: function (path = "") {
          let { base } = ExtensionCommon.getIdentityRedirectURLs(extension.id);
          let url = new URL(base);
          url.pathname = path;
          return url.href;
        },
        launchWebAuthFlow: function (details) {
          return context.childManager.callParentAsyncFunction(
            "identity.launchWebAuthFlowInParent",
            [details]
          );
        },
      },
    };
  }
};
