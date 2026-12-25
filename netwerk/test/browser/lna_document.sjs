"use strict";

function handleRequest(request, response) {
  response.setHeader("Content-Type", "text/html", false);
  response.setHeader("Cache-Control", "max-age=3600", false);
  response.write("<!DOCTYPE html><title>LNA test document</title><body>");
}
