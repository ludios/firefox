/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Sends an icon only to those who have the cookie of load-ok-icon-with-cookie.html.
function handleRequest(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  const cookies = request.hasHeader("Cookie")
    ? request.getHeader("Cookie")
    : "";
  if (!cookies.includes("manifest-icon=1")) {
    response.setStatusLine(request.httpVersion, 403, "Forbidden");
    return;
  }
  response.setHeader("Content-Type", "image/svg+xml", false);
  response.write(
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>`
  );
}
