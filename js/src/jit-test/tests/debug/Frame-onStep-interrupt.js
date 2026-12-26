// An onStep handler can call functions of the debuggee, also if an interrupt
// comes before the next instruction.

const g = newGlobal({ newCompartment: true });
const dbg = new Debugger();
g.eval(`
  function f() {
    let count = 0;
    interruptIf(true);
    for (let i = 0; i < 10; i++) {
      count++;
    }
    return count;
  }
`);

let steps = 0;
setInterruptCallback(() => {
  dbg.addDebuggee(g);
  const frame = dbg.getNewestFrame();
  frame.onStep = () => {
    frame.onStep = undefined;
    steps++;
    assertEq(frame.eval("Math.max(count, -1)").return >= 0, true);
  };
  return true;
});

assertEq(g.f(), 10);
assertEq(steps, 1);
