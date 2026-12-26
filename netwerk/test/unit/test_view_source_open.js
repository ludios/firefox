/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(function test_synchronous_open() {
  const stream = NetUtil.newChannel({
    uri: "view-source:data:text/html,hello",
    loadUsingSystemPrincipal: true,
  }).open();
  Assert.equal(
    NetUtil.readInputStreamToString(stream, stream.available()),
    "hello"
  );
});
