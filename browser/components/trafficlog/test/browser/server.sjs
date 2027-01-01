/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { setTimeout } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs"
);

// "compressed", repeated 20 times
const GZIPPED = "H4sIAAAAAAAA/0vOzy0oSi0uTk1JHtIsANfwXMPIAAAA";

function handleRequest(request, response) {
  let params = new URLSearchParams(request.queryString);
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", "text/plain");

  switch (params.get("case")) {
    case "page":
      response.setHeader("Content-Type", "text/html");
      response.write("<!doctype html><title>page</title>");
      break;
    case "gzip":
      response.setHeader("Content-Encoding", "gzip");
      response.write(atob(GZIPPED));
      break;
    case "post":
      response.write("posted");
      break;
    case "cached":
      response.setHeader("Cache-Control", "max-age=3600");
      response.write("from the cache");
      break;
    case "redirect":
      response.setStatusLine(request.httpVersion, 302, "Found");
      response.setHeader("Location", "?case=target");
      response.write("moved");
      break;
    case "target":
      response.write("target");
      break;
    case "empty":
      response.setStatusLine(request.httpVersion, 204, "No Content");
      break;
    case "versions": {
      // The first response is version 1, the second is a 304, and the third is
      // version 2.
      let count = Number(getState(request.queryString) || 0) + 1;
      setState(request.queryString, String(count));
      let etag = `"${count < 3 ? 1 : 2}"`;
      response.setHeader("Cache-Control", "no-cache");
      response.setHeader("ETag", etag);
      if (
        request.hasHeader("If-None-Match") &&
        request.getHeader("If-None-Match") == etag
      ) {
        response.setStatusLine(request.httpVersion, 304, "Not Modified");
      } else {
        response.write(`version ${etag}`);
      }
      break;
    }
    case "slow": {
      // Sends the rest after a request for ?case=release.
      response.processAsync();
      response.write("beginning, ");
      let wait = () => {
        if (getState("released")) {
          setState("released", "");
          response.write("end");
          response.finish();
        } else {
          setTimeout(wait, 100);
        }
      };
      wait();
      break;
    }
    case "release":
      setState("released", "true");
      break;
  }
}
