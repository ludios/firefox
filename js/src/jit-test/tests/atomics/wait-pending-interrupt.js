// Atomics.wait handles an interrupt that was requested before it blocks.

const ia = new Int32Array(new SharedArrayBuffer(4));

let count = 0;
setInterruptCallback(() => {
  // The second interrupt is requested while the first one is handled.
  if (++count == 1) {
    interruptIf(true);
  } else {
    Atomics.notify(ia, 0);
  }
  return true;
});

const value = { valueOf: interruptIf.bind(null, true) };
assertEq(Atomics.wait(ia, 0, value, 10000), "ok");
assertEq(count, 2);
