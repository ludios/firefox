# Fixes by agent js

Working copy `~/tmp/ffperf-wk/s6-js`, branch `sec`. Scripts: `~/tmp/secaudit7/work/fix-js/` (`shell.sh` builds the JS shells in `s6-js-shell` on aclank, `jit.sh` runs jit-tests or jstests there, `t/run.sh` runs one test with any shell here).

## Fixed (commits on top of 1bb77efa6c1d, in order)

1. e7fd3ea7a8d8, **7R1** "Debugger: forget the environments of Ion frames that are lost": new `DebugEnvironments::onFrameLost`, called for each Ion frame whose bailout fails. Test `debug/Environment-failed-ion-bailout.js` crashes both unfixed shells. `remat-recursion.js`, `remat-closure.js`, `remat-devtools.js`, `remat-oom.js` and `dt/t.py` no longer work (the page reaches "done", DevTools shows the variables as optimized out).
2. e402732beff6, **new, sibling of 7R1** "Debugger: drop lost Ion frames of former debuggees, too": `removeRematerializedFramesFromDebugger` returned early when the realm wasn't a debuggee any more, so the next Ion frame at the same address took over the values of the lost one (`remat-nodebuggee2.js`: js-opt returns undefined instead of 3, js-dbg asserts `rematFrame->script() == frame->script()`). Way: DevTools closed while paused, with a full stack. The case added to the test fails unfixed only in debug builds.
3. b86271b4b568, **new, easier to reach than 7R1** "Debugger: detach Ion frames that an exception leaves late": an exception leaves an Ion frame and closes a destructuring iterator on the way; if its `return()` was the first place where the debugger saw the frame, the Debugger.Frame stayed on the stack and the environments used the freed copy. No full stack needed: a page whose `return()` has a `debugger` statement gets a heap-use-after-free in its process as soon as it runs with DevTools' debugger open and the user resumes twice (`fix-js/dt/t2.py` with `page2.html`: AddressSanitizer report in the unfixed build, fine in the fixed one). Also an iterator closed twice (null write) when the debugger wanted a bailout after that. Test `debug/Frame-ion-unwind-closes-iterator.js`, three cases, each fails in both unfixed shells. `attack1.js` and `attack2.js` try 11 kinds of hooks with plain, inlined, caught, finally, generator and async frames, with GC stress as well: the unfixed shells crash, the fixed ones don't.
4. 880b4e3c6dcb, **6D1** "Debugger: leave self-hosted calls out of getPromiseReactions()". Test `debug/Object-getPromiseReactions-selfhosted.js`, fails unfixed (2 reactions instead of 1). `selfhosted2.js` no longer works.
5. e34f662454ba, **6D2** "SavedStacks: handle frame.eval() in wasm frames on other stacks". Test `wasm/js-promise-integration/debug-eval-saved-stack.js`, crashes unfixed. `jspi-eval-stack.js` no longer works.
6. e6e858dd124c, **6D3** "Debugger: find wasm frames while an older frame evaluates code". Test `wasm/js-promise-integration/debug-frame-during-eval-in-older.js`, crashes unfixed. `jspi-hidden-frame.js` no longer works.
7. f32d6e0223af, **7S1** "wasm: don't cut the size of huge modules to 32 bits". Test `large-arraybuffers/wasm-module.js`, fails unfixed (validate returns true). `big-module.js` now gets "module too big", also with `shared`. A module over the limit whose code section starts beyond the cut length doesn't reach the release assertion in `SplitModule`: `StartsCodeSection` calls `DecodePreamble`, which already fails for more than 1 GiB. Checked with `big-custom.js` (custom sections around the limit, of 1.1 GiB, and up to 4 GiB; ArrayBuffer and SharedArrayBuffer; both shells), and two of those cases are in the test, too. Unfixed, the 4 GiB one fails with another error ("failed to start custom section") and the 1.1 GiB one is fine.
8. 4f8bca734210 "Atomics.waitAsync: don't end waits of more than 24 days at once": also 2^31 ms and more were wrong, in the browser. Test `atomics/waitAsync-long-timeout.js`, fails unfixed.
9. 65218c726f99 "Load a script again if its cached bytecode can't be decompressed" (dom/script). No test possible without a damaged cache entry with the right hashes or a failed allocation.

## Left

- `FinalizationRegistry.unregister()` with a token from another window: needs key delegates as weak maps have, or unwrapped keys with sweep group edges. Not small, not a security matter, and windows of the same origin share a compartment.

## Dropped

- `DebugEnvironments::updateLiveEnvironments` "skips older Ion frames but marks the newer ones as done": works as designed. `unsetPrevUpToDateUntil` handles it when such a frame gets rematerialized (`envwalk.js`). What remains: a closure's variable in an older Ion frame is "optimized out" until the stack is walked.

## Tests (fixed build of this branch on aclank, debug and optimized shell, and the browser)

- The seven new tests, also with `--jitflags=all`, both shells: pass.
- jit-tests: `debug wasm/js-promise-integration large-arraybuffers atomics saved-stacks generators async iterator explicit-resource-management for-of realms environments` both shells, 1668 passed; `wasm gc ion warp baseline basic auto-regress coverage profiler collections inlining` both shells (more directories in debug), 10631 and 11341 passed; no failures.
- jstests (Atomics, FinalizationRegistry, generators, destructuring, for-of, AsyncDisposableStack, Promise), both shells: 1682 passed.
- Browser: `dom/base/test/browser_script_loader_js_cache*.js`, `devtools/server/tests/xpcshell`, `devtools/shared/tests/xpcshell`, 97 files of `devtools/client/debugger/test/mochitest`, WPT for JSPI, module scripts and wasm: no unexpected results. Two Browser Toolbox tests time out because they need a display (counted as passes). `devtools/client/debugger/test/mochitest/integration`: 8 unexpected results in 4 files (helpers that aren't defined), the same ones in the unfixed `s5-all`.
- `debug js-promise-integration saved-stacks generators for-of iterator` with `--jitflags=all`, debug shell: 8367 passed, no failures.

## Changes that the owner could notice

- If an iterator's `return()` is where the debugger first sees an Ion frame, and an exception then leaves that frame, its `onPop` and `onExceptionUnwind` hooks don't run, and its unaliased variables show as optimized out.
- Suspended self-hosted functions no longer appear as async callers in DevTools.

## Doubts

- The ScriptLoadHandler change was only checked by reading it and with the existing cache tests; no test makes the decompression fail.
- Each commit was checked to build on its own only by reading; only the last one was built.

## After the coordinator's review

f32d6e0223af (was f32d6e0223af) got two more test cases and a comment that says why `StartsCodeSection` can't find a code section over the limit; the code is the same. Both shells rebuilt: `large-arraybuffers` 19 passed in each, `wasm-module.js` with `--jitflags=all` 6 passed (debug). The browser wasn't rebuilt.
