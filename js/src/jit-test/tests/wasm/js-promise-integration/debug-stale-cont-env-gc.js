// |jit-test| skip-if: !wasmJSPromiseIntegrationEnabled()

// The debugger can read the locals of a suspended wasm frame while nothing else
// refers to its continuation and an incremental GC is running.

gczeal(0);

function suspend() {
  const g = newGlobal({newCompartment: true});
  const dbg = new Debugger(g);
  let env;
  dbg.onEnterFrame = frame => {
    if (frame.type == "wasmcall") {
      env = frame.environment;
    }
  };
  g.eval(`
    var hold, object = {marker: 42};
    var suspending = new WebAssembly.Suspending(() => new Promise(r => { hold = r; }));
    var {main} = new WebAssembly.Instance(new WebAssembly.Module(wasmTextToBinary(\`(module
      (import "" "suspend" (func $suspend))
      (func (export "main") (param externref)
        (call $suspend)
        (drop (local.get 0)))
    )\`)), {"": {suspend: suspending}}).exports;
    WebAssembly.promising(main)(object);
    addMarkObservers([object]);
    object = null;
  `);
  dbg.onEnterFrame = undefined;
  gc();
  return {g, dbg, env};
}

function runGCUntil(state) {
  startgc(100);
  while (gcstate() != "NotActive" && gcstate() != state) {
    gcslice(100);
  }
}

for (const state of ["Prepare", "Mark", "Sweep", "Finalize"]) {
  for (const alive of [true, false]) {
    const {g, dbg, env} = suspend();
    if (!alive) {
      g.hold = null;
    }
    runGCUntil(state);
    const value = env.getVariable("var0");
    finishgc();
    g.eval("for (let i = 0; i < 1000; i++) ({marker: i});");
    gc();
    if (alive) {
      assertEq(value.getOwnPropertyDescriptor("marker").value, 42);
    } else {
      assertEq(value.optimizedOut, true);
    }
    clearMarkObservers();
  }
}

// Reading a local makes it black if only gray things referred to it.
{
  const {g, dbg, env} = suspend();
  g.eval("grayRoot()[0] = hold; hold = null;");
  gc();
  assertEq(getMarks()[0], "gray");
  const value = env.getVariable("var0");
  assertEq(getMarks()[0], "black");
  assertEq(value.getOwnPropertyDescriptor("marker").value, 42);
}
