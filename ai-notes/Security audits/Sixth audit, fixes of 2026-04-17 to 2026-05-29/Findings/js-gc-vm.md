# js-gc-vm

References are to /home/at/tmp/secaudit6-src. All three findings are also in `origin/main`, and none needs a fork-specific change to trigger. I found nothing that a web page can reach by itself.

## Findings

### 1. Self-hosted frames still reach a debugger through `getPromiseReactions()`; only `.environment` was closed

- Rating: CONFIRMED (reproduced in js-dbg and js-opt). Developer tools only, all platforms.
- Severity guess: low to moderate. Upstream gave the original sec-moderate, but it needs a `Debugger` that evals in, or sets handlers on, the frame. A page can't do this by itself. In release builds the result is uninitialized heap memory read as array elements.
- Original: bug 2028876, 9bec03fca704: `DebuggerFrame::getEnvironment` (js/src/debugger/Frame.cpp:584-610) returns null for a self-hosted frame. The suspended self-hosted async function `AsyncDisposableStackDisposeAsyncImpl` (js/src/builtin/AsyncDisposableStack.js) can be had from `Debugger.Object.prototype.getPromiseReactions()`, and its environment gave out the internal `disposeCapability` list. Changing the `length` of that list breaks `NewbornArrayPush` (js/src/builtin/Array.cpp:2594), whose only check is the debug assertion `length <= arr->getDenseCapacity()`.
- Variant: `PromiseReactionRecordBuilder::maybePushGenerator` (js/src/debugger/Object.cpp, about line 1445) still makes a `Debugger.Frame` for a self-hosted generator. It skips closed generators and generators of other realms, but not self-hosted ones:

      if (unwrappedGenerator->isClosed()) { return true; }
      if (!unwrappedGenerator->realm()->isDebuggee()) { return true; }
      return dbg->getFrame(cx, unwrappedGenerator, &frame) && push(cx, frame);

  On that frame `script`, `callee`, `this`, `asyncPromise`, `offset`, `onStep` and `onPop` all work, and in an `onStep` handler `this.eval("disposeCapability")` or `this.arguments` gives the same list as before the fix.
- Path: page promise that a self-hosted async function awaits -> `getPromiseReactions()` -> frame -> `frame.onStep = ...` -> the function resumes -> `frame.eval("disposeCapability").return.unsafeDereference().length = 1000` -> the next `NewbornArrayPush` writes past the dense capacity (debug assertion) or, in a release build, sets the initialized length past elements that were never written.
- Reproducer: `timeout 20 /home/at/tmp/secaudit6/bin/js-dbg /home/at/tmp/secaudit6/work/js-gc-vm/selfhosted2.js` gives `Assertion failure: length <= arr->getDenseCapacity(), at js/src/builtin/Array.cpp:2594`. With `js-opt`: `array length now 1001`, and `Object.hasOwn(arr, 500)` is true for an element that was never written. `selfhosted.js OP` in the same directory tries the other operations one at a time.
- Refutation: `environment` itself does return null, and the operations that need the frame to be on the stack throw while it is suspended; neither stops the handlers. DevTools meets such frames: `getAsyncParentFrame` in devtools/server/actors/thread.js uses `getPromiseReactions()[0]` for async parents and for stepping out. I did not drive DevTools itself to the crash.
- Upstream: `origin/main` has the same `maybePushGenerator`.
- Minimal fix: in `maybePushGenerator`, `return true` without pushing if the generator's callee is self-hosted (`unwrappedGenerator->callee().isSelfHostedBuiltin()` or the script's `selfHosted()`), as for closed generators. Optionally make the check in `NewbornArrayPush` a release assertion.

### 2. Capturing a stack in `frame.eval()` on a wasm frame of a JSPI call reads an empty `Maybe`

- Rating: CONFIRMED (reproduced in js-dbg and js-opt). Developer tools only, all platforms with JSPI.
- Severity guess: low. In a release build `Maybe::operator*` has a release assertion, so this is a safe crash of the content process.
- Original: bug 2029285, 0b688afa98bd: `LiveSavedFrameCache::FramePtr::create` (js/src/vm/Activation-inl.h) returns `Nothing` for a wasm debug frame on a continuation stack, because such frames don't come and go in stack order.
- Variant: `SavedStacks::checkForEvalInFramePrev` (js/src/vm/SavedStacks.cpp:1806-1810) wasn't adapted. It looks for the frame that a debugger evaluation belongs to, and assumes that it can be cached:

      Maybe<LiveSavedFrameCache::FramePtr> maybeTarget = LiveSavedFrameCache::FramePtr::create(cx, iter);
      MOZ_ASSERT(maybeTarget);
      const LiveSavedFrameCache::FramePtr& target = *maybeTarget;

- Path: the debugger is paused in a wasm frame that was called through `WebAssembly.promising`; it evaluates `new Promise(() => {})` in that frame; `PromiseObject` captures a stack with `JS::AllFrames`, because the realm is a debuggee; crash. By my reading the same expression in the DevTools console does this, but I only ran it in the shell.
- Reproducer: `timeout 20 /home/at/tmp/secaudit6/bin/js-dbg /home/at/tmp/secaudit6/work/js-gc-vm/jspi-eval-stack.js jspi promise` gives `Assertion failure: maybeTarget, at js/src/vm/SavedStacks.cpp:1808`; `js-opt` crashes too. With `nojspi promise` both print the result.
- Refutation: `frame.eval` isn't refused for wasm frames (the `nojspi` runs work). `new Error()` doesn't crash, since its capture is limited to a number of frames and doesn't use this path.
- Upstream: `origin/main` has the same code.
- Minimal fix: if `maybeTarget` is `Nothing`, return true, which leaves the eval frame's parent as the next frame on the stack. Setting the parent to the target frame's own saved frame would need a look at the chain that `insertFrames` builds.

### 3. `Debugger.Frame` of a JSPI wasm frame hits a release assertion while an older frame evaluates code

- Rating: CONFIRMED (reproduced in js-dbg and js-opt). Developer tools only, all platforms with JSPI.
- Severity guess: low. A release assertion, so a safe crash.
- Original: bug 2030112, 37de45bf8fdd, and the same code from bug 2023217: a `Debugger.Frame` on a continuation stores only the frame's address, and `DebuggerFrame::getFrameIter` (js/src/debugger/Frame.cpp:1400-1414) finds the frame again on the stack.
- Variant: `FindFrameIterDataForFP` (js/src/debugger/Frame.cpp:1376) walks with `FrameIter frames(cx);`, which follows the link from a debugger evaluation to the frame that it belongs to, and so skips the younger frames between them. `isOnStack` is true for these, because their stack is active. Then `MOZ_RELEASE_ASSERT(data)` fails, although the comment says "Because the stack is active, this should be infallible".
- Path: paused in wasm frame W (on a continuation), the debugger evaluates code in an older frame; during the evaluation anything reads `offset`, `script`, `older`, `environment`, `type` and so on of W's `Debugger.Frame`.
- Reproducer: `timeout 20 /home/at/tmp/secaudit6/bin/js-dbg /home/at/tmp/secaudit6/work/js-gc-vm/jspi-hidden-frame.js jspi` gives `Assertion failure: data, at js/src/debugger/Frame.cpp:1412`; `js-opt` crashes too. With `nojspi` both print the offset.
- Refutation: other frames store their own `FrameIter::Data`, so only JSPI frames need the search. I looked for no DevTools code that reads a frame in this state, so how easily a user meets it is open.
- Upstream: `origin/main` has the same code.
- Minimal fix: `FrameIter frames(cx, FrameIter::IGNORE_DEBUGGER_EVAL_PREV_LINK);` in `FindFrameIterDataForFP`.

## Weak leads

- `Debugger.Source.prototype.sourceMapURL` setter (js/src/debugger/Source.cpp:522, `ScriptSource::setSourceMapURL`) replaces a string of a `ScriptSource` without a lock, while the off-thread script encoding (js/src/frontend/StencilXdr.cpp:1323-1366) may read it. Developer tools only; only tests use the setter in the tree. WEAK, read only, upstream too.
- `ScriptSource::setRetrievedSource` (js/src/vm/JSScript.cpp, about line 815) only debug-asserts that the source is still retrievable and that it has write access after the source hook ran. System sources only; I found no way to re-enter. WEAK, read only.
- `GenerateLcovInfo` (js/src/vm/BytecodeUtil.cpp:2929) has a `GCHashSet<JSScript*>` with the address hasher across calls that can GC, so it has the same mistake as bug 2034791. A compacting GC would only make lookups miss (a script is then written twice), and it only runs with code coverage. Not a security problem.

## Tests that found nothing

- `jspi-ops.js SEED` (random `Debugger.Frame` operations on suspended, resumed and finished JSPI frames; nested operations during an evaluation are off, because they hit findings 2 and 3): seeds 1-60 in js-dbg; seeds 101-103 with `JS_GC_ZEAL` 2,20, 7,11, 14,30, 10,40 and 4. No failure.

## Bugs of the group

"Read" means that I read the diff, the bug text and the code around it; where I did less, it says so.

| Bug | What it was | Result |
|---|---|---|
| 2000469 | `MGuardShape::foldsTo` ignored the alias dependency | complete, no variants found. Read `foldsTo` of the shape, class, proxy and identity guards and of the slot and element loads (not `foldsToStore` itself), the dependency handling in `ValueNumbering.cpp`, and slot span and capacity in `Shape.cpp`, `NativeObject.cpp`, the add-slot stubs and the megamorphic cache. The other `foldsTo` (about 110) only listed |
| 2017942 | ObservableArray backing object outlived its owner | complete, no variants found (also later fix b0f3671e754b, proxy handler, code generator, callbacks) |
| 2022034 | `JSIPCValue` doubles could forge boxed values | complete, no variants found (`setDouble` and `setNumber` canonicalize; `fromRawBits` users listed) |
| 2022367 | time zone string of realm options shared between threads | complete, no variants found. The fork's own time zone commits 2015d045e487 and 3ae872b5ed6f look right; I did not fully verify the order in which a worker destroys its settings and its runtime |
| 2023007 | `WasmMemory` serialized in the wrong realm | complete, no variants found (all writer functions; the fork's commits be927ed4babb, 75486756db01, 22fb41577381 look right) |
| 2027871 | `JS_WriteUint32Pair` truncated sizes | hardening, seen in an earlier audit. Read the bug text, and listed all callers in the embedding: lengths now pass through the checked type |
| 2028870 | DOM proxy slot duplicated after OOM | moot: bug 2037172 (dd911ae7c0b2) removed the reflector transplant. Bugs 2024914, 2025268 and 2025991 concerned the same removed code |
| 2028876 | self-hosted environment shown to a debugger | variant: see 1 |
| 2028885 | regexp legacy features disabled without a shape change | complete for what I read (diff and bug only). A wrong result rather than memory corruption, behind a Nightly pref |
| 2029285 | saved-stack cache used for suspendable wasm frames | variant: see 2 |
| 2029719 | shell options exposed to fuzzers | not security (shell only) |
| 2029793 | `FixedIntegerArray::length` was in bytes | complete, no variants found (all length and index conversions of the shim and its users, tables, SIMD scan, position and back reference checks) |
| 2030112 | `onStep` on a suspended JSPI frame | variant: see 3. The fork's commits 7b9932464d24 and 48da0bdf1ae9 look right |
| 2031119 | unrooted values in uniffi code | complete, no variants found (all locals of GC-holding dictionaries, unions, sequences and typed array wrappers in dom, toolkit and js/xpconnect) |
| 2031120 | unrooted values in the WebExtension webidl-api | same as 2031119 |
| 2031365 | implicit `size_t` conversions in allocation functions | hardening; read only the bug text |
| 2032226 | magic checks without a reason | complete, no variants found (all `isMagic()` and `branchTestMagic` without a reason: debug checks, or any magic means "don't optimize"; also most C++ reads of dense elements and copies into packed arrays; the rest of those only listed) |
| 2034290 | wasm stack switching type validation | complete, no variants found; off by default |
| 2034791 | module set hashed by address of movable cells | complete, no variants found (js/src, js/xpconnect, js/loader and dom tables keyed by cells; one harmless case under weak leads) |
| 2036256 | zone of the context used for a cell of another zone | complete, no variants found |
| 2036691 | finalization observer lists appended inconsistently | complete, no variants found (diff and bug; an earlier audit read the whole file) |
| 2037995 | `ScriptSource` read during XDR without the lock | complete, no variants found. Redesigned later with a reader/writer lock (bug 2053670); see the first weak lead |
| 2038575 | array `addProperty` hook called with a hole | complete, no variants found. Its "follow-up bugs" are 2038646, 2038649, 2032226, 1973249, 1979965, 2068395 and 2065238, all done |
| 2038580 | shared atoms zone restored during background allocation | complete, no variants found |
| 2038646 | `addProperty` hook called for existing properties | complete, no variants found (`NativeObject.cpp`, `canDoSetPropertyFastpath`, megamorphic cache, CacheIR, Baseline and Ion add-slot paths, and the pending wrapper preservation buffer with its commit points in the collector) |
| 2038649 | more magic checks | same as 2032226 |
| 2042907 | `ScriptLoader` used the document after it was cleared | complete, no variants found (the remaining uses are null-checked, or would only be null dereferences) |
