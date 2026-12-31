{
  const brokenPromise = new Promise(() => {});
  Object.defineProperty(brokenPromise, "constructor", {
    get() { throw "broken constructor"; }
  });

  async function* gen() {
    try {
      await brokenPromise;
    } catch (e) {
      yield "caught:" + e;
    }
  }

  let fulfilledValue = undefined;
  const g = gen();
  g.next().then(v => {
    fulfilledValue = v.value;
  });
  drainJobQueue();
  assertEq(fulfilledValue, "caught:broken constructor");
}

{
  async function* gen() {
    await undefined;
    yield 1;
  }

  const g = gen();
  g.next();

  const bp = Promise.resolve();
  Object.defineProperty(bp, "constructor", {
    get() { throw "broken constructor"; }
  });

  let rejectedReason = undefined;
  g.return(bp).catch(e => {
    rejectedReason = e;
  });
  drainJobQueue();
  assertEq(rejectedReason, "broken constructor");
}

{
  async function* gen() {
    await undefined;
    try {
      yield 1;
    } catch (e) {
      yield "caught:" + e;
    }
  }

  const g = gen();
  g.next();

  const bp = Promise.resolve();
  Object.defineProperty(bp, "constructor", {
    get() { throw "broken constructor"; }
  });

  let fulfilledValue = undefined;
  g.return(bp).then(v => {
    fulfilledValue = v.value;
  });
  drainJobQueue();
  assertEq(fulfilledValue, "caught:broken constructor");
}

// The generator completes after a failed return, also if there's a long queue.
for (const count of [1, 100000]) {
  async function* gen() {
    yield 1;
  }

  const bp = Promise.resolve();
  Object.defineProperty(bp, "constructor", {
    get() { throw "broken constructor"; }
  });

  const g = gen();
  let rejected = 0;
  const reject = e => {
    assertEq(e, "broken constructor");
    rejected++;
  };
  // Wait for this one, so that the others are queued.
  let returned;
  g.return(Promise.resolve(2)).then(v => { returned = v; });
  for (let i = 0; i < count; i++) {
    g.return(bp).catch(reject);
  }
  let next, threw;
  g.next().then(v => { next = v; });
  g.throw("error").catch(e => { threw = e; });
  drainJobQueue();
  assertEq(returned.value, 2);
  assertEq(rejected, count);
  assertEq(next.done, true);
  assertEq(next.value, undefined);
  assertEq(threw, "error");

  g.return(bp).catch(reject);
  let last;
  g.return(3).then(v => { last = v; });
  drainJobQueue();
  assertEq(rejected, count + 1);
  assertEq(last.value, 3);
  assertEq(last.done, true);
}

if (typeof reportCompare === "function")
  reportCompare(0, 0);
