"use strict";

function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  response.setHeader("Cache-Control", "no-store");
  if (params.has("setRedirect")) {
    setState("redirect", params.get("setRedirect"));
    return;
  }
  if (
    (params.get("frame") == "first" || params.has("top")) &&
    getState("redirect")
  ) {
    response.setStatusLine(request.httpVersion, 302, "Found");
    response.setHeader("Location", getState("redirect"));
    return;
  }
  if (params.has("noContent")) {
    response.setStatusLine(request.httpVersion, 204, "No Content");
    return;
  }
  response.setHeader("Content-Type", "text/html");
  if (params.has("top")) {
    response.write(
      `<!doctype html><iframe src="?frame=first"></iframe><iframe src="?frame=second"></iframe>`
    );
  } else {
    response.write("<!doctype html>");
  }
}
