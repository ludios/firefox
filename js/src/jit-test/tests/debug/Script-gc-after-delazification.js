// |jit-test| skip-if: !('gczeal' in this)
// A shrinking GC in a Debugger.Script method doesn't relazify the script that
// the method has just delazified.

const g = newGlobal({newCompartment: true});
const dbg = new Debugger(g);
g.eval(`
  function f(o) {
    o.a = 1;
    o.b = 2;
    o.c = 3;
    try { o.f(); } catch (e) {}
    return o;
  }
`);
const script = dbg.findScripts().find(s => s.displayName === "f");
const offset = script.getPossibleBreakpointOffsets()[0];

const methods = [
  () => script.getPossibleBreakpoints(),
  () => script.getPossibleBreakpointOffsets(),
  () => script.getOffsetMetadata(offset),
  () => script.getEffectfulOffsets(),
  () => script.getBreakpoints(),
  () => script.isInCatchScope(offset),
];
const expected = methods.map(method => JSON.stringify(method()));

// Functions of debuggee realms aren't relazified.
dbg.removeAllDebuggees();

for (let i = 0; i < methods.length; i++) {
  for (let frequency = 1; frequency < 8; frequency++) {
    gc(null, "shrinking");
    gczeal(14, frequency);
    const result = methods[i]();
    gczeal(0);
    assertEq(JSON.stringify(result), expected[i]);
  }
}
