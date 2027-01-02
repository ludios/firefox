// |jit-test| --fast-warmup; --no-threads

// An exception leaves an Ion frame and closes an iterator on the way. The
// iterator's return method is the first place where the debugger sees the frame.

const g = newGlobal({ newCompartment: true });
const dbg = new Debugger();

let armed = false;
let frames = [];
g.hook = function() {
  if (!armed) {
    return;
  }
  armed = false;
  dbg.addDebuggee(g);
  for (let frame = dbg.getNewestFrame(); frame; frame = frame.older) {
    if (frame.callee && ["inner", "outer"].includes(frame.callee.name)) {
      const env = frame.environment.find("x");
      frames.push({ frame, env, name: frame.callee.name });
    }
  }
};

// The |with| statements keep these functions from being inlined.
g.eval(`
  var inIon_, fail, returns;
  var target = {
    set p(value) {
      with ({}) {}
      if (fail) {
        throw "setter";
      }
    },
  };
  var iterable = {
    [Symbol.iterator]() {
      with ({}) {}
      return this;
    },
    next() {
      with ({}) {}
      return { value: 1, done: false };
    },
    return() {
      with ({}) {}
      returns++;
      hook();
      return {};
    },
  };
`);

function test(source, names, expected) {
  const outer = g.eval(source);
  g.fail = false;
  do {
    for (let i = 0; i < 200; i++) {
      outer();
    }
  } while (!g.inIon_);

  frames = [];
  g.fail = true;
  g.returns = 0;
  armed = true;
  let result;
  try {
    result = outer();
  } catch (e) {
    result = "threw " + e;
  }
  assertEq(result, expected);
  assertEq(g.returns, 1);
  assertEq(frames.map(f => f.name).join(), names);
  for (const { frame, env } of frames) {
    assertEq(frame.onStack, false);
    assertEq(frame.terminated, true);
    const x = env.getVariable("x");
    assertEq(x === 1 || x.optimizedOut, true);
  }
  dbg.removeAllDebuggees();

  g.fail = false;
  outer();
}

test(`(function outer() {
  var x = 1;
  inIon_ = inIon();
  [target.p] = iterable;
  return x;
})`, "outer", "threw setter");

const inner = `
  function inner(object) {
    var x = 1;
    for (const key in object) {
      [target.p] = iterable;
    }
    return x;
  }`;

test(`(function() {
  ${inner}
  return function outer() {
    var x = 1;
    inIon_ = inIon();
    inner({ a: 1 });
    return x;
  };
})()`, "inner,outer", "threw setter");

test(`(function() {
  ${inner}
  return function outer() {
    var x = 1;
    inIon_ = inIon();
    try {
      inner({ a: 1 });
    } catch (e) {
      return "caught " + e;
    }
    return x;
  };
})()`, "inner,outer", "caught setter");
