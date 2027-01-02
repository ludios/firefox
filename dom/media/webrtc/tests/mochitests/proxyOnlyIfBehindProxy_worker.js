/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

self.onfetch = event =>
  event.respondWith(
    new Response("<!DOCTYPE html><title>From the worker</title>", {
      headers: { "Content-Type": "text/html" },
    })
  );
