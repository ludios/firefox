# js-jit-wasm (eighth audit)

Lines are for `/home/at/tmp/secaudit8-src` (3f28fee8843e). Nothing here is for the browser; all tests were run in the JS shells.

## Findings

None. Every fix in the group is complete, and no security bug of the same kind was found in js/src/jit or js/src/wasm.

## Weak leads

None that earlier audits don't already list.

## Ordinary bugs

1. **CONFIRMED (reproduced), only with the Debugger, not security: `HandleExceptionWasm` (js/src/wasm/WasmBuiltins.cpp) keeps the old exception after a hook has changed it.** `wasmExn` is read from the pending exception once. When `Debugger.onExceptionUnwind` answers `null` (terminate) or `{throw: x}` for a wasm frame, `DebugAPI::onExceptionUnwind` clears or replaces the pending exception, but only the forced-return branch resets `wasmExn`. An outer wasm frame of the same activation with a `try_table` then still catches the old exception: a terminate is ignored, and the old value is seen in place of `x`. An `onPop` hook that answers `null` or `{throw: x}` (`DebugAPI::onLeaveFrame`, a few lines below) has the same problem; that is reproduced too. The code is upstream's. Fix: after both hooks, derive `wasmExn` from the pending exception again, and set it to null if none is pending. Run `timeout 20 /home/at/tmp/secaudit8/bin/js-dbg /home/at/tmp/secaudit8/work/js-jit-wasm/dbg/unwind.js`, and `onpop.js` next to it. In both, the lines "null (terminate)" and "throw 42" show the same result as "none". A terminate should end the evaluation instead, and `runx` should return 42.
2. `SuspendingFunctionModuleFactory` (js/src/wasm/WasmPI.cpp): `TypeIdx::Count` is 2, but three types are added, so the check against `MaxTypes` is off by one. No consequence found.

## Code read beyond the group

Nothing wrong was found in any of these.

- **The fix b86271b4b568 and its sibling e402732beff6 (Ion frames that an exception leaves late; from "Found while fixing").** Both are right. All exits of an Ion frame were followed: bailout, failed bailout, `FinishBailoutToBaseline` failing early, catch in an outer inlined frame, forced return, a frame that is still resuming a generator. Each removes the rematerialized frames, and `DebugEnvironments::onFrameLost` clears the environments that refer to them.
- **Resuming generators in JIT code (2058411, 2062253, August 2026).** An earlier audit had read only the optimization passes around it (2073268). Read now: `emit_Resume`, `emitGeneratorResumePrologueBody`, `visitGeneratorResume`, `buildPrologueResumeDispatch`, `build_AfterYield`, `buildSuspend`, GeneratorResumeAnalysis, the entry trampolines, tracing of the resume arguments, bailouts and exceptions in the middle of a resume. Two things were checked in particular. Nothing can bail out between clearing the stack storage and clearing the resume flag. The Baseline caller traces the pushed formals as part of its own frame, but an Ion callee can't leave stale values there, because formals of generators are always aliased and only sync generators are resumed through `JSOp::Resume`.
- **Known environments and constant bindings baked into Warp code (2091780, November 2026).** Only `GuardSpecificFunction` and `LoadObject` make a callee known, `GuardFunctionScript` doesn't; immutable slots are written once; loops make new environments.
- **Async modules in Warp (1996189), variants of `CanSkipAwait` (2094553 part 3):** diffs read.
- **Live registers around ABI calls (2106746), fallible object unboxing on x64 (2105105 part 5):** diffs read.
- **Wasm:** forwarding of struct loads (2029617), return calls to other instances (2079812), near labels, the context register on arm64, WasmPI.cpp in full.
- **Xray stubs for typed arrays (fork, 5b866887dc74).**

## Tests

Each script prints one hash per seed, which must not depend on the compiler, the tier or the GC zeal.

- `/home/at/tmp/secaudit8/work/js-jit-wasm/xinst/x.js SEED COUNT JSPI(0|1)`: three linked wasm modules with return calls between instances, multiple results, GC references, exceptions, JS imports that GC, and optionally JSPI. `batch.py FIRST LAST` compares the compilers. `xdbg.js` and `batch2.py` do the same with debug code and Debugger hooks.
- `/home/at/tmp/secaudit8/work/js-jit-wasm/gen/g.js SEED COUNT [dump]`: random generators, async functions and async generators. `batch.py FIRST LAST STEP opt|dbg` compares the interpreter with Baseline and Ion.

- `mid.js` next to it forces bailouts all through resumed generators: `timeout 60 /home/at/tmp/secaudit8/bin/js-dbg --fast-warmup --ion-warmup-threshold=15 --no-threads mid.js`. `g.js SEED COUNT bail` does the same with random programs.

No difference was found. How far each comparison got (the machine was overloaded, so all four batches were stopped before their end; a run that timed out counts as no result, and the number of those isn't known for stopped batches):

| Script | Seeds | Compared |
|---|---|---|
| x.js | 1 to 25, 100 to about 118 | wasm baseline, optimizing and tiering in js-opt; from 100 on also js-dbg with GC zeal |
| xdbg.js | 100, 101, 103, 1000 to about 1004 | debug code with and without hooks; many runs timed out |
| g.js | 1 to about 1820 | interpreter, Baseline, Ion, Ion with GC zeal 14, in js-opt |
| g.js | 5001 to about 5280 | Ion in js-dbg, with and without GC zeal |
| g.js with `bail` | 20001 to 20300 | interpreter and Ion with forced bailouts, in js-opt |
| mid.js | 39 bailout positions | 440 bailouts in the middle of a resume, all with the right result |

`gen/inion.js` shows that these flags do reach Ion: 388 of 400 generator resumes and 384 of 400 awaits ran in Ion code.

## Not examined

- JIT parts of 2098311 (constant pool), 2084476 (hardware shadow stacks) and the rest of UnrollLoops.cpp; commit messages only for d3e2bfcac56b, feee9a64ebce, a743c3934b45, da0014b01a13, 1ff608a75157, d0aaee934d6a.
- New JIT code that no audit names and that I didn't read: modular BigInt multiplication (2093266), ANDN fusion (2095585), context register for JSContext fields (2098850), pre-barriers out of line (2086289), the Ion OSR entry (2096624).
- Nothing was run on ARM64, x86 or Windows; those parts were only read.

## Every bug of the group

| Bug | What | Result | Depth |
|---|---|---|---|
| 1968423 | upper half of i32 stack results | complete, no variants found | all writers and readers of i32 stack slots read |
| 1970545 | `MWasmNullConstant::congruentTo` used a mutable ref type | complete, no variants found | fix and current MIR-wasm congruence code read |
| 2009237 | Spectre defaults in the shell | not security | read only the diff |
| 2009901 | intgemm bounds checks ignored the item size | complete, no variants found | read only the diff; an earlier audit read more |
| 2012608 | arguments not rooted while `this` is created | complete, no variants found | all argument pushing paths and `CreateThisFromIC*` read |
| 2013165 | call.bind optimization and wasm functions | complete, no variants found | users of `callable` read |
| 2013543 | block-level dominance inside one block | complete, no variants found | every `dominates` in jit/ read |
| 2013583 | ICScripts not marked active when stubs are cloned | complete, no variants found | every ICScript field of CacheIROps.yaml |
| 2013584 | unwrapped WasmModuleObject not rooted | complete, no variants found | every unwrap in wasm/ |
| 2013588 | debug environments of popped wasm frames | complete, no variants found | read only the diff; the rest belongs to another group |
| 2013616, 2013739 | interior pointers of moved GC objects | complete, no variants found | WasmGcObject.cpp, `updateFrameForMovingGC` read |
| 2013617 | internal types in JSPI signatures | complete, no variants found | WasmPI.cpp read in full |
| 2013619 | stack maps for traps in debug code | complete, no variants found | rewritten since; current code read |
| 2013741 | barriers in bulk array and table operations | complete, no variants found | Baseline, Ion and every instance function for arrays and tables read |
| 2013762 | movable table loads | complete, no variants found | every movable node with a load or empty alias set in MIR-wasm.h |
| 2013996 | unaligned read | not security | read only the diff |
| 2014365 | SubarrayReplacer | complete, no variants found | fix and current code read |
| 2016269, 2018777, 2018895, 2019806, 2019813, 2019815 | assertions, null crashes, prefs | not security | read only the diffs |
