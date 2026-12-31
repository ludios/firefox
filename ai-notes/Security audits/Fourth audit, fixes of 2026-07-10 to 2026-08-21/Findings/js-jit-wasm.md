# js-jit-wasm

Tree: /home/at/tmp/secaudit4-src (11a6f5f59bd1). Reproducers and fuzzers: /home/at/tmp/secaudit4/work/js-jit-wasm/.

## Findings

### 1. The Xray of a removed iframe's window takes its dead expando wrapper for the expando object (type confusion, crash)

- Rating: CONFIRMED (reproduced in ff/firefox, optimized build).
- Severity guess: low to moderate. The read is outside the object, but on x86-64 it only gave crashes at non-canonical addresses, for the reason below. It needs an extension's content script (or a user script) that sets a property on the window of an iframe and later asks for that window's prototype; the page decides when iframes go away and how many.
- Where it comes from: not one of the 58 commits. I found it while checking the fork's CacheIR stubs for Xrays as siblings of 2045578 ("a fast path that skips a check"). 81df9af915fa already says "The wrapper of a window's expando object can be nuked before the Xray of the window. Don't take the dead proxy for the expando object" and fixes that in `GetXrayExpando` of js/src/jit/CacheIR.cpp. The C++ code that the stubs copy has the same mistake and wasn't changed.
- Variant: `XrayTraits::getExpandoObjectInternal`, js/xpconnect/wrappers/XrayWrapper.cpp:1367:

      JSObject* expandoWrapper = GetCachedXrayExpando(exclusiveWrapper);
      expandoObject.set(expandoWrapper ? UncheckedUnwrap(expandoWrapper)
                                       : nullptr);

  `UncheckedUnwrap` of a dead wrapper returns the dead proxy itself. `XrayWrapper::getPrototype` (line 2405) then does

      v = JS::GetReservedSlot(expando, JSSLOT_EXPANDO_PROTOTYPE);
      ...
      protop.set(v.toObjectOrNull());
      return JS_WrapObject(cx, protop);

  A proxy isn't a NativeObject: fixed slot 3 is at offset 48, after the end of the dead cross-compartment wrapper, so this is the header word of the next GC cell. `XrayWrapper::setPrototype` (line 2458) writes a Value to the same place, that is over the next cell's header (read in the code, not run).
- Path: content script sandboxes have an expanded principal and exclusive expandos (Sandbox.cpp:1411). `iframe.contentWindow.foo = 1` puts a wrapper of the expando on the Xray's holder. The page removes the iframe -> `nsGlobalWindowOuter::DetachFromDocShell` -> two `WindowDestroyedEvent`s. In the idle queue, the inner window's one calls `NukeCrossCompartmentWrappers(..., DontNukeWindowReferences, ...)`, which kills the wrapper of the expando but skips the Xray, because its target is a WindowProxy. The Xray only dies in the outer window's event. A timer or message handler between the two that calls `Object.getPrototypeOf(w)` (or anything else that walks the prototype chain from `w` itself, such as `w instanceof Object`) crashes.
- Reproducer: `python3 xray/n60.py /home/at/tmp/secaudit4/ff/firefox 30204 "Object.getPrototypeOf(w)"`: 500 iframes with an expando each, a plain `setInterval` in the sandbox, no observers: SIGSEGV in 3 of 3 runs, in `JS_WrapObject` called from `XrayWrapper::getPrototype`. With 1 iframe (3 runs) or 60 iframes (3 runs) the timer never ran between the two events. `x3.py` runs the read exactly between them.
- Why it seems to be a crash only: the word read is a pointer to a shape (or a free span), never a Value with an object tag, so `toObjectOrNull()` always gives an address with high bits set. I didn't look for a way around that.
- Refutation tried: property gets, sets, `has`, `delete` and `ownKeys` go through JS API calls on the dead proxy, which throw "can't access dead object" (seen for gets). The fork's JIT stubs are safe: `guardRealm` fails first, because it checks that the wrapper that keeps the realm alive isn't dead (tested with hot reads of `closed`, `document`, `innerWidth` and a missing property). `emitGuardXrayExpandoShapeAndDefaultProto` itself unboxes the private slot of a dead wrapper, so it relies on that order.
- Upstream: origin/main has the same C++ code. Its JIT stub has no realm guard before the expando guard, so there the hot getter path has the problem as well (read only).
- Fix: in `getExpandoObjectInternal`, if `expandoWrapper` is dead (`JS_IsDeadWrapper`), report "can't access dead object" and return false, as the other operations already do.

## Weak leads

- WEAK, shell only: after a CheckInterrupt trap, `GenerateTrapExit` (js/src/wasm/WasmStubs.cpp, about line 2854) restores the old HeapReg, and `MWasmInterruptCheck` has `AliasSet::None`, so if the interrupt handler grows the memory the code goes on with a stale memory base. `int/g2.js` crashes the shell in four configurations. In the browser no script runs in the interrupted compartment during the handler (`MOZ_RELEASE_ASSERT(!...handlingInterrupt())`), so I found no way to reach it there. Upstream too. Sibling of 2043271.
- WEAK, debug builds only: `StackMapGenerator::createStackMap` (js/src/wasm/WasmBCFrame.cpp:428) has `case Stk::LocalRef: MOZ_ASSERT(v.offs() <= framePushedAtEntryToBody.value());`, but `offs()` asserts `isMem()`, which is false for a LocalRef. f5abb23ccbfa (bug 2072424) removed the same assertion for the other Local kinds. Release code is correct. Reproducer: `js-dbg --wasm-compiler=baseline -P wasm_baseline_debug=true one.js r2/last.wat` in `trap/`. Upstream too.
- WEAK, no path found: `IsObjectEscaped` (js/src/jit/ScalarReplacement.cpp), cases Lambda and FunctionWithProto, calls `IsLambdaEscaped` without checking that the object is the `environmentChain()` operand; for MFunctionWithProto it could be the `prototype` operand.
- WEAK, no effect found: `evalAnyConvertExtern` and `evalExternConvertAny` (js/src/wasm/WasmInitExpr.cpp) give their results each other's type (`RefType::extern_()` for an `any` and the reverse). `conv/c.js` puts such values into globals, tables, structs and arrays: all correct, no assertion.
- WEAK, order dependency: `emitGuardXrayExpandoShapeAndDefaultProto` (js/src/jit/CacheIRCompiler.cpp, about line 5455) is only safe because `guardRealm` comes before it; see finding 1.

## Bugs of the group

"Tested" means with a generator or a test of mine in the scratch directory, on x86-64.

| Bug | What it was | Result |
|---|---|---|
| 1883944 | loop backedge and phis with try_table | complete, no variants found (setLoopBackedge, closeLoop and landing pads read; control-flow fuzzer) |
| 1928645 | padding after lazy stubs cleared with the wrong length | complete, no variants found (all of createManyLazyEntryStubs and the other fill of padding read) |
| 1952164 | Int32ToIntPtr aliased a 32-bit stack slot as 64 bits | complete, no variants found (the other `redefine` calls between integer widths read) |
| 1987624 | wasm decoding offset | complete, no variants found |
| 2013588 | stackmap at a debugger trap | complete as far as I can tell; read only the diff |
| 2013616 | array data pointer kept over a GC in fromCharCodeArray | complete, no variants found (the other js-string builtins that touch arrays read) |
| 2024918 | IsWasmStructEscaped through phis | complete, no variants found (all of ScalarReplacement.cpp read; fuzzer). One weak lead |
| 2028009 | greatest lower bound of ref types | complete, no variants found (type algebra, WasmRefTypeAnalysis and casts read; fuzzer). There are no exact types |
| 2029421 | intgemm column indices not checked | complete, no variants found (every intrinsic read; shared memory is rejected at link time). I didn't read the gemmology kernels |
| 2043042 | return_call_indirect on a continuation stack | complete, no variants found (read with stack switching in mind, which is off by default; not tested) |
| 2043271 | stale HeapReg after the debug stub | complete; all stubs reload it except the interrupt trap, see weak leads |
| 2045440 | init expressions decoded with run-time features | complete, no variants found (other readers of features listed; interpreter read) |
| 2045444 | OOM ignored in Ion store helpers | complete, no variants found (about 1.3 million compiles with simulated OOM, comparing only the sizes of functions) |
| 2045445 | OOM ignored in ModuleGenerator | complete, no variants found (same test; `haltingAlign` and `finish` callers read) |
| 2045578 | proxy get trap validation missed frozen elements | complete, no variants found (43 kinds of target x 21 keys x get/set, all tiers; immutable buffers only read). Led to finding 1 |
| 2046734 | split: std::find past the end of the string | not a complete fix, and doesn't claim to be: it only adds release assertions, and upstream doesn't know the cause (they suspect a string that was corrupt before the call). No flaw found in the function itself; I didn't look for the source |
| 2047689 | missing stackmap for js-string.concat | complete, no variants found |
| 2049644 | for-in with dense elements behind a proxy | complete, no variants found (vm/Iteration.cpp read; key enumeration test) |
| 2051957 | cleanup of NaN canonicalizing functions | not security by itself; all users of `AssumeCanonicalNaN` read, no variants found |
| 2052688 | traps after a tail call | complete, no variants found |
| 2052809 | SummarizeTrapInstruction missed instructions | complete, no variants found on x64 (stress test of both tiers at four levels of CPU features). arm64, arm32 and riscv64 decoders only read, no gap seen; loong64 and mips64 not examined |
| 2052811 | wrong ranges of trapping instructions | as 2052809 |
| 2053659 | `arguments.length` optimization and isClosedOver | complete, no variants found (all places that turn it off read; 5,640 random programs compared with `arguments[K]`: only 4 differ, and only in the text of an error message) |
| 2053695 | riscv64: subtraction, division, compare-exchange, veneers | complete, no variants found (diff read; the same places in loong64 and mips read). riscv64 code not run |
| 2053853 | 32-bit overflow in the regexp CheckPosition | complete, no variants found (all of RegExpNativeMacroAssembler.cpp read; native code compared with the interpreter: 2 seeds of 1,500 patterns ran to the end, 4 stopped at the time limit, no differences). The global match cache commits were only skimmed: off by default |
| 2054221 | Math.cbrt returned a non-canonical NaN | complete, no variants found (all of fdlibm tested under FTZ/DAZ: only cbrt; 65,000 random programs in Ion) |
| 2054414 | iterator indices on an inactive iterator | complete, no variants found |
| 2054832 | module size narrowed while streaming | complete for core wasm, no variants found. The component model wasn't read: off by default |
| 2055007 | signed compare of stack addresses in zeroLocals | complete, no variants found (the other signed compares listed; they are on counts or offsets) |
| 2055525 | checks that traps have stackmaps | complete, no variants found; one wrong assertion, see weak leads |
| 2058654 | trapping instruction ranges | as 2052809 |
| 2058673 | missing ensureBallast in phi loops | complete, no variants found (simulated OOM test) |
| 2059109 | landing pad stackmaps kept dead block params | complete, no variants found (diff read; fuzzer) |
| 2061321 | portable baseline interpreter: stack check without padding | complete, no variants found (all stack checks for calls read). Not compiled in our configuration |
| 2061414 | AddIsANonZeroAdditionOf with Float32 | complete, no variants found (all `mightAlias` overrides read) |
| 2061749 | riscv64 build fix after 2052811 | not security; there is no bug file, read only the diff |
| 2061938 | arm64: assertion about instruction ranges | complete, no variants found (read only) |
