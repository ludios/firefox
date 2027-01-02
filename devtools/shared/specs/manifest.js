/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
"use strict";

const {
  Arg,
  generateActorSpec,
  RetVal,
} = require("resource://devtools/shared/protocol.js");

const manifestSpec = generateActorSpec({
  typeName: "manifest",
  methods: {
    fetchCanonicalManifest: {
      request: {},
      response: RetVal("json"),
    },
    getIconData: {
      request: { url: Arg(0, "string") },
      response: { data: RetVal("longstring") },
    },
  },
});

exports.manifestSpec = manifestSpec;
