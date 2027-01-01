/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  EventDispatcher: "resource://gre/modules/Messaging.sys.mjs",
});

export class GeckoViewPushParent extends JSProcessActorParent {
  // Returns the scope with origin attributes which identifies a subscription in
  // the embedder, or throws if this process can't load the scope's origin.
  #scopeWithAttrs({ principal, scope }) {
    if (!this.manager.validatePrincipal(principal)) {
      throw new Error("Invalid principal");
    }
    ChromeUtils.validateServiceWorkerScope(
      principal,
      Services.io.newURI(scope)
    );
    return (
      scope + ChromeUtils.originAttributesToSuffix(principal.originAttributes)
    );
  }

  receiveMessage(aMessage) {
    const { data, name } = aMessage;

    switch (name) {
      case "GeckoView:PushSubscribe": {
        return lazy.EventDispatcher.instance.sendRequestForResult(
          "GeckoView:PushSubscribe",
          {
            scope: this.#scopeWithAttrs(data),
            appServerKey: data.appServerKey,
          }
        );
      }

      case "GeckoView:PushUnsubscribe": {
        return lazy.EventDispatcher.instance.sendRequestForResult(
          "GeckoView:PushUnsubscribe",
          { scope: this.#scopeWithAttrs(data) }
        );
      }

      case "GeckoView:PushGetSubscription": {
        return lazy.EventDispatcher.instance.sendRequestForResult(
          "GeckoView:PushGetSubscription",
          { scope: this.#scopeWithAttrs(data) }
        );
      }

      default: {
        super.receiveMessage(aMessage);
      }
    }

    return undefined;
  }
}
