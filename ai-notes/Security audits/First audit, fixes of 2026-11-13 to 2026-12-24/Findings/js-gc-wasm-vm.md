# js-gc-wasm-vm

Code read at HEAD d126de8347ce (branch `prime`). Tests ran on the x86-64 Linux shells `js-dbg` and `js-opt`. ARM32 and Windows code was only read.

## Findings

None confirmed or likely.

The last action on origin/main is a landing for every bug of the group. 2088661 was backed out twice (2026-11-16 and 2026-11-20) and landed again as fb8010e91df1.

"Part 1" of 2080099 has landed and no later part is in this base: look for it at the next rebase.

## Weak leads

1. `NoteWeakMapChildrenTracer::onEdge` (xpcom/base/CycleCollectedJSRuntime.cpp): origin/main still skips gray children and reports the others, the reverse of what is meant (a regression of bug 2040304). The fork already fixes this in 43b9d542eff6, whose message says that no current weak map is affected. Worth reporting upstream.
2. `JSStructuredCloneReader::readSavedFrameFields` (js/src/vm/StructuredClone.cpp): crafted clone data can make a SavedFrame its own parent through a back reference, so that a walk of the stack may never end. A hang only, and it needs a sender that writes raw clone data, e.g. a compromised content process. Read, not reproduced.
3. `js::AsyncModuleExecutionRejected` (js/src/vm/Modules.cpp): at its recursion limit it returns false, the caller clears the exception, and the ancestors stay in evaluating-async, so their import promises never settle. Related to 2080099; not a memory safety problem.
4. `WeakRefObject::construct` (js/src/builtin/WeakRefObject.cpp) puts the target in `Zone::keptObjects` without exposing it. A shared symbol whose zone is in the Prepare state could still be gray there. This matters only if a cycle collection runs before `clearKeptObjects`; I found no path where it does.
5. `ParamTraits<JSStructuredCloneData>::Read` only has a debug assertion that the length is a multiple of 8. `ReadStructuredClone` checks it again, so this is harmless.

## The fork's own commits

- js/src/gc and cycle collector (425cd120bda5, 43b9d542eff6, 050f06d1e06c): no bad interaction with the GC fixes. All three were read together with the gray marking code.
- StructuredClone.cpp (f4124ef6d06b, ad3a18de2f83): the string back references, `readPredictedKey` / `skipString` and `writeNativeProperties` check offsets and lengths that come from the data. No variant of 2049646.
- js/src/jit (nine commits for Xrays and DOM lists): none touches code that these fixes changed. Checked against the missing read barrier class: `getElementPure` returns `GetWrapper()`, which exposes the object; the Xray lookup cache (`sDOMXrayLookups`) exposes a value when it is read, and `XrayLookupsChanged()` runs for each sweep group, after compacting and when a wrapper is nuked; `GuardRealm` keeps the realm alive through a wrapper and checks that it isn't dead.
- a9a68642958a turns off Nightly's diagnostic assertions. A `MOZ_DIAGNOSTIC_ASSERT` near these fixes therefore protects nothing in the fork's builds. None of the fixes relies on one.

## Tests

All without an assertion, crash or wrong result, apart from tests that need shell functions or flags which this setup doesn't have (cont-stack-limit.js, the single-step profiler tests) and one timeout with zeal 14,100.

- jit-tests in wasm/stack-switching and wasm/js-promise-integration, under several gczeal modes.
- `t1.js`: many reference params and results, cont.bind, suspend/resume, return_call chains and throwing imports, with a GC at each step.
- `abort.js`: random `startgc` / `gcslice` / `abortgc` with symbols, weak maps, WeakRefs, FinalizationRegistry and gray roots in five compartments. 24 completed runs, plain and with zeal modes 4, 8, 11, 14-27 in part combined (heap check, gray marking check, weak map check, concurrent marking, yields in each sweep phase); hundreds of aborts in most of them.
- `f1.js`, `f2.js`, `esm/`: class private brands and wasm modules.
- `coll.js`: about 11 million `Intl.Collator` comparisons in 38 locales with 8 option sets each: antisymmetric, transitive, and the same for NFC and NFD.

Scripts are in /tmp/secvar/work/js-gc-wasm-vm/.

## Every bug in the group

| Bug | What it was | Result |
|---|---|---|
| 2046920 | wasm ModuleGenerator could outlive the bytecode or metadata it points to | complete, no variants found (read all users of ModuleGenerator) |
| 2049646 | Offset of a transferred object in stored clone data not validated | complete, no variants found (read the whole reader, the DOM transfer handler and the fork's additions); weak leads 2 and 5 are next to it |
| 2051875 | Debugger used a frame map entry after a GC could move it | complete, no variants found (read the other AddPtr users and iterations in Debugger.cpp); needs a privileged debugger |
| 2078748 | WasmFrameIter lost the continuation stack of the exit frame | complete, no variants found (read WasmStacks, WasmFrameIter, the stubs and exception handling; ran tests with zeal) |
| 2078804 | MWasmLoadInstance emitted at uses although not a bounds check limit | complete, no variants found (read Lowering.cpp) |
| 2080099 | InnerModuleEvaluation checked the recursion limit too early and left a bad module status | complete for memory safety (`getCycleRoot` has a release assertion); only Part 1 is in this base; weak lead 3 |
| 2088661 | Finalization records queued while possibly gray | complete, no variants found (in depth) |
| 2089670 | DOM wrapper not preserved after its prototype or extensibility changed | complete, no variants found (read SetPrototype, PreventExtensions, DOM proxies and the JIT's add-slot path) |
| 2089760 | Gray marking state still valid after a GC abort while sweeping | complete, no variants found (in depth; random test) |
| 2090884 | Continuation stack fields traced inconsistently | complete, no variants found (as 2078748) |
| 2090891 | `getBindingValue` missing for non-wasm imports of wasm modules | complete, no variants found (read and tested odd export names); wasm ESM integration is off by default |
| 2091145 | Stack results in a continuation's base frame not traced | complete, no variants found (as 2078748) |
| 2091342 | `Symbol.for` didn't mark the description atom in the zone | complete, no variants found (in depth) |
| 2091344 | Incoming gray cross-compartment pointers not always traced | complete, no variants found (in depth; random test) |
| 2091345 | Cached initial shape that `insertInitialShape` can replace | complete, no variants found (compared the list of classes with every user) |
| 2091445 | Only the test is in the group. The fix (dbd50fdeb922) regenerates collation data; the test shows a wrong order from the collator's quick check for combining characters with a primary weight | probably not security; no variants found (`coll.js`; data and collator read only in part). The later 2097369 in the same code belongs to dom-core |
| 2095058 | Null bytes in wasm import and export names | complete, no variants found (tested); off by default |
| 2095379 | GC hazard analysis | not security (tooling; read only the subjects) |
| 2095752 | Baseline wasm frame size not checked when the stack height is reset | complete, no variants found (read baseline and Ion's checks) |
| 2096557 | memCopyInlineM32 pushed more values than were reserved | complete, no variants found (read every loop that pushes several values) |
| 2096788 | Markers not reset after a GC abort while sweeping | complete, no variants found (in depth; random test) |
| 2096812 | Private brand of the wrong class with `super()` in a nested class | complete, no variants found (read and tested) |
| 2099086 | ARM32: scratch register clobbered in CollapseWasmFrameFast | complete, no variants found (reading only) |
| 2099292 | Read barrier missing for a symbol's description atom | complete, no variants found (in depth) |
| 2099875 | Marking work not reset after a GC abort while sweeping | complete, no variants found (in depth; compared the cleanup of every per-GC state) |
| 2099879 | Generator object looked up for a module without top-level await | complete, no variants found (read and tested); off by default |
| 2100622 | Assertions that interrupt handlers don't change the interrupted compartment | hardening (read only the diffs); the fork adds no interrupt callback |
| 2101333 | ARM32: temporary register clash in baseline call results | complete, no variants found (reading only) |
| 2105444 | `lastWarning` in the shell while interrupted | not security (shell only; read only the diff) |
| 2106848 | Win64: stack limits in the TIB not updated on each stack switch | complete, no variants found (read all places that leave the main stack; not run) |
| 2107772 | Read barrier missing when a shared symbol is wrapped as a local symbol | complete, no variants found (in depth) |
