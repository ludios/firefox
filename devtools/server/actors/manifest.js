/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

"use strict";

const { Actor } = require("resource://devtools/shared/protocol.js");
const {
  manifestSpec,
} = require("resource://devtools/shared/specs/manifest.js");

const {
  LongStringActor,
} = require("resource://devtools/server/actors/string.js");

loader.lazyRequireGetter(
  this,
  "imageToImageData",
  "resource://devtools/server/actors/inspector/utils.js",
  true
);

const lazy = {};

ChromeUtils.defineESModuleGetters(
  lazy,
  {
    ManifestObtainer: "moz-src:///dom/manifest/ManifestObtainer.sys.mjs",
  },
  { global: "contextual" }
);

/**
 * An actor for a Web Manifest
 */
class ManifestActor extends Actor {
  constructor(conn, targetActor) {
    super(conn, manifestSpec);
    this.targetActor = targetActor;
  }

  async fetchCanonicalManifest() {
    try {
      const manifest = await lazy.ManifestObtainer.contentObtainManifest(
        this.targetActor.window,
        { checkConformance: true }
      );
      return { manifest };
    } catch (error) {
      return { manifest: null, errorMessage: error.message };
    }
  }

  /**
   * Loads an icon as an image of the page, so with the page's cookies and under
   * its policies.
   *
   * @param {string} url
   * @returns {Promise<LongStringActor>} data: URL of the icon
   */
  async getIconData(url) {
    const image = new this.targetActor.window.Image();
    image.src = url;
    await image.decode();
    const { data } = await imageToImageData(image);
    return new LongStringActor(this.conn, data);
  }
}

exports.ManifestActor = ManifestActor;
