// |jit-test| skip-if: !wasmJSPromiseIntegrationEnabled()

// The environment of a wasm frame on a suspended continuation doesn't outlive
// the continuation, even if the Debugger that created it has removed the
// debuggee, while another Debugger keeps it.

const g = newGlobal({newCompartment: true});
const dbg = new Debugger(g);
const otherDbg = new Debugger(g);
let env;
dbg.onEnterFrame = frame => {
  if (frame.type == "wasmcall") {
    env = frame.environment;
  }
};

g.eval(`
  function suspendWith(value) {
    const locals = "(local i64)".repeat(64);
    const sets = Array.from({length: 64}, (_, i) => "(local.set " + i + " (i64.const " + value + "))");
    const {main} = new WebAssembly.Instance(new WebAssembly.Module(wasmTextToBinary(\`(module
      (import "" "suspend" (func $suspend))
      (func (export "main") \${locals} \${sets.join(" ")} (call $suspend))
    )\`)), {"": {suspend: new WebAssembly.Suspending(() => new Promise(() => {}))}}).exports;
    WebAssembly.promising(main)();
  }
  suspendWith(7);
`);
assertEq(env.getVariable("var0"), 7);

dbg.onEnterFrame = undefined;
dbg.removeDebuggee(g);
dbg.addDebuggee(g);
gc();
gc();
assertEq(env.getVariable("var0").optimizedOut, true);

// This continuation gets the stack of the first one.
g.suspendWith(0x1111);
assertEq(env.getVariable("var0").optimizedOut, true);
