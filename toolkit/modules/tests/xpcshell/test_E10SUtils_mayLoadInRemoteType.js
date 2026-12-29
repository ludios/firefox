/* Any copyright is dedicated to the Public Domain.
 * https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { E10SUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/E10SUtils.sys.mjs"
);

add_task(function test_mayLoadInRemoteType() {
  const SITE = "webIsolated=https://example.com";
  const PAGE = "https://www.example.com:444/a?b";

  for (let [url, remoteType, expected] of [
    ["file:///home/a.pdf", E10SUtils.NOT_REMOTE, true],

    [PAGE, SITE, true],
    [PAGE, `${SITE}^userContextId=1&privateBrowsingId=1`, true],
    [PAGE, "webCOOP+COEP=https://example.com", true],
    [PAGE, "web", true],
    [PAGE, "web=^userContextId=1", true],
    [PAGE, "privilegedmozilla", true],
    ["view-source:" + PAGE, SITE, true],
    ["http://example.com/", SITE, false],
    ["https://example.org/", SITE, false],
    ["view-source:https://example.org/", SITE, false],
    ["https://localhost/", SITE, false],
    ["https://[::1]:8000/", "webIsolated=https://[::1]", true],
    ["https://127.0.0.1/", "webIsolated=https://127.0.0.1", true],
    [PAGE, "webIsolated=moz-nullprincipal:{1}", false],
    [PAGE, "file", false],
    [PAGE, "extension", false],

    ["file:///home/a.pdf", "file", true],
    ["file:///home/a.pdf", SITE, false],
    ["file:///home/a.pdf", "web", false],
    ["jar:file:///home/a.zip!/a.pdf", SITE, false],

    ["moz-extension://uuid/a.pdf", "extension", true],
    ["moz-extension://uuid/a.pdf", SITE, false],

    ["about:blank", SITE, true],
    ["about:reader?url=a", SITE, true],
    ["blob:https://example.com/1", SITE, true],
    ["data:,a", SITE, true],
    ["resource://pdf.js/web/viewer.html", SITE, true],
    ["fake-favicon-uri:https://example.com/", SITE, false],
    ["moz-page-thumb://thumbnails/?url=a", SITE, false],
  ]) {
    Assert.equal(
      E10SUtils.mayLoadInRemoteType(Services.io.newURI(url), remoteType),
      expected,
      `${url} in ${remoteType}`
    );
  }
});
