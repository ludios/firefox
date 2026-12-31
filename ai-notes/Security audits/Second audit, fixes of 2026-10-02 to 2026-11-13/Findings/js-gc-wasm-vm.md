# js-gc-wasm-vm

File:line references are for `/home/at/tmp/secvar2-src`. No memory-safety variant was found. Two bugs, both confirmed by reproduction, both low severity. Reproducers are in `/tmp/secvar2/work/js-gc-wasm-vm/`.

## Findings

### 1. A debugger that evaluates while a page's script is interrupted crashes the content process (web console on a busy worker)

- **Rating:** CONFIRMED (reproduced in the browser and in the shell, debug and optimized).
- **Severity guess:** low. It is a release assertion, so a clean crash, not memory corruption. It needs DevTools (or another `Debugger` user). A page can't trigger it alone, but any page with a busy worker makes ordinary use of the console crash the tab.
- **Original fix:** bug 2076890, 5bd03dd80902, release-asserts that interrupt handlers don't run script (natives such as `TypedArrayJoinKernel` assume that nothing changes under them while they poll for interrupts). Bug 2100622 (8fd4a355524f, 1054ef2c2859 and others) extended it to compartments, native calls, cross-compartment wrappers and lazy resolution. Both missed the two callers that run debugger code on purpose; only the shell and xpcshell got `AutoAllowScriptInInterrupt`.
- **Place 1:** `WorkerPrivate::InterruptCallback`, dom/workers/WorkerPrivate.cpp, the block under `if (data->mDebuggerInterruptRequested)`:

      while (debuggerRunnablesPending) {
        ProcessSingleDebuggerRunnable();

- **Place 2:** `HandleInterrupt`, js/src/vm/Runtime.cpp, with `markHandlingInterrupt` still in scope:

      if (!DebugAPI::onSingleStep(cx)) {

- **Path 1:** the console sends a message to a busy worker -> `WorkerPrivate::DispatchDebuggerRunnable` arms the 250 ms `mDebuggerInterruptTimer` -> it sets `mDebuggerInterruptRequested` and requests an interrupt -> `HandleInterrupt` marks the worker global's compartment (`setHandlingInterrupt`) -> `InterruptCallback` -> `ProcessSingleDebuggerRunnable` -> DevTools calls `Debugger.Object.executeInGlobalWithBindings` -> `ExecuteKernel` -> `RunScript` in the marked compartment -> `MOZ_RELEASE_ASSERT(!cx->compartment()->handlingInterrupt())` (js/src/vm/Interpreter.cpp:448).
- **Path 2:** a stepped frame runs a long native -> interrupt -> `DebugAPI::onSingleStep` -> an `onStep` hook that evaluates in the frame -> the same assertion. DevTools' own step hook normally doesn't evaluate at that point, so path 1 is the practical one.
- **Tested:**
  - `timeout 80 python3 wdbg.py eval` (real DevTools commands: `CommandsFactory.forTab`, `scriptCommand.execute("1 + 1", {selectedTargetFront: worker})`): 2 with an idle worker; with the worker in a 4 s loop the tab crashes. The coredump's `DOM Worker` thread is in `ExecuteKernel` <- `EvaluateInEnv` <- `executeInGlobalWithBindingsMethod`, line 448. `wdbg.py none` (no evaluation while busy) doesn't crash.
  - `js-dbg int4.js x` and `js-opt int4.js x` crash; `int4.js ""` (hook without evaluation) passes.
- **Tried to refute:** the check that the current global is the worker's global doesn't help, because that is exactly the marked compartment. `HandleInterrupt` skips marking only for system realms.
- **Upstream too:** yes; all of the code is in the base (878c1c96d855).
- **Fix:** put `js::AutoAllowScriptInInterrupt allowScript(aCx);` around the loop in `InterruptCallback`, and the same around `DebugAPI::onSingleStep(cx)`. This gives back the older behaviour in which a debugger can change state under an interrupted native, which is what 2076890 wanted to end, so it trades the crash for that hazard when DevTools is open. The stricter alternative is to leave the debugger runnables queued unless the interrupt came from a loop head or function entry in script; that needs a new flag from the callers of `CheckForInterrupt`.

### 2. A stub for an Xray returns the old method after a sandbox replaces it, if its key is a unique symbol (fork only)

- **Rating:** CONFIRMED (reproduced in the browser).
- **Severity guess:** very low; wrong result, memory-safe. It needs a sandbox with exclusive expandos in another zone than the page. WebExtension content scripts and user scripts pass `sameZoneAs: contentWindow` and aren't affected for that window.
- **Original fix:** bug 2075296 (per-zone symbol wrappers). A unique symbol now has a different `JS::Symbol*` in each zone, so a key must go through `JS_WrapId` before a lookup in another zone's object. `XrayWrapper.cpp` does that; the fork's stub code doesn't.
- **Place:** `IsXrayExpandoProperty`, js/src/jit/CacheIR.cpp:1599, used at 1712:

      NativeObject* expando = GetXrayExpando(xray);
      return expando && expando->containsPure(id);

  `id` belongs to the caller's zone, but the expando object lives in the page's zone. The function's comment says why the check matters: the guard on the expando's shape doesn't notice a new value.
- **Path:** the sandbox sets `HTMLElement.prototype[sym] = a` through the Xray -> `el[sym]` in a hot function -> `GetPropIRGenerator::tryAttachXrayCrossCompartmentWrapper` finds the property, `containsPure` misses it, and the stub caches `a` -> `HTMLElement.prototype[sym] = b` changes only a slot -> the stub still returns `a`.
- **Tested:** `timeout 60 python3 xray.py`, 3000 reads after the change: 2489 stale with `Symbol('x')` in another zone; 0 stale with `Symbol.for('x')`, with a string, and with every key in the same zone. The binary is `prime` of 2026-12-26 without the 211 commits; the function is the same in the tree.
- **Other use:** line 3948 (`GetName`) has only string ids, so it is right.
- **Upstream too:** no. Upstream caches only getters there; the caching of methods is from 1d591c86645d.
- **Fix:** in `tryAttachXrayCrossCompartmentWrapper`, return `NoAction` if the id is a unique symbol and the holder has an expando; or wrap the id for the expando's zone before `containsPure`.

## Weak leads

- `JSStructuredCloneReader::readSavedFrameHeader` (js/src/vm/StructuredClone.cpp) leaks the reference to the principals if a later field of the header is bad. Only with corrupt clone data; a leak, not a use after free.
- Corrupt clone data with an array key "length" and an object value would run `Object.prototype.valueOf` during a read. It needs a compromised sender, and I found no state that this breaks.

## What I tested beyond reading

- Terminating a busy worker with pending work (WebCodecs flush, fetch, body read, locks, IndexedDB, WebSocket, EventSource, XHR, createImageBitmap, nested worker, BroadcastChannel, MessageChannel, scheduler, OPFS, OffscreenCanvas, stream, FontFace, WebTransport, WebCrypto, WebAssembly streaming, AbortController): the shutdown callbacks run inside the interrupt callback too, but none hit the assertion of finding 1 (`term.py`).
- Array operations with a failure at every allocation, checking length, initialized length and contents after each (`oom1.js`): no failure in the interpreter or with `--baseline-eager`. With `--ion-eager` the test itself runs out of memory, so Ion is untested.
- Symbols crossing zones under several gczeal modes (`sym1.js`, `dbgsym.js`): no assertion.

## Table

"Diff" = read only the diff. "Code" = also read the surrounding and sibling code.

| Bug | What it was | Result |
|---|---|---|
| 1897366 | assertion that debug-mode wasm frames have a stackmap | complete, no variants found (code) |
| 2035899 | wasm bytecode copied from shared memory that can change | complete, no variants found (code) |
| 2035902 | continuations exposed to JS; `isExposable` | complete, no variants found (code) |
| 2046893 | GC tests for an older fix | complete, no variants found (diff; reverted once, relanded) |
| 2052688 | lifetime of trapping code after a tail call; test only | complete, no variants found (diff, and the fix in the tree) |
| 2054721 | test for a use after free that bug 2051882 fixed | complete, no variants found (diff) |
| 2058653 | ephemeron marking before the target's zone was ready | complete, no variants found (code) |
| 2059109 | missing stackmap at baseline `try_table` landing pads; test only | complete, no variants found (code) |
| 2061399 | Ion wasm regression test | complete, no variants found (code) |
| 2063100 | denormals disabled only inside wasm JIT code | not security; every entry, exit, trap, throw and catch path, and the audio code that changes the mode, restores it (code) |
| 2068374 | trapping cross-realm wasm tail call; test only | complete, no variants found (diff, and the fix in the tree) |
| 2068395 | `densifySparseElements` left half-updated on OOM | complete, no variants found (code, `oom1.js`) |
| 2068410 | length updated before initialized length in `ArraySetLength` | complete, no variants found (code, `oom1.js`) |
| 2072422 | instance not traced in continuation frames | complete, no variants found; replaced later by `ContStack::traceFields` (code) |
| 2073266 | return call from an imported function; test only | complete, no variants found (diff, and the fix in the tree) |
| 2075296 | per-zone symbol wrappers | variant: see 2 (parts 1-5 and 7 in the code; parts 6, 8, 9 and 10 only by title and file list) |
| 2075984 | argument checks in integer-GEMM column selection | complete, no variants found (code, all intrinsics) |
| 2076697 | continuation's first call through a fast call site | complete, no variants found (diff) |
| 2076890 | interrupt handlers must not run script | variant: see 1 (code) |
| 2076981 | template data moved into the token | complete, no variants found (diff) |
| 2076982 | wasm frame iteration; backed out by 2080207 | complete: 2079812 removed the return_call trampoline, so the cause is gone (code) |
| 2077075 | marking assertion that doesn't hold | complete, no variants found (code) |
| 2077384 | shell-only allocation metadata builder | not security |
| 2077638 | duplicate keys from DOM proxies in the spread fast path | complete, no variants found; the keyed promise combinators and import attributes also tolerate duplicate keys (code) |
| 2077752 | realm in frame iteration after cross-realm tail calls; backed out by 2080207 | complete: as 2076982 (code) |
| 2077761 | ephemeron edges for key delegates in other zones | complete, no variants found (code) |
| 2078859 | assertion in `StableCellHasher` | complete, no variants found (diff) |
| 2079059 | gray arguments given to the FinalizationRegistry host callback | complete, no variants found; reworked later by 2088661 (code) |
| 2079155 | FinalizationRegistry registered before the unwrap could fail | complete, no variants found (code) |
| 2079156 | prototype lookup for iterator helpers | complete, no variants found (code) |
| 2079466 | symbols in PropMaps not reported to the cycle collector | complete, no variants found (code) |
| 2079689 | WeakRef targets missing from the CC graph | complete, no variants found (code) |
| 2080116 | assertion in the wrong place in module loading | complete, no variants found (diff) |
| 2080207 | back-outs of 2076982, 2077752 and 2068131 | complete: all three stay fixed through 2079812 (code) |
| 2080787 | stale store buffer entry when tenuring strings | complete, no variants found; only for the semispace nursery, off by default (code; reverted once, relanded) |
| 2081540 | key delegate not passed when tracing WeakMaps | complete, no variants found; works with the fork's CC changes (code) |
| 2081544 | another unchecked integer-GEMM argument | complete, no variants found (code) |
| 2081994 | WeakMap entries not all reported by `TraceWeakMaps` | complete, no variants found; works with the fork's CC changes (code) |
| 2082005 | `cx` uninitialized in `FirstSubsumedFrame`'s move constructor | complete, no variants found (all handwritten move constructors in js, mfbt and xpcom headers) |
| 2082083 | non-atomic write to mark bits of weakly held atoms | complete, no variants found (code) |
| 2082101 | off-thread promise tasks registered after shutdown | complete, no variants found (code) |
| 2082186 | wrong calculation of the valid state of gray marking | complete, no variants found (code) |
| 2083073 | assertion that `detach` isn't called in GC or CC | complete, no variants found (diff) |
| 2083095 | column number from clone data not checked | complete, no variants found (whole JS reader and the DOM readers) |
| 2083306 | baseline traps at function entry without a stackmap | complete, no variants found (code; two uses of `wasmTrapOnFailedInstanceCall` in CodeGenerator.cpp only reasoned about) |
| 2085689 | assertion in the shell for a wrapped SavedFrame | complete, no variants found (diff) |
| 2090885 | `.generator` export of a wasm module treated as a module's generator | complete, no variants found (diff) |
