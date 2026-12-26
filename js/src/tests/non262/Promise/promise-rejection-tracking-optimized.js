// |reftest| skip-if(!xulRuntime.shell) -- needs setPromiseRejectionTrackerCallback

const UNHANDLED = 0;
const HANDLED   = 1;

let rejections = new Map();
function rejectionTracker(promise, state) {
  rejections.set(promise, state);
}
setPromiseRejectionTrackerCallback(rejectionTracker);

// If the return value of then is not used, the promise object is optimized
// away, but if a rejection happens, the rejection should be notified.
Promise.resolve().then(() => { throw 1; });
drainJobQueue();

assertEq(rejections.size, 1);

let [[promise, state]] = rejections;
assertEq(state, UNHANDLED);

let exc;
promise.catch(x => { exc = x; });
drainJobQueue();

// we handled it after all
assertEq(rejections.get(promise), HANDLED);

// the right exception was reported
assertEq(exc, 1);

// The rejection should also be notified if the handler returns an object, and
// getting its "then" property throws.
rejections.clear();
Promise.resolve().then(() => ({ get then() { throw 2; } }));
drainJobQueue();

assertEq(rejections.size, 1);

[[promise, state]] = rejections;
assertEq(state, UNHANDLED);

promise.catch(x => { exc = x; });
drainJobQueue();
assertEq(exc, 2);

// If the handler returns a rejected promise, that promise is handled, and the
// rejection is notified for the promise which is optimized away.
rejections.clear();
let rejected = Promise.reject(3);
Promise.resolve().then(() => rejected);
drainJobQueue();

assertEq(rejections.size, 2);
assertEq(rejections.get(rejected), HANDLED);

rejections.delete(rejected);
[[promise, state]] = rejections;
assertEq(state, UNHANDLED);

promise.catch(x => { exc = x; });
drainJobQueue();
assertEq(exc, 3);

if (this.reportCompare) {
  reportCompare(true,true);
}
