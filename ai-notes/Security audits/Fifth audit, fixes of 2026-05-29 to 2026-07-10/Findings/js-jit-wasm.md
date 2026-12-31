# js-jit-wasm

Status: done. Two findings, neither with memory corruption that I could show; the fixes of the group's memory safety bugs held up. File and line references are for `/home/at/tmp/secaudit4-src`. Tests ran on x86-64 only; other architectures were compared by reading.

## Finding 1: exit from a for-in loop through a `finally` block leaves the for-in try note active with a wrong stack (content process crash with the console open)

- **Rating:** CONFIRMED (reproduced in js-dbg, js-opt, and in the opt browser through the console's eager evaluation).
- **Severity guess:** low. Type confusion of a `Value` in the exception handler, but the confused value is always one that the emitter pushed itself (int32 continuation index, `null` or `false`), so on 64-bit the resulting pointer is non-canonical and on 32-bit it is a small integer: a crash and not a controlled access. It needs the Debugger to throw or terminate at an op that otherwise can't throw.
- **Who:** [WEB] with the user typing an expression in the web console that calls a function of the page (eager evaluation, on by default); otherwise anything that uses a Debugger `onStep` hook that returns a resumption value. All platforms, interpreter and baseline interpreter/baseline.
- **Original fix:** bug 2044831 (03c20671fe9c), wrong try-note ranges for for-of loops. That code was since rewritten (bug 2066996, 1675a0b38e4f), which moved the closing code of for-of behind the loop but deliberately left for-in as it was.
- **Where:** `js/src/frontend/BytecodeControlStructures.cpp`, `NonLocalExitControl::emitNonLocalJump`, line 372:

      case StatementKind::ForInLoop:
        ...
        // The iterator and the current value are on the stack. Unlike the
        // for-of case above, we emit the JSOp::EndIter inline because it's a
        // single non-throwing bytecode op, so emitting it in the current
        // try-note region is safe.
        if (!bce_->emit1(JSOp::EndIter)) {

  `EndIter` pops ITER and ITERVAL. The walk then goes on to the enclosing control. If that is a `finally` (`StatementKind::Finally`, line 334), `BytecodeEmitter::emitJumpToFinally` (`BytecodeEmitter.cpp:5244`) emits `Int32 idx`, `Null`, `False`, `Goto`, still inside the range of the loop's `TryNoteKind::ForIn` note. The note is skipped only when the stack is too shallow (`InterpreterTryNoteFilter`: `note->stackDepth <= regs_.stackDepth()`; `BaselineTryNoteFilter` the same), and the three pushes make it deep enough again. The slot where the note expects the iterator then holds the continuation index.
- **Path:** exception or termination at `Null`, `False` or `Goto` -> `ProcessTryNotes` (`vm/Interpreter.cpp`, `case TryNoteKind::ForIn`: `JSObject* obj = &sp[-1].toObject(); CloseIterator(obj);`), `UnwindIteratorsForUncatchableException` in the same file, or in baseline `ProcessTryNotesBaseline` and `CloseLiveIteratorsBaselineForUncatchableException` (`jit/JitFrames.cpp`). `toObject()` on an int32.
- **How the web console gets there:** `devtools/server/actors/webconsole/eval-with-debugger.js`, `makeSideeffectFreeDebugger`: every entered frame gets `frame.onStep = () => { if (shouldCancel()) return null; ... }`, and `shouldCancel` is true at every 100th step once 100 ms have passed. A page function that loops over such an exit is terminated at an op that depends only on the step count.
- **Refutation tried:** no op between `EndIter` and the final jump can throw without the Debugger: `PopLexicalEnv` and the like, `Int32`, `Null`, `False`, `Goto`; the return of derived class constructors (`finishReturn`) jumps to the end of the function; `using` scopes are `Finally` controls themselves, and their disposal code is outside of the note. `work/js-jit-wasm/tn/using.js` runs 20 programs with real throws in those places in three tiers with identical, correct results. Forced returns/throws/terminations at every op of 12 other loop and destructuring programs (`tn/step.js`) crash only for the three programs that leave a for-in through a `finally`.
- **Reproducers:**
  - `cd /home/at/tmp/secaudit5/work/js-jit-wasm/tn && timeout 20 /home/at/tmp/secaudit5/bin/js-dbg --no-ion step1.js throw` (or `null`; no `--fuzzing-safe`, which hides Debugger): `Assertion failure: isObject(), at js/Value.h:1003`; js-opt: SIGSEGV. The program is `L: for (...) { try { for (let k in o) { continue L; } } finally { o.x; } }`.
  - `cd /home/at/tmp/secaudit5/work/js-jit-wasm/dt && timeout 58 python3 run.py`: opens `page.html` in the opt browser, opens the console, evaluates `f()` eagerly up to 60 times; the content process died with signal 11 at the 3rd and the 13th evaluation in two runs.
- **Upstream:** has it too (`origin/main` has the same lines), and had it before the rewrite as well.
- **Fix:** end the note's range where the iterator is closed. Smallest: treat for-in like for-of, i.e. jump to a per-continuation `EndIter` that is emitted after the loop, outside its note. Or keep the inline `EndIter` and record holes: remember the offsets [after `EndIter`, after the final jump] in the loop's control and add several `ForIn` notes that leave out those ranges (as `ForOfIterClose` used to do). Hardening on top: let the four handlers check `isObject() && is<PropertyIteratorObject>()` before they close.

## Finding 2: fix of bug 2049655 is incomplete: after a bailout `subarray(...).fill()` returns the parent array

- **Rating:** CONFIRMED (reproduced in js-dbg and js-opt).
- **Severity guess:** correctness only. I looked for a way to memory unsafety and found none: the wrong value is a valid typed array, and everything after the bailout guards it again.
- **Who:** [WEB], all platforms, no prefs.
- **Original fix:** bug 2049655 (955cb29d63dd): `SubarrayReplacer` didn't replace `MGuardHasAttachedArrayBuffer` properly in chains.
- **Where:** `js/src/jit/ScalarReplacement.cpp`. `SubarrayReplacer::escapes(MGuardHasAttachedArrayBuffer*)` (line 3551) accepts uses by resume points, but `SubarrayReplacer::visitGuardHasAttachedArrayBuffer` (line 3205) does

      auto* newGuard = MGuardHasAttachedArrayBuffer::New(alloc(), subarray()->object());
      ...
      ins->replaceAllUsesWith(newGuard);

  so a resume point that held the guard (whose value is the subarray) now holds a guard of the *parent*. The guard is in a resume point because `WarpCacheIRTranspiler::emitTypedArrayFillResult` (`WarpCacheIRTranspiler.cpp:2618`) does `pushResult(obj)` with `obj` being the guard.
- **Effect:** `x = ta.subarray(5, 10).fill(1)`, then a bailout: `x === ta` (length 10, byteOffset 0) where it should be a new array of length 5 at byteOffset 20.
- **Refutation tried:** a program that uses `x` in optimized code doesn't show it (then the subarray escapes); it needs a path that Warp turned into a bailout, which is ordinary.
- **Reproducer:** `cd /home/at/tmp/secaudit5/work/js-jit-wasm/sr && timeout 20 /home/at/tmp/secaudit5/bin/js-dbg --no-threads fillresume.js` prints `same object as parent: true length: 10 byteOffset: 0`; with `--ion-scalar-replacement=off` or `--no-ion` it prints `false length: 5 byteOffset: 20`.
- **Upstream:** has it too.
- **Fix:** in `visitGuardHasAttachedArrayBuffer`, first point the uses by resume points at `subarray_` (which the replacer recovers on bailout), and only then replace the remaining uses with the new guard. Or let `escapes(MGuardHasAttachedArrayBuffer*)` return true for any use by a resume point.

## Weak leads

- `js/src/jit/shared/IonAssemblerBufferWithConstantPools.h`, `enterNoPool`: `hasSpaceForInsts(maxInst, 0, maxNewDeadlines)` counts the new short-branch deadlines of the region, but the `finishPool(maxInst * InstSize)` that follows asks `hasExpirableShortRangeBranches`, which doesn't. Harmless today: all regions with new deadlines are at most 10 instructions, within the 128 bytes of slack. WEAK, latent (2045482).
- CacheIR stub folding: the deduplication of `RawInt32` stub fields could in principle merge a field with the slot offset that folding rewrites. No stub does it now, and it would hit a `MOZ_RELEASE_ASSERT`. WEAK, latent (2045572).
- `Instance::tableGrow` (`wasm/WasmInstance.cpp`): the DEBUG block calls `table.assertRangeNotNull(oldSize, delta)` even if `oldSize == -1` after a failed grow. Debug builds only, not tested. WEAK.
- Wasm stack switching (pref off): the debugger's `DebugFrame::getLocal` can expose continuation and exception references to privileged JS. [PA], off by default. WEAK (2045489).

## Table

"Tested" means that I also ran programs in the debug shell; the rest is by reading. Scripts are in `/home/at/tmp/secaudit5/work/js-jit-wasm/`.

| Bug | What | Result |
|---|---|---|
| 1992130 | inline wasm array copy into a fixed stack buffer | complete, no variants found (the helper `StableWasmArrayObjectElements` is gone; bulk operations read and tested, `gcfz/gc.js`) |
| 2020308 | `AddIsANonZeroAdditionOf` in `DefinitelyDifferentValue` | complete, no variants found (read) |
| 2026383 | inline memory.copy/fill with custom page sizes, memory64 | complete, no variants found (baseline, Ion and builtins read; tested, `tiny/`) |
| 2041991 | component model decoding lengths | complete, no variants found in the decoders; component adapter and instantiation code not examined, because it is off by default |
| 2042295 | JSPI: dead cross-compartment promise | complete, no variants found (`WasmPI.cpp` read) |
| 2042465 | weak map barrier in JIT code | complete, no variants found (read; WeakRef and FinalizationRegistry have no JIT fast path) |
| 2042724 | intgemm builtins without a memory (`uses_memory`) | complete, no variants found (read) |
| 2042739 | phis left after folding of empty blocks | complete, no variants found (read) |
| 2042757 | 32-bit effective address not canonical | complete, no variants found (read for all architectures; other loong64 int32 operations only partly) |
| 2042767 | JSPI with non-debug frames | complete, no variants found (read) |
| 2042770 | conflicting fixed registers in lowering (wide multiplication) | complete, no variants found (fixed-register lowering of all architectures read; x86-64 tested, `w/mulwide.js`) |
| 2042776 | profiler frame type assertion | not security (assertion; diff read) |
| 2043032 | bounds checks on dropped or empty segments | complete, no variants found (read; tested, `gcfz/gc.js`) |
| 2043034 | dangling resume pc in a continuation | complete, no variants found (read; stack switching is off by default) |
| 2043035 | exported function created in the wrong realm by `Table::getFuncRef` | complete, no variants found (all callers of `getExportedFunction` looked at; there is no bug text, and the fix is about the realm, not about a GC in the middle of an update) |
| 2043271 | heap register stale after the debug stub | complete with the follow-up 4769cdc73085, which is in the tree |
| 2043700 | `AddSlot` with typed arrays on the prototype chain | complete, no variants found (IC attach and megamorphic paths read) |
| 2044606 | `Object.keys` with deleted properties | complete, no variants found (read; tested, `fz/iter.js`) |
| 2044831 | try notes of for-of | variant: see 1 |
| 2045307 | weak map barrier for symbols | complete, no variants found (read) |
| 2045321 | CacheIR stub folding | complete, no variants found (all readers of CacheIR except `CacheIRHealth`/spew read) |
| 2045428 | JSPI: dead promise, second path | complete, no variants found (read) |
| 2045443 | unbalanced `sync()` in the loop of `array.fill` | complete, no variants found (other loops and out-of-line calls of the baseline compiler read; tested with values on the operand stack, `gcfz/gc.js`) |
| 2045482 | short-branch deadlines and constant pools | complete, no variants found (shared buffer, arm, arm64, riscv64 read; loong64 has no pools); one weak lead |
| 2045489 | continuation types that leak to JS | complete, no variants found (read); one weak lead |
| 2045572 | CacheIR stub folding, operand rewriting | complete, no variants found (read); one weak lead |
| 2047689 | no stack map at `ThrowReported` traps | complete with the follow-up 3b5d39bd4f83, which is in the tree; `ThrowSuspendError`, the other trap that wasm can catch, is only used in self-hosted code without try blocks |
| 2049308 | bailout recovery with bad operand counts | complete, no variants found (snapshot and recover readers read; not every `R*::recover`) |
| 2049655 | `SubarrayReplacer` and guards | variant: see 2 |
| 2051015 | 32-bit overflow in the size of the alloc sites | complete, no variants found (other raw allocations in `wasm/` and `jit/` are checked or bounded) |
| 2051854 | 32-bit overflow in stack slot allocation | complete, no variants found (read) |
| 2052207 | `OptimizeIteratorIndices` | complete, no variants found (read; tested, `fz/iter.js`) |
| 2053680 | range analysis with denormals | complete, no variants found (read) |

Fork code read on the way, nothing found: 5b866887dc74 (typed arrays through Xrays) and 9c9f0c149bb6 (DOM list elements without a VM call), the `js/src` parts only; I didn't check that the getters marked `[Pure]` really can't flush or run script.

## How to run the test programs

All in `/home/at/tmp/secaudit5/work/js-jit-wasm/`, with `timeout 20 /home/at/tmp/secaudit5/bin/js-dbg` or `js-opt`:

- `--wasm-compiler=baseline gcfz/gc.js SEED COUNT [ZEAL]`, and the same with `optimizing`: random `array.new*`, `set`, `fill`, `copy`, `init_*`, `*.drop` for all element types against a JS model, with values on the operand stack. About 300,000 operations per compiler, 13,200 of them in js-dbg with GC zeal 2 or 7: no mismatch.
- `--no-ion fz/iter.js SEED COUNT` against `--fast-warmup --ion-check-range-analysis`: for-in, `Object.keys`, for-of, destructuring, try-finally; no difference.
- `--wasm-compiler=baseline w/mulwide.js x SEED 60` against `optimizing`; no difference.
- `tn/using.js`, `tn/step1.js`, `tn/step.js`, `dt/run.py` (finding 1), `sr/fillresume.js` (finding 2).

One early `fz/iter.js` run had a limit of 55 s instead of the 20 s that the brief asks for; it ended within seconds.
