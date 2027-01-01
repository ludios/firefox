"use strict";

// Sends a 103 response, and the final one once "?finish" is requested. "?csp="
// gives the 103 response a Content-Security-Policy and makes it name an image,
// because a fetch preload that violates a policy isn't reported.
function handleRequest(request, response) {
  if (request.queryString == "finish") {
    getObjectState("lna-early-hint", page => {
      page.write(
        "HTTP/1.1 200 OK\r\n" +
          "Content-Type: text/html\r\n" +
          "Cache-Control: no-store\r\n" +
          "Connection: close\r\n\r\n" +
          "<!DOCTYPE html><title>LNA early hint test</title>"
      );
      page.finish();
    });
    setObjectState("lna-early-hint", null);
    return;
  }

  const csp = new URLSearchParams(request.queryString).get("csp");
  response.seizePower();
  response.write(
    "HTTP/1.1 103 Early Hints\r\n" +
      (csp ? `Content-Security-Policy: ${csp}\r\n` : "") +
      "Link: <http://localhost:21555/early-hint>; rel=preload; " +
      `as=${csp ? "image" : "fetch"}; crossorigin\r\n\r\n`
  );
  setObjectState("lna-early-hint", response);
}
