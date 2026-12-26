/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PNG = atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
);

// Serves a page whose preview has an image, or that image for "?image-ID".
function handleRequest(request, response) {
  if (request.queryString.startsWith("image-")) {
    response.setHeader("Content-Type", "image/png");
    response.setHeader("Cache-Control", "max-age=3600");
    response.write(PNG);
    return;
  }

  const image = `https://${request.host}${request.path}?image-${request.queryString}`;
  response.setHeader("Content-Type", "text/html");
  response.write(`<!DOCTYPE html>
    <title>Title</title>
    <meta property="og:title" content="Title">
    <meta property="og:description" content="Description">
    <meta property="og:image" content="${image}">`);
}
