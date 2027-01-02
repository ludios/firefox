// Timeouts of 2^31 ms and more don't expire early.

const ia = new Int32Array(new SharedArrayBuffer(4));
const results = [];
for (const timeout
         of [2 ** 31, 2 ** 32, 2 ** 32 + 1, 2 ** 53, Number.MAX_VALUE]) {
  const {async, value} = Atomics.waitAsync(ia, 0, 0, timeout);
  assertEq(async, true);
  value.then(result => results.push(result));
}

sleep(0.1);
drainJobQueue();
assertEq(results.length, 0);

assertEq(Atomics.notify(ia, 0), 5);
drainJobQueue();
assertEq(results.join(), 'ok,ok,ok,ok,ok');
