/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  Preferences: "resource://gre/modules/Preferences.sys.mjs",
});

ChromeUtils.defineLazyGetter(
  lazy,
  "defaultPrefs",
  () => new lazy.Preferences({ defaultBranch: true })
);

/**
 * Changes prefs for as long as IPPProxyManager filters channels.
 *
 * This changes their default values, so a value of the user or an extension
 * wins, both can be set and reset in the meantime, and nothing is saved.
 */
export class IPPSessionPrefManagerClass {
  #prefs;
  /**
   * The default values to restore, or null while stopped.
   *
   * @type {Map<string, string|number|boolean> | null}
   */
  #oldDefaults = null;

  /**
   * Get the list of prefs that should be set while channels are filtered. They
   * need to have a default value.
   */
  static getPrefs() {
    return [["media.peerconnection.ice.proxy_only_if_behind_proxy", true]];
  }

  start() {
    if (this.#oldDefaults) {
      return;
    }
    this.#oldDefaults = new Map();
    for (const [name, value] of this.#prefs) {
      this.#oldDefaults.set(name, lazy.defaultPrefs.get(name));
      lazy.defaultPrefs.set(name, value);
    }
  }

  stop() {
    for (const [name, value] of this.#oldDefaults ?? []) {
      lazy.defaultPrefs.set(name, value);
    }
    this.#oldDefaults = null;
  }

  constructor(prefs = IPPSessionPrefManagerClass.getPrefs()) {
    this.#prefs = prefs;
  }
}

export const IPPSessionPrefManager = new IPPSessionPrefManagerClass();
