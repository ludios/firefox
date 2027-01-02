// The environment of a block keeps all its variables after the block has ended,
// also if they aren't in the first slots of the frame.

const g = newGlobal({newCompartment: true});
const dbg = new Debugger(g);

let env;
dbg.onDebuggerStatement = frame => {
  env = frame.environment;
};
g.eval(`
  var closure;
  function f() {
    let x = 1;
    {
      let a = 2, b = 3, c = 4;
      closure = () => b;
      debugger;
    }
  }
  f();
`);
assertEq(env.getVariable('a'), 2);
assertEq(env.getVariable('b'), 3);
assertEq(env.getVariable('c'), 4);
