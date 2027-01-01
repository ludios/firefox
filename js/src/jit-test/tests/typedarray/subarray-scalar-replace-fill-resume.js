// |jit-test| --ion-limit-script-size=off; --ion-osr=off; --ion-offthread-compile=off

// After a bailout, the return value of fill() is the subarray, not the typed
// array that the subarray was made from.

function id(x) {
  return x;
}

function fill(array, notCalledYet) {
  const sub = array.subarray(5, 10).fill(1);
  if (notCalledYet) {
    return id(sub);
  }
  return null;
}

const array = new Int32Array(10);
for (let i = 0; i < 2000; i++) {
  fill(array, false);
}

const sub = fill(array, true);
assertEq(sub === array, false);
assertEq(sub.length, 5);
assertEq(sub.byteOffset, 20);
assertEq(sub.buffer, array.buffer);
