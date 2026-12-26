"use strict";

// SharedArrayBuffer isn't available...
const { buffer } = new WebAssembly.Memory({
  shared: true,
  initial: 1,
  maximum: 1,
});

var state = "idle";

onmessage = () => {
  state = "busy";
  postMessage(state);
  const end = performance.now() + 2000;
  while (performance.now() < end) {
    new Uint8Array(1000).join();
  }
  state = "waiting";
  Atomics.wait(new Int32Array(buffer), 0, 0);
};
