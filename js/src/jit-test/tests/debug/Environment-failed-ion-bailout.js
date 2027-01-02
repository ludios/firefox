// |jit-test| --fast-warmup; skip-if: helperThreadCount() === 0

// The debugger looks at an Ion frame near the end of the stack. The Baseline
// frame that replaces it on return doesn't fit any more, so the bailout fails
// and the frame is lost. Its environments mustn't refer to it after that.

const g = newGlobal({newCompartment: true});
const dbg = new Debugger();

let armed = false, letGo, env;
function needStack(n) {
  if (n > 0) {
    needStack(n - 1);
  }
}
g.hook = function() {
  if (!armed) {
    return;
  }
  needStack(100);
  armed = false;
  dbg.addDebuggee(g);
  let frame = dbg.getNewestFrame();
  while (frame.callee?.name !== 'f') {
    frame = frame.older;
  }
  env = frame.environment;
  if (letGo) {
    dbg.removeAllDebuggees();
  }
};

// Only off-thread compilation takes functions with so many variables.
g.eval(`
  var closure, isIon;
  function make(extra) {
    let vars = "";
    for (let i = 0; i < 9000; i++) {
      vars += "var v" + i + ";";
    }
    return Function("return function f() {" + vars +
                    "var x = 42, y = 1;" + extra +
                    "hook(); isIon = inIon(); return x; }")();
  }
  function warmUp(f) {
    do {
      f();
    } while (isIon === false);
  }
  // Goes to the end of the stack, and on the way back calls f until the hook has
  // enough stack.
  function callAtEndOfStack(f, isArmed) {
    try {
      callAtEndOfStack(f, isArmed);
    } catch {}
    if (isArmed()) {
      try {
        f();
      } catch {}
    }
  }
`);

function test(extra, letGoInHook, name = 'x', value = 42) {
  letGo = letGoInHook;
  const f = g.make(extra);
  g.warmUp(f);

  armed = true;
  g.callAtEndOfStack(f, () => armed);
  assertEq(armed, false);

  if (!letGo) {
    const found = env.getVariable(name);
    assertEq(found === value || found.optimizedOut, true);
    dbg.removeAllDebuggees();
  }
}

// f isn't always in Ion the first time.
for (let i = 0; i < 3; i++) {
  test('', false);
  test('closure = () => y;', false);
  test('{ let z = 1, w = 2; closure = () => w; hook(); }', false, 'z', 1);
  // The frame has to go even if the global isn't a debuggee any more.
  test('', true);
}
