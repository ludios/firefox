// The debugger can throw, terminate or force a return at each step of a
// non-local exit from for-in loops.

const functions = {
  continueThroughFinally(o) {
    outer: for (let i = 0; i < 2; i++) {
      try {
        for (const k in o) {
          continue outer;
        }
      } finally {
        o.cleanup();
      }
    }
  },
  breakThroughFinally(o) {
    outer: {
      try {
        for (const k in o) {
          for (const j in o) {
            break outer;
          }
        }
      } finally {
        o.cleanup();
      }
    }
  },
  returnThroughFinally(o) {
    for (const k in o) {
      try {
        for (const j in o) {
          return j;
        }
      } finally {
        o.cleanup();
      }
    }
  },
  returnFromGenerator(o) {
    function* generator() {
      try {
        for (const k in o) {
          yield k;
        }
      } finally {
        o.cleanup();
      }
    }
    const it = generator();
    it.next();
    it.return(1);
  },
};

const resumptions = [{throw: "from debugger"}, {return: "from debugger"}, null];

for (const name in functions) {
  for (const resumption of resumptions) {
    for (let step = 0, reached = true; reached; step++) {
      const g = newGlobal({newCompartment: true, sameZoneAs: globalThis});
      g.eval(`
        var cleanups = 0;
        var object = {a: 1, b: 2, cleanup() { cleanups++; }};
        var functions = {${functions[name].toString()}};
      `);

      reached = false;
      let steps = 0;
      const dbg = new Debugger(g);
      // A return can't be forced before a generator's initial yield.
      dbg.uncaughtExceptionHook = () => undefined;
      dbg.onEnterFrame = frame => {
        frame.onStep = () => {
          if (steps++ === step) {
            reached = true;
            return resumption;
          }
          return undefined;
        };
      };
      try {
        g.evaluate(`functions.${name}(object)`, {catchTermination: true});
      } catch (e) {
        assertEq(e, "from debugger");
      }
      dbg.removeAllDebuggees();

      if (!reached) {
        assertEq(g.cleanups, name == "continueThroughFinally" ? 2 : 1);
      }
      // The iterators still work.
      assertEq(g.eval("var s = ''; for (const k in object) { s += k; } s"), "abcleanup");
    }
  }
}
