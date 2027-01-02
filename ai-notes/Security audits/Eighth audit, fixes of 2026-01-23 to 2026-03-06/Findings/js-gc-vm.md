# js-gc-vm: SpiderMonkey GC, VM, modules, structured clone, Debugger

## Findings

### 1. Redeclaring a page's `let`/`const` in the web console hands the page an internal magic value

CONFIRMED (reproduced in the debug and optimized shells, and in the browser through the web console). Severity: moderate to low. The value that leaks is `JS_UNINITIALIZED_LEXICAL`, which script must never see; page code can store it in its arrays and objects. The release assertion in `Value::isMagic(why)` turns most later uses into a controlled crash, and it takes a user who types a declaration into the console of a hostile page. I tried 37 kinds of use in warm code with the optimized shell (`redecl4.js`). Each ended in a controlled crash (e.g. `typeof`, `!`, property access, `Object()`, `indexOf`, spread into an object), in a TypeError ("can't convert symbol to number") or ReferenceError, or had no visible effect (e.g. `Map`/`Set` insertion, `push`, `slice`, `concat`, `JSON.stringify`). I saw no memory corruption, but 37 uses are not a proof that there is none.

- Original fix: bug 2013597, 30c96afdd6c5. `Debugger.Object.forceLexicalInitializationByName` changed the initialization state of a global lexical behind the back of JIT code, which assumed that this never happens.
- Variant: the reverse change. `DefineLexicalBinding` in js/src/vm/EnvironmentObject.cpp (added by bug 1257088, 2787d68374d6, for `allowRedeclaringExistingLexicalBinding`) makes an initialized global lexical uninitialized again:

        lexicalEnv->setSlot(prop->slot(), uninitialized);

  Afterwards `Watchtower::watchGlobalLexicalRedeclaration` bumps the generation of the object fuse and invalidates Ion code. That covers only stubs for constant properties. For a binding which was assigned after the first stubs for it existed, so that it no longer counts as constant, `GetNameIRGenerator::tryAttachGlobalNameValue` in js/src/jit/CacheIR.cpp attaches a stub without any guard, because a lexical can't become uninitialized again:

        // There is no need to guard on the shape. Lexical bindings are
        // non-configurable, and this stub cannot be shared across globals.
        ...
        writer.loadDynamicSlotResult(objId, dynamicSlotOffset);

  The stub returns the magic value from the slot, without a ReferenceError. `tryAttachEnvironmentName` in the same file has the guard (`guardIsNotUninitializedLexical`).
- Path: the page has a top-level `let conf` and a function that reads it and is called often (e.g. from a timer). The page assigns `conf` at least once after that function got its first stubs, and keeps calling the function. (Assignments before the first stubs don't count: then the binding is still treated as constant, and the redeclaration leads to the right ReferenceError; `redecl5.js` shows both.) No assignment is needed if the value is a string of more than 1000 characters that isn't an atom, or a BigInt in the nursery: `canOptimizeConstantDataProperty` refuses those, so a `const` leaks too (`redecl6.js`; a reviewer found this). The user enters `let conf = something()` in the console, where `something` is a function of the page. evalWithDebugger (devtools/server/actors/webconsole/eval-with-debugger.js) passes `allowRedeclaringExistingLexicalBinding: true` for every evaluation that isn't in a frame, except with `preferConsoleCommandsOverLocalSymbols`, which the console doesn't set for what the user types. The slot is reset, then `something()` runs, and its read of `conf` yields the magic value.
- Trigger: [WEB] page with help from the user of the web console (default settings, all platforms). Typing alone isn't enough: eager evaluation stops at `GlobalOrEvalDeclInstantiation`.
- Refutation tried: without the baseline interpreter's stubs (`--no-blinterp`) the same script throws the right ReferenceError, so it is the stub. When nothing calls the page's function between opening the toolbox and the evaluation, the browser also throws the right error, because attaching the debugger discards the stubs; a timer in the page is enough to get them back.
- A second, much weaker hole in the same function: if defining a later binding fails (out of memory) after an earlier one was reset, `InitGlobalOrEvalDeclarations` returns without the invalidation.
- Upstream: `origin/main` 249bbe33a9a0 has both pieces of code.
- Fix: in `tryAttachGlobalNameValue`, for a holder that is the global lexical environment, load the slot as `tryAttachEnvironmentName` does (`EmitLoadSlot`, `guardIsNotUninitializedLexical`, `loadOperandResult`). If the extra test costs too much: don't reset the slot at all in `DefineLexicalBinding`, and let `InitGlobalLexicalOperation` call the Watchtower when the slot is already initialized, as it does after `forceLexicalInitializationByName`; then the old value stays visible during the initializer, and nothing needs to be invalidated early.
- Reproduce (in /home/at/tmp/secaudit8/work/js-gc-vm): `timeout 20 ../../bin/js-dbg redecl1.js` (assertion `whyMagic() == why`), `timeout 20 ../../bin/js-opt redecl1.js` (release assertion in `EnterJit`), `timeout 20 ../../bin/js-opt redecl3.js` (the page's function stores the value and returns normally; the crash comes at a later use). Browser: `timeout 110 python3 b2.py http://127.0.0.1:30801/redecl.html "let conf = load();"` (the log says that the content process exited on signal 11).

### 2. `Debugger.Script.prototype.getOffsetsCoverage` reads freed `ScriptCounts` after the debuggee was removed

CONFIRMED (reproduced with the debug shell). Severity: low; needs privileged Debugger code, and in the tree only tests call it.

- Original fix: bug 2013582, ca60787e82f8 (the coverage flag stayed set after a failure, so that counts were freed while they were used).
- Variant: js/src/debugger/Script.cpp, `DebuggerScript::CallData::getOffsetsCoverage`. It checks only the debugger's own flag, not the realm's:

        if (dbg->observesCoverage() != Debugger::Observing) { ... return null }
        if (!script->hasScriptCounts()) { ... return null }
        ScriptCounts* sc = &script->getScriptCounts();

  and then keeps `sc` across a loop which allocates an object for each offset.
- Path: `dbg.collectCoverageInfo = true`; run the debuggee; `dbg.removeDebuggee(g)`. `Realm::unsetIsDebuggee` clears the realm's coverage bit but leaves the counts. `script.getOffsetsCoverage()` then passes both checks; a major GC in the loop runs `Zone::discardJitCode`, which calls `destroyScriptCounts()` on scripts whose realm doesn't collect coverage; `sc` dangles.
- Trigger: only code with a `Debugger` object (DevTools, privileged code). All platforms.
- Refutation tried: looked for anything that pins the counts (nothing does); looked for users (`collectCoverageInfo` and `getOffsetsCoverage` occur only in js/src and the docs).
- Upstream: `origin/main` 249bbe33a9a0 has the same code.
- Fix: also return null if `!script->realm()->collectCoverageForDebug()`.
- Reproduce: `timeout 90 /home/at/tmp/secaudit8/bin/js-dbg /home/at/tmp/secaudit8/work/js-gc-vm/cov1.js 14 500` (SIGSEGV in `ScriptCounts::maybeGetThrowCounts`, register full of 0xe5).

## Weak leads

- WEAK, macOS only: bug 2015359 (3f4f924c3f9c) stopped using `MADV_FREE_REUSABLE` + `MADV_FREE_REUSE` in gc/Memory.cpp, because macOS Tahoe sometimes zeroes such pages later. `CommitPages` and `DecommitPages` in js/src/jit/ProcessExecutableMemory.cpp still use the pair for JIT code. Upstream knows (the commit message says so) and hasn't changed it in 249bbe33a9a0. I can't test it here. Zeroed code traps on ARM64 (UDF); on x86-64 it decodes as `add %al,(%rax)`.
- WEAK: `InitGlobalOrEvalDeclarations` (js/src/vm/EnvironmentObject.cpp) skips the invalidation if it fails between the first reset binding and the end of the loop; see finding 1.

## Ordinary bugs

- `InitGlobalLexicalOperation` (js/src/vm/Interpreter-inl.h): after a redeclaration in the console, page code that assigns the binding during the initializer writes into the uninitialized slot through a `BindGName`/`SetGName` stub (no ReferenceError), and the assertion `IsUninitializedLexical` then fails in debug builds.
- `GetPropIRGenerator::tryAttachModuleNamespace` (js/src/jit/CacheIR.cpp) doesn't treat `then` specially for a deferred namespace, as `ModuleNamespaceObject::ProxyHandler::get` does. Only with `defer_import_eval`, which is off.
- `ModuleObject::instantiateFunctionDeclarations` (js/src/builtin/ModuleObject.cpp): a second attempt to link a cyclic graph whose first attempt failed can report "Module function declarations have already been instantiated" instead of the SyntaxError.
- `CreateErrorNumberMessageUTF8` (js/src/vm/Modules.cpp) returns without `va_end` when it fails.
- `AsyncModuleExecutionFulfilled` (js/src/vm/Modules.cpp) would hit the release assertion in `getCycleRoot()` if promise jobs ran while a parent module is still evaluating. I tried to get there with synchronous requests in a module worker, in a page, and through a same-process subframe; the jobs never ran early.

## All bugs in the group

"Read" means that I read the diff and the present code around it. "Fuzzed" names the script (see below).

| Bug | What it was | Verdict |
|---|---|---|
| 1973092 | add-slot stub with an addProperty hook that adds more properties | complete, no variants found (optimization removed; read only the diff) |
| 1982263 | scope chain walk in stencil-based delazification | complete, no variants found (`delaz.js` compares five strategies); off by default |
| 2010940 | queue of a dead FinalizationRegistry kept dead records | complete, no variants found (all of FinalizationObservers.cpp and WeakRefObject.cpp read; also in the seventh audit) |
| 2010962 | name of an image map area asked for its role, endless recursion | not security (read the diff, looked briefly at other names) |
| 2011649 | output length overflow in `RegExp.escape` on 32-bit | complete, no variants found (read escape, JSON quoting, replace, join, pad, toHex, toBase64, case conversion) |
| 2011802 | reparsing a module source with line 0 | not security |
| 2012018 | lookup in `SuppressDeletedProperty` could run script | complete, no variants found (read; seen in an earlier audit) |
| 2012606 | symbol and object keys confused in a hash match | complete, no variants found (read) |
| 2012609 | string flags lost when a string's representation is replaced | complete, no variants found (every representation change read) |
| 2013011 | endless recursion over an implicit anchor | not security (read only the diff) |
| 2013540 | `traverseError` unwrapped a wrapper nuked by script | complete, no variants found (whole writer read; `scnuke.js`, `apifuzz.js`). `DeadObjectProxy::getBuiltinClass` throws, so the writer's main loop can't confuse its two stacks |
| 2013546 | removal of a pref | not security |
| 2013549 | namespace slot of synthetic module environments | complete, no variants found (`modfuzz.js` with JSON and text modules) |
| 2013551 | range check of a GC parameter | complete, no variants found (read only the diff); parameter not reachable from pages |
| 2013560 | forced return at a yield | complete, no variants found (also covers the newer `AwaitThenYield`; `stepfuzz.js`) |
| 2013561 | symbols referenced by uncollected zones | complete; the code was replaced by per-zone symbols (bug 2075296); not examined again after the seventh audit |
| 2013562 | waitAsync promise resolved in the wrong realm | complete, no variants found (read; fuzzed in the seventh audit) |
| 2013565 | `ensureNonInline` copied too little of a resizable buffer | complete, no variants found (all of the copy, steal, realloc and detach paths read; `abfuzz.js`) |
| 2013569 | ShadowRealm handed the module loader a foreign promise | complete; ShadowRealm was removed, the release assertion in `HostLoadImportedModule` stays |
| 2013577 | senseless scope and policy in the `deserialize` testing function | not security (testing function); release assertion present |
| 2013582 | coverage flag stayed set after a failure | variant: see 2 |
| 2013594 | weak marking aborted halfway | complete, no variants found (read) |
| 2013595 | day limits in `MakeDay` | complete, no variants found (read the diff; `temp1.js`) |
| 2013597 | debugger initializes a global lexical behind the JIT's back | variant: see 1 |
| 2013599 | assertion on module status | not security (testing functions only); see the last ordinary bug |
| 2013604 | no stack check in `InnerModuleLoading` | complete, no variants found (the other recursive module walks have the check) |
| 2013605 | no stack check in function naming | complete, no variants found (`deep.js`, 53 kinds of nesting) |
| 2013606 | two frame iterations that disagree | complete, no variants found (`framefuzz.js`) |
| 2013607 | iterator and spread optimizations with other realms and debugger hooks | complete, no variants found (fuse users read; `stepfuzz.js`) |
| 2013608 | debugger told of a half-made promise | complete; the hook was removed |
| 2013612 | `Rooted<Realm*>` didn't keep the global alive | complete, no variants found (read only the diff) |
| 2015084 | data race on `nurseryOwned` | complete, no variants found (read only the diff) |
| 2015359 | macOS zeroes pages after `MADV_FREE_REUSE` | variant: weak lead (JIT code pages) |
| 2017622 | symbol edges at the start of gray weak marking | complete; replaced by bug 2075296; not examined again after the seventh audit |
| 2018075 | no write barrier in `BaseScript::swapData` | complete, no variants found (now `GCBuffer<T>`; the users of GC buffers looked at) |
| 2018464 | Temporal dates at the limits failed an assertion | not security (`temp1.js` clean) |
| 2018592 | uninitialized tail after `transfer()` | complete, no variants found (read; `abfuzz.js` compares all bytes with a model) |
| 2019811 | a star export of a synthetic module was resolved as if the module were cyclic | complete, no variants found (read; `modfuzz.js`) |

## Scripts

All in /home/at/tmp/secaudit8/work/js-gc-vm. They run in both shells, mostly as `timeout 60 ../../bin/js-dbg SCRIPT SEED SECONDS`; a clean run prints a line that starts with "ok" (exit status 3 only means that a promise rejection wasn't handled). `./runfuzz.sh SCRIPT SECONDS TAG SEED...` runs many seeds over eight sets of JIT and GC flags and keeps the logs of failures in logs/.

- `redecl1.js`, `redecl2.js`, `redecl3.js`, `redecl4.js EXPRESSION`, `redecl5.js N M` (N assignments before the function gets warm, M after): finding 1. `b2.py PAGE EXPRESSION` (with `web/redecl.html`; starts `srv.py` on port 30801 by itself): the same in the browser.
- `cov1.js 14 500`: finding 2.
- `stepfuzz.js`: one debugger, random steps, breakpoints and forced completions (27 seeds clean).
- `framefuzz.js`: three debuggers over three debuggees, evaluations in older frames (24 seeds clean). With `v redecl` after the seconds, it also runs into finding 1.
- `scnuke.js`: structured clone while getters nuke wrappers, detach and resize (28 seeds clean).
- `abfuzz.js`: ArrayBuffer operations against a model (25 seeds clean after I fixed the model).
- `modfuzz.js`: module graphs (24 seeds clean).
- `apifuzz.js`: every builtin with hostile conversions over three realms (41 seeds without a crash or assertion, but seeds 6 and 55 made no calls at all within their time under `--gc-zeal`; consumers of endless iterators are skipped).
- `delaz.js`: delazification strategies (12 seeds clean). `deep.js INDEX DEPTH`: nested sources. `temp1.js`: Temporal and Intl limits (5 seeds clean).
- `b1.py PAGE` with `web/w.html`, `web/w2.html`, `web/m1.html`: when promise jobs run during synchronous requests.

## Not covered

- Read only as diffs: 1973092, 2013011, 2013551, 2013612, 2015084. Not examined again after the seventh audit: 2013561 and 2017622; waitAsync wasn't fuzzed again either.
- Not reviewed: the DebugSession module (bug 2079375), `Promise.allKeyed` and the newer iterator helpers (only called by `apifuzz.js`).
- Nothing was tested on macOS or 32-bit systems, and the ASan browser wasn't used.
