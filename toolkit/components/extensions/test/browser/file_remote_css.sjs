/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

function handleRequest(request, response) {
  if (request.queryString == "image") {
    response.setHeader("Content-Type", "image/svg+xml");
    response.write(
      `<svg xmlns="http://www.w3.org/2000/svg" width="37" height="37"/>`
    );
  } else {
    response.setHeader("Content-Type", "text/css");
    response.write(`#${request.queryString} { color: rgb(1, 2, 3); }`);
  }
}
