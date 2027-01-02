# Fixes: attr() taint, SRI, Xray expandos, SpiderMonkey, accessibility offsets

Working copy `~/tmp/ffperf-wk/s4-js` (branch `sec`), eight commits on e2b1800c89f8.

## Findings

- **M1** (attr() taint lost when a property gets registered during a transition): fixed in 51c81e7accdf. The reproducer goes through both places that the report names: with either half of the fix switched off (environment variables in a first build), the new WPT still got the private URL in background-image. First the cascade computes the transition's current value again, through the substitution of a value without references; then the keyframes of the running transition are computed again, through `CustomAnimatedValue::from_declaration`.
- Weak lead "interpolation keeps only one side's taint": fixed in 3b807d1c4136 (visible with an image-set() whose resolution depends on the number).
- Weak lead `link-parameters: param()`: left. The value only reaches env() in SVG images, which can't load anything from other places, and the property is behind a pref. Refusing tainted values would break honest `param(--c: attr(...))`.
- **M2** (duplicate hashes in integrity): fixed in 135c4ec71e47.
- **L1** (dead expando wrapper): fixed in 99ba9376ab2a, in getExpandoObjectInternal, which getPrototype, setPrototype, the property hooks and the cached slots of dom/bindings all go through. The JIT stubs aren't changed: their realm guard fails first.
- **D2** (stale environment with two debuggers): fixed in 48da0bdf1ae9.
- **D1** (locals of a dead continuation during a GC): fixed in 7b9932464d24 by finishing the GC before such a read, not with the weak pointer that the report suggests: JIT code moves stacks between continuation objects (suspend, cont.bind), so a back pointer would have to be kept up to date there. `DebugFrame::getLocal` isn't touched, so there's no conflict with upstream's 4ea2bf5d0fc1.
- Async generator that hangs after return() with a broken promise: fixed in 354c25503b0e. Without the loop, 100000 such calls would have recursed natively.
- **H2, H3, H4** (accessibility offsets): fixed in b420de317683. The offset is limited to the length of the text where the text is indexed (three functions in TextLeafRange.cpp, for all platforms), and not in the constructor of TextLeafPoint: for accessibles in the same process, line starts come from layout and can briefly be beyond the accessible's text, and code that walks from line to line would then never end. Negative offsets become 0 in the constructor. Caret events for something that isn't a HyperText are ignored, a negative selection is skipped, and nothing new ends the content process. Also: Android's caret handler dereferenced a null pointer for such an event, and the lookup of a character's rectangle could hit a bounds check (safe crash) with an odd array from the content process.

## Tests on unfixed builds

A copy of rb1231 with the new tests in place (`s4-js-base` on aclank), and the shells in `~/tmp/secaudit4/bin`. All new tests fail there:

- `attr-security-transition-register.html`: the private URL is in background-image. `attr-security-transition-to-tainted.html`: background-image is an image-set() instead of none.
- `test_resource_cache_integrity.html` (duplicate_hashes): the content process crashes.
- `test_xray_dead_expando.js`: SIGSEGV of xpcshell.
- `browser_textleafpoint.js` (testInvalidOffsets): SIGSEGV of the parent process.
- `debug-stale-cont-env-gc.js`: fails (by GC state: Prepare gives a wrong value, Mark and Sweep crash). `debug-stale-cont-env-two-debuggers.js`: crashes. `async-gen-broken-promise.js`: fails.

## Tests on the fixed build

- jit-tests, debug shell: wasm/js-promise-integration, wasm/stack-switching, async, debug, gc, generators, saved-stacks: 2711 pass. Optimized shell: wasm, async, debug, gc, generators: 8661 pass. test262 async generators and for-await-of, debug shell: 2330 pass.
- With the first build (same source, plus the switches): WPT css/css-values/attr-*, css-properties-values-api, css-transitions, css-variables, subresource-integrity: nothing unexpected. xpcshell js/xpconnect/tests/unit, mochitests of SRI and the style sheet cache, xpconnect and dom/bindings (plain and chrome), all of accessible/tests/browser: only js/xpconnect/tests/mochitest/test_bug993423.html times out, on rb1231 too.

- Final build (`exit 0`, the switches removed): all of accessible/tests/mochitest (flavor a11y, 293 files), accessible/tests/browser/text, the new xpcshell test and test_xray_instanceof.js, test_resource_cache_integrity.html, WPT attr-security, css-properties-values-api, css-animations. Unexpected: textattrs/test_general.html, tree/test_applicationacc.xhtml, events/test_focus_autocomplete.xhtml and css-animations/transform-animation-update-rotated-clip.html, all four with the same results on rb1231.
- Reproducers of the audit, with the first fixed build and the fixed shells: taint1.html loads nothing private (the unfixed browser made 30 requests), sri3.html doesn't crash and sri4.html and sri3.html?ctl behave as before, n60.py (getPrototypeOf, setPrototypeOf, a property) and x3.py don't crash, t-a11y.py gives the right boundaries for the offsets 900, 1500000000 and -5; env1.js two, env3.js, env5.js (Mark, Sweep) get the "optimized out" object, ag3.js settles.

## Can't be tested here

The forged caret and selection messages, and the use of old offsets by VoiceOver and TalkBack: read only. The shared code that they reach is tested through nsIAccessibleTextLeafPoint.

## Behaviour changes

- Repeated hashes in an integrity attribute count once.
- A debugger that reads a local of a suspended wasm frame during a GC finishes that GC, which can take a moment.
- Between the removal of an iframe and the death of its window's Xray, a content script gets "can't access dead object" instead of a crash.
- The interpolated value of a registered custom property can't be used in a url() or image-set() if either side comes from attr().

## Left behind

On aclank `~/tmp/ffperf-wk/s4-js-shell` (source with both fixed shells, obj-js and obj-jsdbg); here `~/tmp/secaudit4/work/fix-js/` (scripts, shells).
