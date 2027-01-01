# js-gc-vm: variant analysis

34 commits, 30 bugs (2026-03-17 to 2026-04-16). File references are for `/home/at/tmp/secaudit7-src`. Scripts are in `/home/at/tmp/secaudit7/work/js-gc-vm/`.

**No security finding.** Every fix is still in the tree or was replaced by a design that removes the problem. Two ordinary bugs turned up (weak leads below), neither of them a memory safety problem.

## Why many of these bugs can't come back in the old form

- Since bug 2075296 a unique symbol has one local `JS::Symbol` per zone. Seven bugs of this group (2013561, 2027023, 2028416, 2029295, 2029762, 2029769, 2031035) were about the old design, where one symbol in the atoms zone was the key in every zone.
- Since bugs 2037172 and 2037186 only proxies can be swapped, so a proxy can't become a native object during an operation (2027982). That is why the fallback of 63fc4e84a8e7 is gone from Proxy.cpp.
- The `Debugger.onNewPromise` hook is gone (2028882), and so are `FlowGraphSummary` and its reserved line number (2024906).

## Weak leads and ordinary bugs

- WEAK, not security, reproduced in js-opt and js-dbg (`frtok.js`, `frtok3.js`, `frtok4.js`): `FinalizationRegistry.prototype.unregister` returns false, and the callback will still run, if the token comes from another compartment and a GC ran in between. `FinalizationRegistryObject::traceWeak` (js/src/builtin/FinalizationRegistryObject.cpp) keeps the token weakly as the wrapper (or as the zone's local symbol), and that dies although the object or symbol itself is alive. Weak maps handle the same case with key delegates. Objects are affected across compartments, symbols only across zones. `origin/main` has the same `traceWeak`. Fix: treat the token as a weak map does its key, i.e. keep the entry while the delegate lives.
- WEAK, not security, read only: if `ScriptBytecodeDecompress` fails, `ScriptLoadHandler::DoOnStreamComplete` (dom/script/ScriptLoadHandler.cpp) returns `NS_ERROR_UNEXPECTED`. All the other checks of corrupt cached data there call `aChannel->Cancel(mScriptLoader->RestartLoad(mRequest))`. `nsIncrementalStreamLoader::OnStopRequest` ignores the result, so the request looks as if it never completes, and a parser-blocking script would block the page. It takes an allocation failure or a cache entry that is corrupt but has the right hashes. `origin/main` has it too. Fix: restart the load there as well.
- WEAK, out-of-memory only, read only: `js::atomics_notify_impl` (js/src/builtin/AtomicsObject.cpp) takes a waiter out of the list before it appends its promise to `promisesToResolve`. If the append fails, that promise and those already collected are never resolved. `oomTest` showed no crash.

## What was tested

All runs were short, in `bin/js-dbg` and partly `bin/js-opt`. No browser was used.

- `strfuzz.js`: random ropes, dependent, extensible, external, buffer-sharing and atomized strings, compared with a model. 39 completed runs, without gczeal and with modes 7, 10, 13, 14, 15, 20 and 26. No mismatch, no assertion. A compacting GC every 50 allocations or more often was too slow to finish; every 150 and 500 worked.
- `symfuzz.js`: symbols as keys of weak maps and weak sets, WeakRef targets, registry targets and tokens, and property keys, in four globals in three or four zones, with zone GCs and incremental slices. 61 completed runs, without gczeal and with modes 9, 14, 16, 17, 18, 21, 22, 24 and 25. No wrong lookup, no assertion. Only the last 20 runs had two globals in one zone.
- `dictfuzz.js`: property deletion in small and large dictionary objects (fork commit 658fb86b2afa), also with `oomTest` and mode 14. 6 runs, clean.
- `deep.js`: 141 deeply nested inputs (source code, JSON, proxies, bound functions, ropes, regular expressions, iterators, generators, promises, error causes), 100,000 levels in js-opt and 30,000 in js-dbg, fewer for the quadratic ones. No stack overflow crash. In js-opt six cases timed out and tell nothing (the four for bound functions and the two for regular expression backtracking), and the nursery rope case can't run there, because it needs gczeal. js-dbg completed the bound functions at 30,000 levels; the two regular expression cases timed out there too.
- `oom1.js`: `oomTest` over arguments objects, RegExpStatics, dense elements, environments, modules, async functions, structured clone, weak containers, strings and proxies. Clean. `dbgoom.js`: the same for Debugger hooks on an async function (`onDebuggerStatement`, `onStep`, `onPop`, also with a forced return). Clean; ignore the `dbg` case of `oom1.js`, whose rejections are reported as errors.
- `waitasync.js`: `Atomics.waitAsync` across realms and compartments, with timeouts, and `oomTest`. Clean.
- `mod1.js`: exports named `*namespace*` and `*default*` from JSON and synthetic modules. Right values.
- `line.js`: Debugger.Script methods on scripts that start at line 0x7fffffff or 0xfffffffd to 0xffffffff. A RangeError for the last three, no crash.
- The regression tests of this group that are in `js/src/jit-test`: no crash and no unexpected error in js-dbg.

## Fork commits read

No problem found in 658fb86b2afa (small dictionary delete), d94e71d2c725 (recent names in JSON.parse), 425cd120bda5 (gray weak map entries), df9e34074e03 (`clearKeptObjects`), 073aa1b9515f (async generator queue; also `agen.js`), e4eb3e46a925 (unused result promise; diff only), a0f05f821991 (`Atomics.wait` interrupts), 4affc3e8f839 (`Debugger.Script`, first part of the file only) and 7c471be22c25 (WeakRef clearing on nuke). The last two are no longer objects in the main repository, so I read their code in the frozen tree and not their diffs.

## Every bug

| Bug | What | Result |
| --- | --- | --- |
| 2013549 | `*namespace*` slot of synthetic module environments | complete, no variants found (now reserved slots; JSON, synthetic and wasm environments read, tested) |
| 2013561 | symbol keys of weak maps and atom marking | complete, no variants found (replaced by 2075296; present code read, tested) |
| 2013562 | waitAsync promise resolved in the wrong realm | complete, no variants found (AtomicsObject.cpp read, tested; other callers of `PromiseObject::resolve` only listed) |
| 2022367 | override strings shared between threads | complete, no variants found (all users of the worker's realm options read) |
| 2023026 | uninitialized digit of a BigInt in Temporal | complete, no variants found (the fix is fee30dc13503, whose subject only speaks of clearer calls; 0d6a2b04461c is the test; `CreateBigInt`, all other callers of `BigInt::createUninitialized` and the JIT's inline initialization read) |
| 2023294 | expando object after a failed transplant | shell only now: the DOM code that it also fixed no longer exists |
| 2023343 | interpreter when the pending exception can't be wrapped | complete, no variants found (interpreter, Baseline and Ion paths compared) |
| 2024906 | line number equal to a reserved value | complete, no variants found (`FlowGraphSummary` is gone; tested) |
| 2025947 | lengths of compressed bytecode | complete, no variants found (reader, writer and caller read); see the second weak lead |
| 2026869 | primitives in the structured clone reader | complete, no variants found (whole reader read) |
| 2027023 | sweep group edges for symbol unregister tokens | complete, no variants found (read, tested); see the first weak lead |
| 2027274 | recursion when async modules are fulfilled | complete, no variants found (the fork has no recursion there any more) |
| 2027357 | recursion in the expression decompiler | complete, no variants found (searched by test with `deep.js`, not by reading every recursive function) |
| 2027982 | object swapped during a proxy operation | complete, no variants found (only proxies can be swapped; all transplant callers read) |
| 2028010 | script private in the shell | shell only |
| 2028231 | cycle collector and WeakRefs | complete, no variants found (read; not tested in a browser) |
| 2028416 | color of symbol keys | complete, no variants found (replaced by 2075296) |
| 2028882 | async promise resolved twice from a hook | complete, no variants found (the hook is gone; the check for a pending promise remains) |
| 2029295 | read barrier for symbols from weak maps | complete, no variants found (replaced by 2075296; barriers read, tested) |
| 2029303 | base chains of dependent strings | complete, no variants found (all creators of dependent strings and all changes of string type read, tested) |
| 2029316 | deleted elements of unmapped arguments | complete, no variants found (ArgumentsObject.cpp hooks read, `oomTest`) |
| 2029317 | mapped arguments after a failed allocation | complete, no variants found (as above) |
| 2029515 | malloc count of the nursery | complete, no variants found (all callers of `registerMallocedBuffer` read) |
| 2029691 | CSS module type in the shell | shell only |
| 2029727 | RegExpStatics after a realloc | complete, no variants found (RegExpStatics and MatchPairs read, `oomTest`) |
| 2029754 | chunk decommitted after it left the pool | complete, no variants found (the other places in GC.cpp, Heap.cpp and Allocator.cpp that drop the GC lock read; BufferAllocator.cpp not) |
| 2029762 | sweep group edge to an atoms zone that isn't collected | complete, no variants found (read, tested) |
| 2029769 | generic marking path for symbols | complete, no variants found (read, tested) |
| 2031035 | assertion about sweep group edges | not security (assertion only); present code read |
| 2031457 | ScriptSource compressed while it is encoded | complete, no variants found (read only the diff and the present lock; the sixth audit read the rest) |

## Not done

- No test in a browser, so the cycle collector side of 2028231 and the worker side of 2022367 are only read.
- No ThreadSanitizer build, so the thread related bugs (2022367, 2029754, 2031457) are only read.
- Recursion in Ion compilation and in wasm wasn't looked at.
