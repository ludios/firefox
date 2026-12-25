/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/*
 * Tests that the Content-Length header in incoming requests is interpreted as
 * a decimal number, even if it has the form (including leading zero) of an
 * octal number.
 */

var srv;

function run_test() {
  srv = createServer();
  srv.registerPathHandler("/content-length", contentLength);
  srv.start(-1);

  runRawTests(tests, testComplete(srv));
}

const REQUEST_DATA = "12345678901234567";

function contentLength(request) {
  Assert.equal(request.method, "POST");
  Assert.equal(request.getHeader("Content-Length"), "017");

  var body = new ScriptableInputStream(request.bodyInputStream);

  var avail;
  var data = "";
  while ((avail = body.available()) > 0) {
    data += body.read(avail);
  }

  Assert.equal(data, REQUEST_DATA);
}

/***************
 * BEGIN TESTS *
 ***************/

// The network code would send the length as "17".
ChromeUtils.defineLazyGetter(this, "tests", function () {
  const port = srv.identity.primaryPort;
  return [
    new RawTest(
      "localhost",
      port,
      "POST /content-length HTTP/1.1\r\n" +
        `Host: localhost:${port}\r\n` +
        "Content-Length: 017\r\n" + // 17 bytes, not 15
        "\r\n" +
        REQUEST_DATA,
      data => Assert.ok(data.startsWith("HTTP/1.1 200 "))
    ),
  ];
});
