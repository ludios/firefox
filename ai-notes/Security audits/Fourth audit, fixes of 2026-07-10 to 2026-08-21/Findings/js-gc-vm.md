# js-gc-vm

Tree: /home/at/tmp/secaudit4-src (15afc8cb2a25).

## Findings

### 1. Debugger reads references from the stack of a dead wasm continuation (use-after-free)

- Rating: CONFIRMED (reproduced in js-dbg and js-opt).
- Severity guess: moderate, like 2056781 itself. The page decides what is on the stack, but a Debugger must hold a `Debugger.Environment` of the suspended frame, so it needs the developer tools or other privileged code.
- Original fix: bug 2056781, 1759ded1339c "Refactor interaction between debugger and continuations": purges `liveEnvs`/`missingEnvs` when a suspended continuation is finalized.
- Variant: `DebugFrame::getLocal` (js/src/wasm/WasmDebugFrame.cpp), called from `DebugEnvironmentProxyHandler::handleUnaliasedAccess` (js/src/vm/EnvironmentObject.cpp:2015):

      case jit::MIRType::WasmAnyRef:
        vp.set(((AnyRef*)dataPtr)->toJSValue());

  No read barrier, and the entry in `liveEnvs` is only removed in the finalizer of the ContObject, not when the ContObject is found to be dead.
- Path: a page calls a `WebAssembly.promising` export with an externref; the debugger takes `frame.environment` in it; the function suspends on a promise that never settles; the page drops everything that reaches the ContObject. The references on that stack are only traced from `ContObject::trace`, so they stay unmarked in the next GC. A `getVariable` between two GC slices, either in the Mark state (missing barrier) or in the Sweep state (the object is already dead), returns the unmarked object; `wrapDebuggeeValue` makes a `Debugger.Object` for it, and after the GC the `Debugger.Object` points to freed memory.
- Reproducer: /home/at/tmp/secaudit4/work/js-gc-vm/env3.js (Mark) and `env5.js env Sweep`. The `Debugger.Object` of `{marker: 42}` has class "Object" before the GC, and class "Array" with the properties of `Array.prototype` after it, in both builds: the cell was freed and used again.
- Refutation tried: every accessor of `Debugger.Frame` that reads the stack (js/src/debugger/Frame.cpp: `environment`, `script`, `callee`, `older`, `offset`, `type`, `this`, `arguments`, `eval`) first calls `ensureOnStack` or `ensureOnStackOrSuspendedGenerator`, which throw for suspended wasm frames, so only an environment taken before the suspension works. A continuation that is still reachable is safe. In the Finalize state the entry is gone.
- Upstream: origin/main (e98bc733c15b) has the same code.
- Fix: give `ContStack` a weak pointer to its `ContObject` (it has none), and let `handleUnaliasedAccess` look at it before it reads a local of a frame on a suspended stack: if the ContObject is about to be finalized, return `ACCESS_LOST`; otherwise run its read barrier (`JS::ExposeObjectToActiveJS`), which marks everything on that stack. That covers marking, sweeping and gray objects at once. A barrier on the value in `getLocal` alone covers only marking and gray objects. Refusing all reads of suspended stacks would be simpler, but js/src/jit-test/tests/wasm/js-promise-integration/debug-stale-cont-env.js expects `getVariable` to work while the continuation is suspended.

### 2. Stale `liveEnvs` entry when the Debugger.Frame was already terminated (incomplete fix of 2056781)

- Rating: CONFIRMED (reproduced in js-dbg and js-opt).
- Severity guess: moderate as the original; a little harder to reach, because it needs two Debuggers on one global.
- Original fix: as in 1.
- Variant: `DebugAPI::onLeaveWasmCont` (js/src/debugger/Debugger.cpp:2684):

      // Nothing terminated means nothing to purge.
      if (terminatedFrames > 0) {
        DebugEnvironments::onDiscardWasmCont(...)

  The comment is wrong: `Debugger::removeDebuggeeGlobal` (from `removeDebuggee`, or when a Debugger dies) also terminates the frames and takes them out of `dbg->frames`. `liveEnvs` is only cleared if no other Debugger observes the realm (`Realm::unsetIsDebuggee`).
- Path: Debuggers A and B observe the global; A takes `frame.environment` of a wasm frame that then suspends; `A.removeDebuggee(g)`; `A.addDebuggee(g)`; the continuation is collected, nothing is terminated, nothing is purged, the stack is freed; `getVariable` on the saved environment reads through the dangling frame pointer.
- Reproducer: `/home/at/tmp/secaudit4/work/js-gc-vm/env1.js two` prints `after 4369` (0x1111, a local of the next continuation on the same stack). With `one` or `plain` it prints the "optimized out" object, as it should.
- Upstream: origin/main has it.
- Fix: call `onDiscardWasmCont` without the condition (it returns early for realms without `debugEnvs`).

## Weak leads

- `WasmStructObject::sizeOfExcludingThis` (js/src/wasm/WasmGcObject.cpp) calls `IsGCPointerBufferAlloc(oolPointer)` without a null check; after an OOM in `createStructOOL` a tenured, unreachable struct has a null out-of-line pointer until it is swept, so a memory report in that window might dereference null. Not verified; at most a null dereference.
- `UncompressedSourceCache` (js/src/vm/HelperThreads.cpp, vm/JSScript.cpp) is keyed by the address of the source data and purged at the start of a GC. `JS::GetScriptSourceText` (js/src/frontend/Stencil.cpp, used by dom/script/SharedScriptCache.cpp) can add chunks for the source of a stencil that no ScriptSourceObject keeps alive, so a source that is freed outside a GC could leave a stale chunk for another source at the same address. Only text of the wrong script; no path found that a page controls.
- `DebuggerFrame::isSuspendedWasmFrame` (js/src/debugger/Frame.cpp:1304) asks `canResume()` of the frame's own stack, which is false for the inner stacks of a suspended chain, so `terminated` would be true for a frame that can still be resumed. Only with `javascript.options.wasm_stack_switching` (off by default), and only wrong information for the debugger; read, not reproduced (baseline code, which debugging needs, has no stack switching instructions, so it takes a second module that isn't debugged).

## Not security: async generator hangs after `return()` with a broken promise

`AsyncGeneratorAwaitReturn` (js/src/vm/AsyncIteration.cpp) sets the state `DrainingQueue_AwaitingReturn` before it calls `InternalAsyncGeneratorAwait`. If that throws (the `constructor` getter of the promise throws), nothing sets the state back to `DrainingQueue`, so the check `if (generator->isDrainingQueue_AwaitingReturn()) return true;` after `AsyncGeneratorCompleteStepThrow` always returns there, the queue isn't drained, and the generator never becomes completed. Each later `next()`, `return()` or `throw()` gives a promise that is never settled. Reproduced in both shells: /home/at/tmp/secaudit4/work/js-gc-vm/ag3.js prints `next after a failed return: pending`; it should be `{"done":true}`, as after a `return()` that works. Upstream has the same file. Fix: call `generator->setDrainingQueue()` at the start of the failure branch.

## Bugs of the group

"Read" means that I read the fix and the present code around it, and looked for other places of the same kind; "tested" that I also ran something for it in js-dbg and js-opt.

| Bug | What it was | Result |
|---|---|---|
| 1852218, 2064330 | JIT hints: the oldest hint was removed before the new one was added | complete, no variants found (read; bytecode offsets of another script with the same key are only compared, never used as an index) |
| 1957086 | overflow in the range of the wasm code section | complete, no variants found (read) |
| 2013551 | range check of the storeBufferScaling GC parameter | not security (only the shell and prefs set it; read only the diff) |
| 2013599 | module environment without the binding | not security (reachable only with shell testing functions; read) |
| 2013619 | no stack map for wasm traps in debug code | complete, no variants found (read; upstream has since added the other trap sites in 2055525, 2067169, 2067174 and 2083306, and debug builds assert that each trap site has a stack map) |
| 2013739 | WasmArrayObject::obj_moved | complete, no variants found (read, also all other moving hooks in js, dom and xpconnect) |
| 2013741 | array.fill without pre-barrier | complete, no variants found (read) |
| 2014365 | nursery forwarding | complete, no variants found (read) |
| 2015084 | race on BufferAllocPolicy::nurseryOwned | complete, no variants found (read) |
| 2017622 | symbol weak map keys during gray marking | complete, no variants found (read; the design was replaced by 2075296; symbols passed between zones in some 35 ways, also with gczeal: work/js-gc-vm/sym1.js) |
| 2018592 | uninitialized memory in ArrayBuffer transfer | complete, no variants found (read) |
| 2043047 | shell function that compiles wasm in another process | not security (shell only) |
| 2045435 | wasm instances of a realm read during sweeping | complete, but 1 is the same kind of mistake (read) |
| 2049421 | import name "*namespace*" taken for the internal marker | complete, no variants found (read and tested, with the names `*default*`, `*source*`, `*all-but-default*`, `.this`, integers and the empty string, in imports, exports, re-exports and JSON modules: work/js-gc-vm/mod1.js) |
| 2053150 | `Debugger::frames` looked up from parallel marking threads | complete, no variants found (read) |
| 2053337 | atom references of symbols | complete, no variants found (read; design replaced by 2075296) |
| 2053670 | race on ScriptSource data, new readers/writer lock | complete, no variants found (read all users of DataReader and DataWriter) |
| 2053688 | transplant of a remote window proxy | complete, no variants found (read) |
| 2055676 | `Debugger.onNewPromise` settles the promise | complete, no variants found (the hook no longer exists; read Promise.cpp in large part, AsyncIteration.cpp, AsyncFunction.cpp and the JSPI built-ins for `then` getters in the same place; tested) |
| 2056781 | debugger and wasm continuations | variant: see 1 and 2 |
| 2057457 | references of weakly held atoms lost | complete, no variants found (read) |
| 2057794 | relocation of clone data in arrays | complete, no variants found (read; the commit only adds assertions) |
| 2058626 | structured clone of an invalid state | complete, no variants found (read the whole reader; an invalid regular expression was tested) |
| 2059130 | JSPI and `Debugger.onNewPromise` | complete, no variants found (the hook no longer exists) |
| 2059709 | wasm compiled from shared memory | complete, no variants found (read, also typed array join, WebGPU, TextEncoder, ImageDecoder and VideoFrame) |
| 2061300 | ProxyObject::renew without pre-barrier | complete, no variants found (read) |
| 2061316 | one-past-the-end pointer into a neighbouring chunk | complete, no variants found (read) |
| 2061320 | uninitialized memory after OOM | complete, no variants found (read) |
| 2061775 | symbols and weak maps | complete, no variants found (read) |
| 2064792 | uint16_t count in XPCNativeSet | complete, no variants found (read) |

## Fork commits read and judged correct

811bb17ae00a, 3645bfe902f3, eb4243060198, 658fb86b2afa, e4eb3e46a925, d94e71d2c725, f4124ef6d06b, ad3a18de2f83, df9e34074e03, 425cd120bda5, 0516af69a3ea, a0f05f821991, 6e6bffc5829f, 3015918bb4f4, f36b8271d34f, 2539491ff294 (only the diffs of BindingUtils.h and Codegen.py). Not read: 9ef7d38d79cf and e0c224397bed (reviewed in an earlier audit), 9c9f0c149bb6.

Not analysed (Xray and CacheIR stubs, which belong to other groups or were reviewed before): 4bea0bebcfe3, fd188bad16c9, d4f9651e5893, faca2c0720f5, 01a0e5bb67d0, 5b866887dc74, 0c5e625a647c, 1d591c86645d, 874da8224fa2, 63836ea1f966, 81df9af915fa, cb9a6051db79.

## What wasn't done

- No browser was started; everything was tested in the JS shells only, so 1 and 2 weren't tried through the developer tools.
- No runs with simulated OOM: the fixes for uninitialized memory after OOM (2018592, 2061320) and their siblings were only read.
- No thread sanitizer build: the data races (2015084, 2053150, 2053670) were only read.
