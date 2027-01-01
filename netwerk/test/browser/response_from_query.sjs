"use strict";

function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  const headers = JSON.parse(params.get("headers"));
  for (const name in headers) {
    response.setHeader(name, headers[name], false);
  }
  response.write(params.get("body"));
}
