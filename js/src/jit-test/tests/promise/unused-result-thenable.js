// `then` and `catch` don't create the promise they return if the caller doesn't
// use it. If a handler returns an object, that promise still has to be resolved
// with it, because this gets the object's "then" property and calls it.

// Call `start`, which adds a reaction that results in `thenable`, run a few
// other jobs next to it, and return the order in which everything happened.
function run(start) {
  let log = [];
  let thenable = {};
  // Fulfilled with `thenable`, which gets its "then" property only afterwards.
  let fulfilled = Promise.resolve(thenable);
  Object.defineProperty(thenable, "then", {
    get() {
      log.push("get");
      return resolve => {
        log.push("call");
        resolve();
      };
    },
  });

  start(thenable, fulfilled);

  let promise = Promise.resolve();
  for (let i = 0; i < 4; i++) {
    promise = promise.then(() => {
      log.push(i);
    });
  }
  drainJobQueue();
  return log.join();
}

// The order is the same whether or not the return value is used.
for (let [call, expected] of [
  ["Promise.resolve().then(() => thenable)", "get,0,call,1,2,3"],
  ["Promise.reject().then(undefined, () => thenable)", "get,0,call,1,2,3"],
  ["Promise.reject().catch(() => thenable)", "get,0,call,1,2,3"],
  ["Promise.resolve().finally(() => thenable)", "get,0,call,1,2,3"],
  // Without a handler, the value of the promise is passed through.
  ["fulfilled.then()", "get,0,call,1,2,3"],
  ["fulfilled.catch(() => {})", "get,0,call,1,2,3"],
  // `await` has no result promise.
  ["(async () => { await thenable; })()", "get,call,0,1,2,3"],
]) {
  assertEq(run(Function("thenable, fulfilled", `return ${call};`)), expected);
  assertEq(run(Function("thenable, fulfilled", `${call};`)), expected);
}

// The only reaction of a pending promise is embedded in the promise.
assertEq(
  run(thenable => {
    let { promise, resolve } = Promise.withResolvers();
    promise.then(() => thenable);
    resolve();
  }),
  "get,0,call,1,2,3"
);

// More than one reaction of a pending promise use reaction records.
assertEq(
  run(thenable => {
    let { promise, resolve } = Promise.withResolvers();
    promise.then(() => thenable);
    promise.then(() => thenable);
    resolve();
  }),
  "get,get,0,call,call,1,2,3"
);

// A handler from another realm.
assertEq(
  run(thenable => {
    let g = newGlobal({ sameCompartmentAs: this });
    Promise.resolve().then(g.eval("value => () => value")(thenable));
  }),
  "get,0,call,1,2,3"
);

// A promise which doesn't take the fast path of `then`.
assertEq(
  run(thenable => {
    let promise = Promise.resolve();
    promise.constructor = Promise;
    promise.then(() => thenable);
  }),
  "get,0,call,1,2,3"
);

// Enough calls to get into the JITs.
{
  let count = 0;
  let object = {
    get then() {
      count++;
    },
  };
  let promise = Promise.resolve();
  let handler = () => object;
  for (let i = 0; i < 2000; i++) {
    promise.then(handler);
  }
  drainJobQueue();
  assertEq(count, 2000);
}

// JS::AddPromiseReactions has no result promise, and ignores what the handlers
// return.
assertEq(
  run(thenable => {
    addPromiseReactions(
      Promise.resolve(),
      () => thenable,
      () => {}
    );
  }),
  "0,1,2,3"
);
