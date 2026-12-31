# js-gc-vm

Two findings, both low severity: 1 is a null-read crash, 2 a wrong result without memory corruption. Neither can be reached by a web page as far as I can tell. Everything else in the group looks complete, to the depth that the table gives. Line numbers are for `/home/at/tmp/secaudit4-src`.

## 1. Bug 2050662 is incomplete: three Debugger.Script methods allocate between delazifying a script and pinning its bytecode

- **Rating:** CONFIRMED in the debug shell (assertion). The effect in a release build comes from reading the code only: `js-opt` has no `gczeal`, so it wasn't reproduced there.
- **Severity guess:** low. [PA] or devtools only: a page can't call `Debugger`. The release effect is a read near null (a crash), not memory corruption. All platforms.
- **Original fix:** bug 2050662, afd67cba9c2a. A shrinking GC could relazify a script while `BytecodeRange` iterated its bytecode. The fix puts a `JSScript::AutoKeepDelazified` into `BytecodeRange` (js/src/vm/BytecodeUtil-inl.h).
- **Variant:** the pin starts only when the range is constructed. In js/src/debugger/Script.cpp, these allocate a GC thing after the script was delazified and before the range exists:
  - `GetPossibleBreakpointsMatcher::match`: line 891 `RootedScript script(cx_, DelazifyScript(cx_, base));`, line 897 `result_.set(NewDenseEmptyArray(cx_));`, range at line 902. Used by `getPossibleBreakpoints` and `getPossibleBreakpointOffsets`.
  - `GetOffsetMetadataMatcher::match`: line 991 `DelazifyScript`, line 1000 `result_.set(NewPlainObject(cx_));`, range at line 1008.
  - `DebuggerScript::CallData::getEffectfulOffsets`: `ensureScript()`, line 1375 `RootedObject result(cx, NewDenseEmptyArray(cx));`, range at line 1379.
- **Path:** a debugger keeps a `Debugger.Script` of a realm that is no longer a debuggee (after `removeAllDebuggees()`), and that compartment isn't entered. It calls one of the methods. `DelazifyScript` compiles the script, the allocation of the result starts a shrinking GC, and the GC relazifies the script, since nothing marks it as in use. `AutoKeepDelazified`'s constructor then asserts `script_->hasBytecode()`. In release, `script->length()` reads through the null `sharedData_`.
- **Reproducer:** `timeout 20 /home/at/tmp/secaudit5/bin/js-dbg /home/at/tmp/secaudit5/work/js-gc-vm/relazify.js getPossibleBreakpoints 1`. The first argument can also be `getPossibleBreakpointOffsets`, `getOffsetMetadata` or `getEffectfulOffsets`; the second is the GC frequency (1, 2 and 3 all fail). Result: `Assertion failure: script_->hasBytecode(), at js/src/vm/JSScript.h:2465`.
- **Tried to refute:** a script is relazified only in a shrinking GC, in a realm that isn't a debuggee, in a compartment that wasn't entered; the reproducer meets all three, but forces the shrinking GCs with `gc(null, "shrinking")` and `gczeal`; I didn't look for a natural trigger. `getOffsetsCoverage` has the same order (lines 1781 and 1798), but needs script counts, and didn't fail. `isInCatchScope`, `lineCount`, `parameterNames`, `source` and `getChildScripts` didn't fail either. `setBreakpoint` wasn't tested: my call throws.
- **Upstream:** `origin/main` has the same order at the same lines.
- **Suggested fix:** create the result object before delazifying, or hold an `AutoKeepDelazified` from `DelazifyScript`/`ensureScript` to the end of each method. The second also covers methods added later.

## 2. Bug 2046893 is incomplete: a transplant still empties WeakRefs in the destination compartment

- **Rating:** CONFIRMED in the shell (debug and opt) and in the opt browser with privileged code.
- **Severity guess:** low; upstream rated the original sec-audit. The effect is a wrong result (`deref()` returns `undefined` although the target is alive), with no memory corruption that I can see. [PA] or system code only. All platforms.
- **Original fix:** bug 2046893, b7a63dea49b7. `NukeCrossCompartmentWrapper` also calls `clearWeakRefTargets`, which is wrong when a wrapper is only being remapped. The fix calls `NukeRemovedCrossCompartmentWrapper` instead. Its commit message names three places: `JS_TransplantObject`, `RemapWrapper` and `Compartment::getOrCreateWrapper`. The diff changes only the last two (as did the first landing, which was backed out).
- **Variant:** js/src/jsapi.cpp, `JS_TransplantObject`, line 691, in the branch where the destination already has a wrapper for the object: `destination->removeWrapper(p);` and then `NukeCrossCompartmentWrapper(cx, newIdentity);`. This clears every WeakRef in the destination compartment that points to the object. `relocateFinalizationObserverTarget`, further down, finds nothing left to move.
- **Path:** code in compartment B holds `new WeakRef(win)` for a window of compartment A. The window navigates to a page in B. `nsGlobalWindowOuter::SetNewDocument` calls `TransplantObjectNukingXrayWaiver`, which calls `JS_TransplantObject`. The WeakRef is now empty, while `win` still works and is still the frame's `contentWindow`. FinalizationRegistry registrations survive.
- **Reproducers** (in `/home/at/tmp/secaudit5/work/js-gc-vm/`):
  - `timeout 20 /home/at/tmp/secaudit5/bin/js-dbg transplant.js`: "destination" prints `after: false`; the controls "source" and "third" print `after: true`.
  - `timeout 60 python3 weakref-chrome.py`: system code with a WeakRef to a non-remote frame that goes from `about:license` to `about:config` gets `undefined`; both controls keep it.
- **Tried to refute:** a web page seems unable to set this up. `new WeakRef` on a window that the page may not access throws (`weakref-web.py`), and I know of no case where a page may access a window in another compartment that later moves into its own. I found no code in browser/, toolkit/, remote/ or devtools/ that depends on it: the only WeakRef to a window that my search found is in TelemetryFeed.sys.mjs, for a browser window.
- **Upstream:** `origin/main` has the same line. The tests added on 2026-10-30 (3524153e107b) don't cover this branch.
- **Suggested fix:** call `NukeRemovedCrossCompartmentWrapper(cx, newIdentity)` at that line, and add the "destination" case to the tests. Not built or tested.

## Weak leads

- `dom/modelcontext/ModelContext.cpp`, `InvokeToolHandler`: the abort algorithm sets `mPromise = nullptr` (line 190), but `ResolvedCallback` and `RejectedCallback` (lines 166 and 172) use `mPromise` without a check, so a tool whose promise settles after the abort crashes on null. Read only, not run. Needs `dom.modelcontext.enabled` and `dom.modelcontext.testing.enabled`, both off by default. Upstream too. Fix: return early if `!mPromise`.
- `dom/streams/ByteStreamHelpers.cpp`, `TransferArrayBuffer`: ignores a null result of `JS::StealArrayBufferContents`. If the copy of an inline or external buffer (such as a WebGPU mapped range) runs out of memory, the detach still works, and the function returns a zero-length buffer with an exception pending, while its callers keep the old byte length. Not memory corruption: `JS::ArrayBufferCopyData` checks the lengths itself and throws. Read only. Upstream too. Fix: return `nullptr` if the steal failed.
- `dom/media/webcodecs/EncodedAudioChunk.cpp`: a transferred buffer is adopted without the padding at the end that `AlignedBuffer` normally adds, and `TakeData` moves it on to the decoder. That would matter only for a decoder in the same process that reads past the end, as ffmpeg may; I believe that audio is normally decoded in another process from a copy with padding, but didn't trace this. Upstream too.

## Tests that found nothing

All in `/home/at/tmp/secaudit5/work/js-gc-vm/`:

- `oom.js`: 25 snippets (generators, modules, promises, BigInt, Temporal, structured clone, buffers, RegExp, iterators, proxies, wrappers, weak collections, Debugger and more) under `oomTest`, both with one failed allocation and with all later ones failing too. Run: `js-dbg oom.js NAME [keep]`; `js-dbg oom.js list` prints the names. No assertion.
- `oom0.js`: the same snippets without `oomTest`, in 6 configurations: semispace nursery alone, with `JS_GC_ZEAL=2,7` and with `7,40`; default nursery with `14,60`, `11,40` and `10,40`. 150 runs, no failure.
- `genret.js`: 24 shapes of async generators with `using`, `await using`, `for await`, `yield*` and `try`/`finally`, comparing the value of `.return(v)`, in 5 JIT configurations, debug and opt. No wrong result.

## Bugs of the group

| Bug | What it was | Result |
|---|---|---|
| 2013993 | prototype shapes in NativeIterator not aligned | complete, no variants found (users in Iteration.h and MacroAssembler.cpp read) |
| 2023026 | CreateBigInt left a BigInt partly initialized | complete, no variants found (fix read; the other callers of `createUninitialized` only listed; `oomTest`) |
| 2029719 | self-hosted XDR options of the shell | not security (shell with `--fuzzing-safe` only) |
| 2042727 | Atomics.wait entered again from an interrupt callback | not security (the upstream fix is in the shell; fork commits e0c224397bed and 9ef7d38d79cf, which handle this in the engine, read, correct) |
| 2042745 | WeakMap::checkAfterMovingGC assumed that nothing stays in the nursery | complete, no variants found (all such tables in js/src/gc, js/src/vm and the browser's side read). The semispace nursery is off by default |
| 2042753 | Debugger.Frame kept a pointer into a destroyed wasm continuation stack | complete for what I read: only the diff. Area left to the fourth audit |
| 2042756 | exception from a Debugger hook in the prolog of an async module | complete, no variants found (Modules.cpp evaluation and async paths read, with fork commits 6e6bffc5829f and 3015918bb4f4) |
| 2042858 | atom longer than MAX_LENGTH from the parser | complete, no variants found (all string and atom builders listed and checked) |
| 2042991 | Debugger onStep handler run from an interrupt | not security (the upstream fix applies only with `--fuzzing-safe`; same two fork commits) |
| 2043275 | stealing a zero-length resizable buffer | complete; see the weak leads for DOM callers. All steal, detach and resize code and the DOM callers of `StealArrayBufferContents` read |
| 2043276 | inner view table swept as if nothing stays in the nursery | complete, no variants found |
| 2043300 | half-made module namespace after OOM | complete, no variants found (both the normal and the deferred namespace are cleared on failure) |
| 2043306 | pending root modules not tracked in the shell | not security (shell only) |
| 2044834 | Debugger frames with live hooks at runtime shutdown | complete for what I read: only the diff |
| 2045126 | DebuggerFrame::terminate called during finalization | complete for what I read: only the diff |
| 2045414 | Promise::Resolve without JS_WrapValue | complete, no variants found (callers read; of the PromiseNativeHandler classes only ModelContext read closely) |
| 2045416 | FinalizationObservers: store buffer entries of relocated cells | complete, no variants found (FinalizationObservers and proxy swap read; other `unbarrieredGet` users skimmed) |
| 2045447 | missing out-of-memory report in Instance::callExport | not security (read only the diff) |
| 2045451 | nursery buffer that touches the next chunk | complete, no variants found (forwarding of slots, elements, typed arrays, wasm arrays and structs read) |
| 2045454 | more RegExp captures than dollar substitution can handle | complete, no variants found (other `getDenseElement` users listed and checked) |
| 2045460 | debugger resumes a wasm continuation early on a pending promise | complete for what I read: only the diff |
| 2045576 | gray marking and atoms | complete, no variants found (all users of `WeakEdgeTraceAction` read) |
| 2045957 | return value slot of a baseline frame on generator return | complete, no variants found (fix read; `genret.js`) |
| 2045958 | return value lost during disposal in `for (await using ... of ...)` | complete, no variants found (fix read; `genret.js`) |
| 2046893 | swapping a proxy emptied its live WeakRefs | variant: see 2 (secvar2-2026-12-26 called it complete) |
| 2046916 | wantBackgroundAllocation read zones that were being destroyed | complete, no variants found (the only other iteration over zones off the main thread is BackgroundDecommitTask, which holds the GC lock, as does adding a zone) |
| 2046917 | weak marking state kept per marker | complete, no variants found (all per-marker fields read) |
| 2046919 | mayHavePointersToDeadCells cleared after a partial semispace collection | complete, no variants found |
| 2046928 | AllowNewWrapper not checked again for the WindowProxy | complete, no variants found (Compartment.cpp wrap and rewrap read; bug text only partly) |
| 2049418 | FinalizationObservers and WeakRef | complete, no variants found (as 2045416) |
| 2049523 | ToJSValue for float didn't canonicalize | complete, no variants found (setDouble and setNumber now always canonicalize; JIT boxing sites in CacheIRCompiler, WasmStubs and MacroAssembler read) |
| 2049714 | CanonicalizeNaN and doubles that aren't canonical (4 parts) | complete, no variants found |
| 2050657 | float values passed to setNumber in XPConnect and telemetry | complete, no variants found |
| 2050662 | script relazified while its bytecode is iterated | variant: see 1 |
| 2050990 | WebGL results made into a Value without canonicalizing | complete, no variants found |
| 2052375 | ReadableStreamTee's mChunk not traced (partly reverts bug 1996693) | complete, no variants found (`JS::Heap` members in dom/ and nearby checked with a script, then by hand) |
