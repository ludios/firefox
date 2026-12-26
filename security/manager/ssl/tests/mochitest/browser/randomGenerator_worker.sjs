/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

function page(id) {
  // performance.now() needs a random seed the first time.
  let worker = `
    onmessage = ({ data: state }) => {
      Atomics.store(state, 0, 1);
      while (!Atomics.load(state, 1));
      Atomics.store(state, 0, 2);
      performance.now();
      Atomics.store(state, 0, 3);
    };`;

  return `<!DOCTYPE html>
<html>
<script>
// [0]: 1 when the worker is ready, 2 when it is about to call performance.now(),
//      3 when it has returned.
// [1]: 1 when the main thread is busy.
const state = new Int32Array(new SharedArrayBuffer(8));
const worker = new Worker(URL.createObjectURL(new Blob([\`${worker}\`])));
worker.postMessage(state);

const { port1, port2 } = new MessageChannel();
port2.onmessage = () => {
  if (Atomics.load(state, 0) == 0) {
    port1.postMessage(null);
    return;
  }
  Atomics.store(state, 1, 1);
  while (Atomics.load(state, 0) < 2);
  // Give the worker some time to get to the random generator, without using a
  // clock, because that would need the random generator too.
  for (let i = 0; i < 1e7 && Atomics.load(state, 0) == 2; i++);
  document.documentElement.dataset.worker =
    Atomics.load(state, 0) == 2 ? "waiting" : "done";
  performance.now();
  fetch("?finish-${id}");
};
port1.postMessage(null);
</script>
`;
}

// The response is only finished when the script of the page is done, because the
// main thread uses the random generator when the page has finished loading.
function handleRequest(request, response) {
  let [, finish, id] = request.queryString.match(/^(finish-)?(\d+)$/);
  let key = `randomGenerator-${id}`;

  if (finish) {
    getObjectState(key, held => held.wrappedJSObject.response.finish());
    response.setStatusLine(request.httpVersion, 204, "No Content");
    return;
  }

  response.processAsync();
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  response.write(page(id));

  let held = { response, QueryInterface: ChromeUtils.generateQI([]) };
  held.wrappedJSObject = held;
  setObjectState(key, held);
}
