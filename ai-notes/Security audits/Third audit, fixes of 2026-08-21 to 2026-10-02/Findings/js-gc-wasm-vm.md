# js-gc-wasm-vm

No finding: I found no incomplete fix and no sibling with the same mistake that survives refutation. The three candidates that looked real are below with the reason they fail, so that nobody has to trace them again. File references are for `/home/at/tmp/secvar2-src`.

## Findings

None.

## Candidates that I refuted

1. **Dangling callee instance after a trap unwinds to a continuation's base frame** (variant of 2061291). `WasmFrameIter`/`startWasmTrap` use the callee instance that is stored in the `ContBaseFrame`. `ContStack::traceFields` traces that instance, and `TraceJitActivation` calls it both for active stacks and for `unwoundContStack()`; `wasmTrapCode_` keeps the trapping code alive. So the instance can't be finalized in between.
2. **Ion wasm trap sites of kind `ThrowReported` without a safepoint** (variant of 2061399). `callWasmStructAllocFun` and `callWasmArrayAllocFun` (`js/src/jit/CodeGenerator.cpp`) record no safepoint at the trap offset. In Ion only calls and resumes are covered by try notes, so the frame of such a trap is never resumed and its slots are never read again.
3. **Lists from self-hosted code that go sparse** (variant of 2045454). `DefineDataProperty` makes elements past 268435453 (`NativeObject::MAX_DENSE_ELEMENTS_COUNT`) sparse, and native code that reads the list with `getDenseElement` after only a debug assertion would read out of bounds. `new Uint8Array(iterable)` gets such an unbounded list from `IterableToList`, but `TypedArrayObjectTemplate::fromObject` takes `GetLengthProperty` and `setFromNonTypedArray`, which caps its fast path at the dense initialized length and reads the rest with `GetElementLargeIndex`. The other users check too: `intrinsic_TypedArrayInitFromPackedArray` runs only after `IsPackedArray` in self-hosted code, `RegExpGetSubstitution` has release assertions, spread calls and `ConstructFunction` have the argument limits, and `IterableToArray` (used for wasm results, JSPI and component lists) uses `NewbornArrayPush`, which fails instead of going sparse.

## Weak leads

- `DebuggerPrivateName` description and toString (`js/src/debugger/Object.cpp`, about lines 1657 and 1680) don't call `recordRef` for the atom that they return. Privileged code only, and harmless if the atom is already recorded when the object is created (not verified).
- `RegExpReleaseGlobalCache` (bug 1642374, landed 2026-12-21) runs in a `finally`, which an uncatchable termination skips, so `regExpGlobalCacheData.inUse` stays set. That only turns the cache off for the thread; it isn't a memory error. The pref `javascript.options.experimental.regexp_global_mode_cache` is off by default.

## What I ran

All with the assertion shell `/tmp/secvar/bin/js-dbg` (built from `prime` of 2026-12-25), except where noted.

- The tests of the group: pass.
- Harness, `--gc-zeal=7,1`: wasm spec, components, gc, exceptions and JSPI tests in debug baseline (2723 pass) and with the optimizing compiler, plus tail-calls, regress and function-references (3842 pass). Stack switching: 92 pass. No assertion failed. The failures are timeouts of deep-recursion tests, and tests that don't support the chosen compiler.
- Harness, generators, async, iterator, promise and explicit resource management, with ion-eager and `--gc-zeal=7,3`, and with baseline-eager and `--gc-zeal=14,50`: no assertion failed. Two module tests fail because the shell is older than fork commit 3015918bb4f4.
- `oomTest` over small programs (`/home/at/tmp/secaudit3/work/js-gc-wasm-vm/oom/`): wasm GC types, exceptions, tail calls and debug baseline; modules with top-level await; regexps; WeakRef, FinalizationRegistry and symbols as weak map keys; disposable stacks; Intl.Collator and RelativeTimeFormat. Three configurations each, no failure.
- Random programs whose results are compared over JIT and gczeal configurations (scripts in `/home/at/tmp/secaudit3/work/js-gc-wasm-vm/t/`): see the table.

| script | covers | seeds | mismatches, crashes |
|---|---|---|---|
| tail.js | cross-instance and cross-realm wasm calls, tail calls, exceptions, GC | 1592 (+45) | 0 |
| cont.js | the same with continuations | 98 counted; a further 520 s run was killed before it printed its count, and printed no mismatch | 0 |
| gen.js | using, await using, generators, async generators, TDZ, iterator helpers, completions | 202 counted; two longer runs (420 s and 330 s) were killed before they printed their counts, and printed no mismatch. 7 of their 16 timeouts were rerun alone and finished with equal results in about a second | 0 |
| re.js | regexps, with callbacks that call compile, set lastIndex, nest or throw; native code, interpreter, global cache | 525, of which 17 had timeouts in some or all configurations (probably patterns that backtrack a lot; not rerun) | 0 |
| coll.js | Intl.Collator order consistency, 18 locales | about 125 million comparisons | 0 |
| forin.js | for-in and iterator reuse | 2784 comparisons | 0 |

## Bugs in the group

"Read" means the fix, its callers and the siblings that I could think of; other depths are named.

| bug | what | result |
|---|---|---|
| 2023384 | Ion folds a block that isn't only a test | complete, no variants found (read only the 3-line diff of ac39bda727ad and the function, now in `js/src/jit/FoldTests.cpp`) |
| 2024248 | missing debug stackmap in wasm baseline | complete, no variants found (read; zeal runs) |
| 2027336 | RelativeTimeFormat doesn't forget on one path | complete, no variants found (all adopt/forget uses in intl/components) |
| 2028416 | symbol not marked in the atom bitmap | complete, no variants found (design replaced by 2075296) |
| 2029292 | optimized-out argument reaches debugger eval | complete, no variants found (read only the diff; privileged) |
| 2029295 | symbol not marked in the atom bitmap | complete, no variants found (design replaced by 2075296) |
| 2029769 | symbol not marked in the atom bitmap | complete, no variants found (design replaced by 2075296) |
| 2030138 | intgemm alignment check | complete, no variants found (whole file read; privileged only) |
| 2036256 | gray marking of weak map values | complete, no variants found (read, incl. the JIT fast path) |
| 2038575 | magic return value from a closed iterator | complete, no variants found (read; gen.js) |
| 2038964 | OOM in wasm leaves state behind | complete, no variants found (read the diff and the direct siblings) |
| 2043034 | lifetime of a cross-module cont.new target | complete, no variants found (read; cont.js) |
| 2045307 | gray marking | complete, no variants found (read) |
| 2045451 | nursery forwarding pointer at the end of a chunk | complete, no variants found (read) |
| 2045454 | capture list goes sparse in replace | complete, no variants found (candidate 3) |
| 2045576 | gray marking | complete, no variants found (read) |
| 2045957 | magic value reaches script | complete, no variants found (read; forin.js, gen.js) |
| 2049418 | WeakRef and FinalizationRegistry across sweep groups | complete, no variants found (read) |
| 2049604 | missing stackmaps, checked float conversions | complete, no variants found (read; zeal runs) |
| 2051873 | OOM not reported in InitExprInterpreter | complete, no variants found (read the diff and the direct siblings) |
| 2054213 | ICU collator order inconsistent for non-starters | complete, no variants found (coll.js; read only the diff) |
| 2056796 | ImportValues not rooted | complete, no variants found (all ImportValues read) |
| 2058658 | OOM leak and missing report | complete, no variants found (read the diff and the direct siblings) |
| 2061291 | finalized instance read after a trap in a continuation | complete, no variants found (candidate 1) |
| 2061307 | intgemm overlap check | complete, no variants found (whole file read; privileged only) |
| 2061399 | Ion safepoint of an instance call at the trap offset | complete, no variants found (candidate 2) |
| 2061782 | hash table keyed by a movable cell | complete, no variants found (all tables in js/src with cell keys) |
| 2067169 | missing stackmaps, null dereference trap | complete, no variants found (read; zeal runs) |
| 2067174 | missing stackmaps, out of bounds trap | complete, no variants found (read; zeal runs) |
| 2067190 | instances reached through imports not traced | complete, no variants found (present state read; tail.js) |
| 2068343 | module script slot cleared while its generator is suspended | complete, no variants found (read; `ModuleObject::script()` is a release assertion) |
| 2068355 | stack pointer in the continuation base frame stub | complete, no variants found (read; cont.js) |
| 2068369 | Symbol.description without a read barrier | the fix was backed out (31c84fcd58ff) and replaced by 2099292 (e78d379c5fd5); complete, no variants found |
| 2068374 | realm not restored when a trap unwinds a tail call | complete, no variants found (present state read; tail.js) |
| 2068398 | regexp syntax not rechecked when u/v is removed | complete, no variants found (read; re.js) |
| 2068430 | ICU Hangul marker lost in decomposition | complete, no variants found (coll.js; read only the diff) |
| 2068432 | irregexp bug fixed by an update | complete, no variants found (still fixed after the later updates; re.js) |
| 2068670 | test configuration | not security |
| 2071764 | missing stackmaps, all other traps | complete, no variants found (remaining kinds handled by 2083306) |
| 2072413 | owner of the throw stub not rooted | complete, no variants found (read) |
| 2072424 | wrong assertion | not security |
| 2073266 | stack pointer after the import wrapper's call | complete, no variants found (baseline, Ion and stubs read) |
| 2073269 | delazification with the wrong goal symbol | complete, no variants found (read; `allowHTMLComments` is the only such option) |
| 2073681 | OOM not reported in WasmFunctionScope::create | complete, no variants found (read the diff and the direct siblings) |
| 2073785 | cap on irregexp zone allocations | complete, no variants found (the cap survived the later updates) |
| 2074296 | script->realm() of a dying script | complete, no variants found (read) |

## Fork commits

Read against these fixes, nothing wrong: 658fb86b2afa, df9e34074e03, 43b9d542eff6, 425cd120bda5, 3015918bb4f4, 9c9f0c149bb6. Not read in depth: 811bb17ae00a and the commits that add CacheIR stubs for Xrays.

## Not covered

- Platforms other than x86-64: the arm64 code of the stubs and stackmaps was read only where it is shared.
- Interrupt handlers that run script in the middle of a regexp or wasm frame, other than what the existing tests do.
- The browser was not used: everything here is reachable from the shell.
