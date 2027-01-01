# js-jit: variant analysis

File and line references are for `/home/at/tmp/secaudit7-src` (b7849d4f0b61). Reproducers are in `/home/at/tmp/secaudit7/work/js-jit/`.

One finding, one weak lead. Nothing in the optimizer, the fuses, the baseline queue, the trial inlining or the raw value arrays.

## 1. A failed Ion bailout leaves pointers to freed RematerializedFrames in DebugEnvironments

- **Rating: CONFIRMED**, reproduced in `js-dbg`, in `js-opt` and in the browser with the real DevTools (`ff/firefox`, and `ffasan/firefox` with a heap-use-after-free report). The reproductions read freed memory; that the same code also writes it is from reading.
- **Severity guess: moderate.** A use after free in the content process, but only while a debugger examines the page's frames (DevTools' Debugger panel, or another client of the Debugger API). Upstream rated the original bug sec-low for the same reason. The original needed an out-of-memory failure; this one needs only a full stack, which a page can arrange.
- **Who triggers it:** [WEB] page content, while the user has DevTools' Debugger open on that page. The page can bring its own `debugger` statements, so the user only has to resume. All platforms with Ion.
- **Original fix:** bug 2029068, f93315eb8bdf "Make replaceFrameGuts infallible to reduce state space that needs reasoning about". It covers the step that moves the debugger's state from a RematerializedFrame to the new Baseline frame. It doesn't cover the path on which there is no new Baseline frame because the bailout itself failed.

### The mistake

`JitActivation::removeRematerializedFramesFromDebugger` (`js/src/vm/JitActivation.cpp:182`) runs when a bailout failed, and frees the frames:

	for (uint32_t i = 0; i < p->value().length(); i++) {
	  DebugAPI::handleUnrecoverableIonBailoutError(cx, p->value()[i].get());
	}
	rematerializedFrames_->remove(p);

`DebugAPI::handleUnrecoverableIonBailoutError` (`js/src/debugger/Debugger.cpp:6936`) only calls `Debugger::terminateDebuggerFrames(cx, frame)`. That ends the `Debugger.Frame` objects. Nothing tells `DebugEnvironments`, whose `liveEnvs` (values) and `missingEnvs` (keys) hold an `AbstractFramePtr` to the frame. Every normal way out of a frame does that through `DebugEnvironments::onPopCall` and its siblings, or `DebugEnvironments::forwardLiveFrame` after a successful bailout.

### Path

1. The page runs a function `f` in Ion. `f` has many locals, so its Baseline frame is much bigger than its Ion frame. The page calls it when the stack is nearly full.
2. A callback below `f` pauses twice while the same frame of `f` is on the stack, e.g. a breakpoint hit twice in a reviver of `JSON.parse` (or in a comparator of `sort`). At the first pause DevTools reads the newest frame's environment, then walks the stack, which gives `f` a RematerializedFrame. At the second pause the newest frame's environment is read again, and `DebugEnvironments::updateLiveEnvironments` now enters `f` into `liveEnvs`. (With one pause `f` isn't entered, because DevTools reads the environment before it walks the stack. A debugger that walks first needs only one pause.) If `f` has no environment object and the debugger reads `f`'s own environment, an entry goes into `missingEnvs` too.
3. The debugger resumes. The return into `f` bails out, because its Ion code was invalidated. `BailoutIonToBaseline` fails its check for over-recursion, because the Baseline frames don't fit. The scope exit at `js/src/jit/BaselineBailouts.cpp:1596` frees the RematerializedFrames. (A second scope exit, in `FinishBailoutToBaseline` at `:1896`, does the same if it runs out of memory.)
4. The page catches the "too much recursion" error and continues.
5. The debugger looks at the scope again: through the environment object that it still has, or through the scope of a closure made in `f`, at any later pause. `DebugEnvironmentProxyHandler::handleUnaliasedAccess` (`js/src/vm/EnvironmentObject.cpp:1755`) finds the entry in `liveEnvs` and uses `maybeLiveEnv->frame().unaliasedLocal(i)`, `unaliasedFormal(i)` or `argsObj()`. GET reads a Value out of the freed frame, and SET (an assignment in the console or in the Scopes panel) writes one.

### Reproducers

All stop at the first bad access; they do nothing else.

- `remat-recursion.js`: `timeout 20 bin/js-opt --fast-warmup remat-recursion.js` (also `js-dbg`). No simulated failure.
- `remat-closure.js`: same flags, both builds. The debugger keeps nothing; it walks the stack, reads the newest frame's `environment`, and later reads the scope of a closure.
- `remat-devtools.js [PAUSES]`: same flags, both builds. The debugger works in DevTools' order. With 1 pause `x` is reported as optimized out, with 2 (the default) the shell crashes.
- `remat-oom.js`: `bin/js-dbg --no-threads --fast-warmup remat-oom.js`. Uses `oomAtAllocation`.

Result: SIGSEGV in `RematerializedFrame::unaliasedLocal` (`RematerializedFrame.h:187`), called by `handleUnaliasedAccess` (`EnvironmentObject.cpp:1808`), `getMaybeSentinelValue`, `DebuggerEnvironment::getVariable` (`Environment.cpp:595`). The instruction is `mov 0x48(%rcx),%rax` with rcx = 0xe5e5e5e5e5e5e5e5, jemalloc's poison for freed memory.

Browser: `dt/page.html` and `dt/t.py` (ports 31000 and 31001), run as

	timeout 130 python3 -I dt/t.py /home/at/tmp/secaudit7/ff/firefox 95 100,12

`t.py` opens the Debugger panel and only does what a user does: it resumes at each pause and lets the panel show the scopes. `100,12` is the stack in kB that is left for DevTools, and the number of inlined functions. `f` and the 12 functions inlined into it have 2500 locals each, so the Baseline frames need about 260 kB more than the Ion frame. The page finds the right depth by trying. Output (`dt/out-ff.txt`): both pauses, "too much recursion", the pause in the closure, then the content process is gone.

The ASan build gives the same with `dt/t.py ffasan/firefox 420 120,12` (report in `dt/asan.txt`): heap-use-after-free, read of 8 bytes, 88 bytes inside a freed region of 20104 bytes, in `handleUnaliasedAccess` called by `DebuggerEnvironment::getVariable`. Freed by `js_delete<RematerializedFrame>` in `JitActivation::removeRematerializedFramesFromDebugger` (`JitActivation.cpp:194`), called by the scope exit at `BaselineBailouts.cpp:1596` in `BailoutIonToBaseline`, called by `InvalidationBailout`.

One run each in `ff` and `ffasan` with these parameters, and both crashed. Earlier runs with other parameters didn't crash, for reasons that are understood: `f` was still in Baseline (Ion's warm-up threshold grows with the number of locals), or there was only one pause.

### Attempts to refute it

- `Debugger::terminateDebuggerFrames` doesn't touch `DebugEnvironments`; read completely.
- The frame that is unwound after the failure doesn't reach `DebugEnvironments::onPopCall` either: the exception handler starts at the caller, since the bailout had already replaced the exit frame.
- The maps are cleared when the realm stops being a debuggee (`onRealmUnsetIsDebuggee`), which doesn't happen here.
- The other callers that drop RematerializedFrames (`OnLeaveIonFrame` in `js/src/jit/JitFrames.cpp:258`, `removeRematerializedFrame` at `:869`) are fine: without a bailout they get there only if the realm or the frame isn't a debuggee.
- Not in an earlier report. Related, but another path: secaudit4's js-gc-vm finding 2 (frames on discarded wasm continuations), whose fix `onDiscardWasmCont` is the model for this one.
- Upstream `origin/main` at 249bbe33a9a0 has the same code.

### Fix

Add a function to `DebugEnvironments` that removes the entries of one frame, and call it from `DebugAPI::handleUnrecoverableIonBailoutError` after `terminateDebuggerFrames`:

	/* static */
	void DebugEnvironments::onFrameLost(JSContext* cx, AbstractFramePtr frame) {
	  DebugEnvironments* envs = cx->realm()->debugEnvs();
	  if (!envs) {
	    return;
	  }
	  for (auto iter = envs->missingEnvs.modIter(); !iter.done(); iter.next()) {
	    if (iter.get().key().frame() == frame) {
	      iter.remove();
	    }
	  }
	  for (auto iter = envs->liveEnvs.modIter(); !iter.done(); iter.next()) {
	    if (iter.get().value().frame() == frame) {
	      iter.remove();
	    }
	  }
	}

No allocation, so it can't fail. Without an entry and without a snapshot, `handleUnaliasedAccess` reports the variables as optimized out, which is right for a lost frame. The sketch isn't compiled. `remat-recursion.js` and `remat-closure.js` can become jit-tests.

### Ordinary bug next to it

`updateLiveEnvironments` skips Ion frames that have no RematerializedFrame yet, but still marks the newer frame `prevUpToDate`. So when DevTools has read an environment before it walks the stack, variables of older Ion frames can show as "optimized out" in the scope of a closure, although the frame is alive. Not security.

## Weak lead (hardening only)

- ObjectFuse dependencies of a discarded inlined callee: if an inlined callee's snapshot is dropped with `AbortReason::Disable` after its ICs added ObjectFuse dependencies (`js/src/jit/WarpOracle.cpp`), the raw `ObjectFuse*` stay in the tracker although nothing traces their owner any more. Same shape as 2027993. As read it isn't a use after free: `replaceNurseryAndAllocSitePointers` does the read barriers, and later GCs cancel the off-thread compilation. Only reachable on x86-32, through `JSOp::GetElemSuper`. Fix: drop a callee's dependencies together with its snapshot.

## Every bug in the group

"Read" means that I read the fix and the code around it; where I searched for siblings, the phrase says which.

| Bug | What it was | Result |
|---|---|---|
| 1885779 | BigInt from a structured clone not canonical | complete, no variants found |
| 2009608 | HashTable move-assigned to an entry that isn't live | complete, no variants found (swap, resize, rehash in place, new probing in C++ and jitcode) |
| 2009901 | intgemm bounds check ignored the element size | complete, no variants found (all intrinsics; privileged code only) |
| 2010940 | FinalizationQueueObject cleared too late | complete, no variants found (with the later change 2088661) |
| 2010943 | INT64_INT32_STACK allocations | complete, no variants found (encoding and redefinition of IntPtr and Int64; x86-32 by reading only) |
| 2011069 | gray bits invalidated while background sweeping changes the arena lists | complete, no variants found: the function no longer walks arenas; the other walks (cell iterators, atom bitmaps, verifier) wait, skip finished zones or run before the atoms zone is queued |
| 2012018 | SuppressDeletedProperty could run code | complete, no variants found |
| 2012608 | `this` created before the arguments were pushed | complete, no variants found (all call and construct paths of BaselineCacheIRCompiler) |
| 2013583 | ICScript lifetime in trial inlining | complete, no variants found |
| 2014067 | stubs left linked after trial inlining was aborted | complete, no variants found |
| 2020906 | pattern matching in FoldTests | complete, no variants found (SEEN) |
| 2021274 | Object.keys order in differential testing | not security |
| 2021627 | congruentTo of MWasmLoadField | complete, no variants found (congruentTo of every MIR op, types after GVN) |
| 2022051 | array.copy data pointers | complete, no variants found (null dereference only) |
| 2023024 | fuses for reserved slots | complete, no variants found |
| 2023384 | missing phiBlock check in BlockIsSingleTest | complete, no variants found (SEEN) |
| 2024905 | decorators with computed properties | not examined in depth, because decorators are off at compile time |
| 2024915 | invariants of the baseline queue | complete, no variants found |
| 2024916 | arguments array over nursery elements | complete, no variants found (fallback stubs, VM calls, and the users of dense elements in Array.cpp, JSON.cpp, TypedArrayObject-inl.h and Stack-inl.h) |
| 2024919 | alias sets in MIR.h and MIROps.yaml | complete, no variants found (SEEN) |
| 2025025 | full baseline queue | complete, no variants found |
| 2027272 | stale proto chain length after an interrupt | complete, no variants found (pages can't run code in the interrupt callback) |
| 2027983 | script size in the shell's baselineCompile | complete, no variants found (narrow fields in `jit/*.h` listed; only the new ones read) |
| 2027993 | fuse dependencies in WarpOracle | complete; weak lead above (SEEN) |
| 2029065 | OptimizeIteratorIndices and new blocks | complete, no variants found |
| 2029066 | sinking of live instructions | complete, no variants found: the pass was removed, and the removal relanded as a6b5b01369f2 (SEEN) |
| 2029068 | replaceFrameGuts could fail | variant: see 1 |
| 2029292 | optimized-out magic values leave a frame | complete, no variants found beyond the known 6D1 (SEEN) |

## Also read, no problem

Register allocator change 2103113, MIROps.yaml conversions 2104327 to 2104331, indexed-property fuses 2084986, cancelling Ion tasks 2095475, safepoints for calls 2106746, Object as the highest Value tag 2105105, number tag test 2104594, hash probing 2090829, all of ScalarReplacement.cpp, part of UnrollLoops.cpp.

Differential shell tests: `diff/iter.js` (for-in and Object.keys with mutations) and `diff/scalar.js` (scalar replacement, phis, arguments, rest, subarray, integer and BigInt arithmetic), run by `zsh diff/run.sh` and `zsh diff/run2.sh`. Output equal to the interpreter's with the default settings, `--ion-eager`, `--fast-warmup`, `--ion-check-range-analysis`, `--ion-regalloc=simple` and, in js-dbg, GC zeal 7. With zeal 14 both tests ran out of time after 10 and 30 equal lines. js-opt ignores GC zeal. `diff/loops.py` with `loops.sh` (random JS loops, 24 seeds of 60 functions, interpreter against three Ion configurations) and `diff/wloops.py` with `wloops.sh` (random wasm loops for UnrollLoops, 75 seeds of 60 functions, wasm's baseline compiler against Ion in both shells) found no difference. These are small tests, not a fuzzing campaign.

## Not done

- Nothing was run on x86-32, ARM, ARM64, LoongArch or RISC-V: there are only x86-64 shells. Their code was read only where a fix touches it.
- UnrollLoops.cpp is read only partly; the random wasm loops above are all that covers the rest.
- The bytecode emitter for decorators, which is off at compile time.
