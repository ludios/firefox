/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { EscapablePageParent } from "moz-src:///toolkit/actors/NetErrorParent.sys.mjs";

export class AboutHttpsOnlyErrorParent extends EscapablePageParent {
  get browser() {
    return this.browsingContext.top.embedderElement;
  }

  receiveMessage(aMessage) {
    switch (aMessage.name) {
      case "goBack":
        this.leaveErrorPage(this.browser);
        break;
      case "tryPingSecureWWWLink":
        return this.tryPingSecureWWWLink();
    }
    return undefined;
  }

  async tryPingSecureWWWLink() {
    const uri = this.browsingContext.currentURI;
    if (!uri?.schemeIs("https") && !uri?.schemeIs("http")) {
      return false;
    }

    // get the host url without the path with www in front
    const wwwURL = "https://www." + uri.hostPort;
    try {
      const response = await fetch(wwwURL, {
        credentials: "omit",
        cache: "no-store",
      });
      return response.status === 200;
    } catch {
      dump("No secure www suggestion possible for " + wwwURL);
      return false;
    }
  }
}
