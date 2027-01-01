/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { TrafficLog } from "moz-src:///browser/components/trafficlog/TrafficLog.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  CustomizableUI:
    "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const BUTTON_ID = "trafficlog-button";
const RELOAD_NOTIFICATION = "trafficlog-reload";

function insertStrings(win) {
  win.MozXULElement.insertFTLIfNeeded("browser/trafficLog.ftl");
}

function reloadTabs(site) {
  for (let win of lazy.BrowserWindowTracker.orderedWindows) {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      continue;
    }
    for (let { linkedBrowser, linkedPanel } of win.gBrowser.tabs) {
      if (linkedPanel && TrafficLog.siteOf(linkedBrowser.currentURI) == site) {
        linkedBrowser.reloadWithFlags(
          Ci.nsIWebNavigation.LOAD_FLAGS_BYPASS_CACHE
        );
      }
    }
  }
}

/**
 * The toolbar button that starts and stops recording the site of the current
 * tab, and shows whether it is being recorded.
 */
export const TrafficLogButton = {
  init() {
    lazy.CustomizableUI.createWidget({
      id: BUTTON_ID,
      l10nId: BUTTON_ID,
      defaultArea: lazy.CustomizableUI.AREA_NAVBAR,
      onBeforeCreated: doc => insertStrings(doc.defaultView),
      onCreated: button => this._updateButton(button),
      onCommand: event => this._toggle(event.currentTarget.documentGlobal),
    });
    Services.prefs.addObserver("browser.trafficlog.sites", this);
    Services.obs.addObserver(this, "trafficlog-failed");
  },

  observe(_subject, topic, data) {
    if (topic == "trafficlog-failed") {
      this._showFailure(data);
      return;
    }
    let { sites } = TrafficLog;
    for (let win of lazy.BrowserWindowTracker.orderedWindows) {
      this.update(win);
      let box = win.gNotificationBox;
      for (let notification of box.allNotifications) {
        let [type, site] = notification.getAttribute("value").split(" ");
        if (type == RELOAD_NOTIFICATION && !sites.has(site)) {
          box.removeNotification(notification);
        }
      }
    }
  },

  /** @param {ChromeWindow} win */
  update(win) {
    let button = lazy.CustomizableUI.getWidget(BUTTON_ID).forWindow(win).node;
    if (button) {
      this._updateButton(button);
    }
  },

  _updateButton(button) {
    let doc = button.ownerDocument;
    let site = this._getSite(doc.defaultView);
    let isRecorded = !!site && TrafficLog.sites.has(site);
    button.disabled = !site;
    button.toggleAttribute("recording", isRecorded);
    if (site) {
      let state = isRecorded ? "on" : "off";
      doc.l10n.setAttributes(button, `${BUTTON_ID}-${state}`, { site });
    } else {
      doc.l10n.setAttributes(button, BUTTON_ID);
    }
  },

  // The site of the current tab, if it can be recorded.
  _getSite(win) {
    // While a window opens, it has no gBrowser yet.
    return win.gBrowser && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)
      ? TrafficLog.siteOf(win.gBrowser.currentURI)
      : null;
  },

  _toggle(win) {
    let site = this._getSite(win);
    let isRecorded = TrafficLog.sites.has(site);
    TrafficLog.setRecorded(site, !isRecorded);
    if (isRecorded) {
      return;
    }
    insertStrings(win);
    let box = win.gNotificationBox;
    box.appendNotification(
      `${RELOAD_NOTIFICATION} ${site}`,
      {
        label: {
          "l10n-id": "trafficlog-reload-message",
          "l10n-args": { site },
        },
        priority: box.PRIORITY_INFO_MEDIUM,
      },
      [
        {
          "l10n-id": "trafficlog-reload-button",
          callback: () => reloadTabs(site),
        },
      ]
    );
  },

  _showFailure(site) {
    let win = lazy.BrowserWindowTracker.getTopWindow({
      allowFromInactiveWorkspace: true,
    });
    if (!win) {
      return;
    }
    insertStrings(win);
    win.gNotificationBox.appendNotification("trafficlog-failed", {
      label: { "l10n-id": "trafficlog-failed-message", "l10n-args": { site } },
      priority: win.gNotificationBox.PRIORITY_CRITICAL_MEDIUM,
    });
  },
};
