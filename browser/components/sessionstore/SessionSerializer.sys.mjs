/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  sessionStoreLogger:
    "moz-src:///browser/components/sessionstore/SessionLogger.sys.mjs",
});

// How long (ms) to convert tabs before the main thread can do something else.
const MAX_SLICE_DURATION = 5;

// Shorter icon URLs are written wherever they are used.
const MIN_SHARED_ICON_LENGTH = 200;

/**
 * @typedef {object} Icon
 * @property {string} key What tabs with this icon have as their `image`.
 * @property {string} json The JSON of the icon's URL.
 */

/**
 * @param {any} value
 * @returns {boolean}
 */
function isObject(value) {
  return typeof value == "object" && value !== null;
}

/**
 * Copies the parts of a tab's data that SessionStore modifies in place. It only
 * replaces `entries`, `storage` and the other objects in there.
 *
 * @param {object} tab An open or closed tab.
 * @returns {object}
 */
function copyTab(tab) {
  let copy = { ...tab };
  if (isObject(tab.state)) {
    copy.state = { ...tab.state };
  }
  return copy;
}

/**
 * Makes a string take one byte per character if it only has a few characters
 * outside of Latin-1, e.g. in the title of a page.
 *
 * @param {string} json
 * @returns {string} Equivalent JSON.
 */
function compactJSON(json) {
  if (!/[\u0100-\uffff]/.test(json)) {
    return json;
  }
  let escaped = json.replace(
    /[\u0100-\uffff]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
  // What replace() returns still takes two bytes per character. JSON.parse()
  // makes a new string.
  return escaped.length < json.length * 2
    ? JSON.parse(JSON.stringify(escaped))
    : json;
}

/**
 * Collects the JSON of a state in the order in which it is written.
 */
class Output {
  /**
   * Text, or functions that return it.
   *
   * @type {Array<string|(() => string)>}
   */
  pieces = [];

  #text = "";

  /**
   * @param {string} text
   */
  write(text) {
    this.#text += text;
  }

  /**
   * @param {() => string} getText
   */
  writeLater(getText) {
    this.pieces.push(this.#text, getText);
    this.#text = "";
  }

  /**
   * @param {any} object
   * @param {Record<string, (value: object) => void>} writers
   *   Functions that write the properties with these names, if those are
   *   objects or arrays. Everything else is written like JSON.stringify does.
   */
  writeObject(object, writers) {
    if (!isObject(object)) {
      this.write(JSON.stringify(object));
      return;
    }
    let properties = { ...object };
    let names = Object.keys(writers).filter(name => isObject(object[name]));
    for (let name of names) {
      delete properties[name];
    }
    let json = JSON.stringify(properties);
    this.write(json.slice(0, -1));
    let separator = json == "{}" ? "" : ",";
    for (let name of names) {
      this.write(`${separator}"${name}":`);
      writers[name](object[name]);
      separator = ",";
    }
    this.write("}");
  }

  /**
   * @param {object} array
   * @param {(item: object) => void} writeItem Only called with objects.
   */
  writeArray(array, writeItem) {
    if (!Array.isArray(array)) {
      this.write(JSON.stringify(array));
      return;
    }
    this.write("[");
    for (let [i, item] of array.entries()) {
      if (i) {
        this.write(",");
      }
      if (isObject(item)) {
        writeItem(item);
      } else {
        this.write(JSON.stringify(item) ?? "null");
      }
    }
    this.write("]");
  }

  finish() {
    this.pieces.push(this.#text);
    return this.pieces;
  }
}

/**
 * Converts session states to JSON without keeping the main thread busy for
 * long, even if there are thousands of tabs.
 *
 * - The JSON of tabs that are frozen objects is kept for the next time. Those
 *   are the lazy tabs that SessionStore hasn't collected again, see
 *   `SessionStore.#collectTab`. All others are converted each time, because
 *   SessionStore can modify them, for example while their window is closing.
 * - Icons of open tabs are written once, in the `_cachedObjs` list of
 *   [key, URL] pairs, and the tabs have the key instead. `expandIcons` undoes
 *   that.
 */
export class SessionSerializer {
  /** @type {WeakMap<object, {json: string, icon: Icon|null}>} */
  #frozenTabs = new WeakMap();

  /**
   * The icons in the last state, by URL.
   *
   * @type {Map<string, Icon>}
   */
  #icons = new Map();

  // Different from the keys in earlier files, in case `expandIcons` failed and
  // a tab still has one of those.
  #nextIconKey = Date.now();

  /**
   * @param {object} state
   *   Which windows, groups and tabs there are, and their own properties, are
   *   read before this method returns. The objects in the tabs are read later,
   *   so they must be replaced instead of modified. Nothing in a frozen tab may
   *   ever change, because its JSON is kept.
   * @param {object} [options]
   * @param {boolean} [options.canYield]
   *   Whether to let the main thread do other things in between.
   * @returns {Promise<string[]>} The JSON of `state`, in pieces.
   */
  async serialize(state, { canYield = true } = {}) {
    let output = new Output();
    /** @type {Set<Icon>} */
    let usedIcons = new Set();
    this.#writeState(output, state, usedIcons);

    let json = [];
    let sliceStart = ChromeUtils.now();
    for (let piece of output.finish()) {
      if (typeof piece == "string") {
        json.push(piece);
        continue;
      }
      json.push(piece());
      if (canYield && ChromeUtils.now() - sliceStart > MAX_SLICE_DURATION) {
        await new Promise(resolve =>
          Services.tm.dispatchToMainThread(() => resolve())
        );
        sliceStart = ChromeUtils.now();
      }
    }

    if (usedIcons.size) {
      json.push(json.pop().slice(0, -1));
      let separator = ',"_cachedObjs":[';
      for (let icon of usedIcons) {
        json.push(`${separator}["${icon.key}",`, icon.json);
        separator = "],";
      }
      json.push("]]}");
    }
    for (let [url, icon] of this.#icons) {
      if (!usedIcons.has(icon)) {
        this.#icons.delete(url);
      }
    }
    return json;
  }

  /**
   * Puts the icons back into a state that was read from a session file. If that
   * fails, the state can still be restored, but without some of the icons.
   *
   * @param {object} state Modified in place.
   */
  static expandIcons(state) {
    if (!state?._cachedObjs) {
      return;
    }
    try {
      let icons = new Map(state._cachedObjs);
      delete state._cachedObjs;
      for (let win of [
        ...(state.windows ?? []),
        ...(state._closedWindows ?? []),
      ]) {
        for (let tab of [...(win?.tabs ?? []), ...(win?._closedTabs ?? [])]) {
          if (icons.has(tab?.image)) {
            tab.image = icons.get(tab.image);
          }
        }
      }
    } catch (ex) {
      lazy.sessionStoreLogger.error("Couldn't restore the icons", ex);
    }
  }

  /**
   * @param {Output} output
   * @param {object} state
   * @param {Set<Icon>|null} usedIcons
   *   The icons to write to `_cachedObjs`, or null for `lastSessionState`, where
   *   older versions of Firefox don't expect any keys.
   */
  #writeState(output, state, usedIcons) {
    let writeTab = tab => {
      let copy = copyTab(tab);
      output.writeLater(() => JSON.stringify(copy));
    };
    let writeTabWithSharedIcon = tab => {
      let data = Object.isFrozen(tab) ? tab : copyTab(tab);
      output.writeLater(() => this.#getTabJSON(data, usedIcons));
    };
    let writeGroup = group =>
      output.writeObject(group, {
        tabs: tabs => output.writeArray(tabs, writeTab),
      });
    let writeWindow = win =>
      output.writeObject(win, {
        tabs: tabs =>
          output.writeArray(
            tabs,
            usedIcons ? writeTabWithSharedIcon : writeTab
          ),
        _closedTabs: tabs => output.writeArray(tabs, writeTab),
        closedGroups: groups => output.writeArray(groups, writeGroup),
      });
    output.writeObject(state, {
      windows: windows => output.writeArray(windows, writeWindow),
      _closedWindows: windows => output.writeArray(windows, writeWindow),
      savedGroups: groups => output.writeArray(groups, writeGroup),
      cookies: cookies => output.writeLater(() => JSON.stringify(cookies)),
      lastSessionState: lastState => this.#writeState(output, lastState, null),
    });
  }

  /**
   * @param {object} tab
   * @param {Set<Icon>} usedIcons
   * @returns {string}
   */
  #getTabJSON(tab, usedIcons) {
    let converted = this.#frozenTabs.get(tab);
    if (!converted) {
      let icon = this.#getIcon(tab.image);
      let json = JSON.stringify(icon ? { ...tab, image: icon.key } : tab);
      converted = { json, icon };
      if (Object.isFrozen(tab)) {
        converted.json = compactJSON(json);
        this.#frozenTabs.set(tab, converted);
      }
    }
    if (converted.icon) {
      usedIcons.add(converted.icon);
    }
    return converted.json;
  }

  /**
   * @param {any} url
   * @returns {Icon|null} Null if the tab should have the URL itself.
   */
  #getIcon(url) {
    if (
      typeof url != "string" ||
      url.length < MIN_SHARED_ICON_LENGTH ||
      !url.startsWith("data:")
    ) {
      return null;
    }
    let icon = this.#icons.get(url);
    if (!icon) {
      icon = {
        key: `icon:${this.#nextIconKey++}`,
        json: JSON.stringify(url),
      };
      this.#icons.set(url, icon);
    }
    return icon;
  }
}
