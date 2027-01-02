// |jit-test| skip-if: !wasmJSPromiseIntegrationEnabled()

// While the debugger evaluates code in an older frame, a Debugger.Frame of a
// wasm frame on a continuation stack still works.

const g = newGlobal({newCompartment: true});
const dbg = new Debugger(g);

let inner, expected, hits = 0;
const properties = frame =>
    [frame.onStack,
     frame.type,
     frame.offset,
     frame.script,
     frame.older,
];
g.look = () => {
  const actual = properties(inner);
  for (const i in expected) {
    assertEq(actual[i], expected[i]);
  }
  hits++;
};

dbg.onEnterFrame = frame => {
  if (frame.type !== 'wasmcall') {
    return;
  }
  dbg.onEnterFrame = undefined;
  inner = frame;
  expected = properties(frame);

  let older = frame;
  while (older.type === 'wasmcall') {
    older = older.older;
  }
  assertEq(older.callee.name, 'caller');
  assertEq(older.eval('look()').return, undefined);
};

g.eval(`
  var { exports } = new WebAssembly.Instance(
    new WebAssembly.Module(wasmTextToBinary('(module (func (export "f")))')));
  function caller() {
    return WebAssembly.promising(exports.f)();
  }
  caller();
`);
assertEq(hits, 1);
