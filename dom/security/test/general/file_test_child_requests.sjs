/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

function handleRequest(request, response) {
  const [allowed, argument] = request.queryString.split("&");
  response.setHeader(
    "Cache-Control",
    argument === "cache" ? "max-age=1000" : "no-store"
  );
  if (allowed === "page") {
    response.setHeader("Content-Type", "text/html");
    response.write("<!DOCTYPE html>");
    return;
  }
  if (allowed === "redirect") {
    response.setStatusLine(request.httpVersion, 302, "Found");
    response.setHeader("Location", argument);
    return;
  }
  if (allowed === "sw") {
    response.setHeader("Content-Type", "text/javascript");
    response.write(`onfetch = e => e.respondWith(
      new Response('"secret"', { headers: { "Content-Type": "text/javascript" } })
    );`);
    return;
  }
  if (allowed === "css") {
    response.setHeader("Content-Type", "text/css");
    response.write("body { color: rgb(1, 2, 3); }");
    return;
  }
  if (allowed === "image") {
    response.setHeader("Content-Type", "image/svg+xml");
    response.write(
      `<svg xmlns="http://www.w3.org/2000/svg" width="37" height="37"/>`
    );
    return;
  }
  if (allowed) {
    response.setHeader("Access-Control-Allow-Origin", allowed);
    response.setHeader("Access-Control-Allow-Credentials", "true");
  }
  response.setHeader("Content-Type", "application/json");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.write(`"secret"`);
}
