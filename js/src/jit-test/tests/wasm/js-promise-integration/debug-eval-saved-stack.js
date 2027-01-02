// |jit-test| skip-if: !wasmJSPromiseIntegrationEnabled()

// The debugger evaluates code in a wasm frame on a continuation stack, and that
// captures a stack for the allocation site of a promise.

const g = newGlobal({ newCompartment: true });
const dbg = new Debugger();
const gw = dbg.addDebuggee(g);

let result;
dbg.onEnterFrame = frame => {
  if (frame.type !== "wasmcall") {
    return;
  }
  dbg.onEnterFrame = undefined;
  result = frame.eval("new Promise(() => {})");
};

g.eval(`
  var { exports } = new WebAssembly.Instance(
    new WebAssembly.Module(wasmTextToBinary('(module (func (export "f")))')));
  function caller() {
    return WebAssembly.promising(exports.f)();
  }
  caller();
`);

let site = result.return.promiseAllocationSite;
assertEq(site.functionDisplayName, null);
while (site.functionDisplayName !== "caller") {
  site = site.parent;
}
