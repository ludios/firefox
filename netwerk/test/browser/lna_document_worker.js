"use strict";

self.addEventListener("fetch", event => {
  if (event.request.mode == "navigate") {
    event.respondWith(
      new Response("<!DOCTYPE html><title>worker</title>", {
        headers: { "Content-Type": "text/html" },
      })
    );
  }
});
