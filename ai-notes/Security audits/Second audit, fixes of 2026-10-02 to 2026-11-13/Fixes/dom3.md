# dom3: fixes in DOM, SVG, WebXR, workers and the JS engine

Working copy `~/tmp/ffperf-wk/sec-dom3`, branch `sec`, base 3e6740940888.

## Commits

1. 8f4f41bb924b Compile event handlers before listing the listeners of a target (dom-core 1)
2. 4390b5cd9e4e WebXR: keep the layer and sessions alive while callbacks run (dom-core 2)
3. 4ddd664fc4f0 Revalidate shared scripts, sheets and images for most Vary headers (dom-core 3)
4. 1ad80f2634df Don't clone the nodes that <svg:use> forbids (dom-markup 1, origin-policy-ipc 5)
5. 4266d853e60f Don't register inline event handlers on clones for <svg:use> (the same)
6. 948a2573acf3 Ignore javascript: links that <svg:use> cloned from another document (weak lead)
7. 0f96b0c99c95 Don't attach Xray stubs for symbols that the expando can have (js-gc-wasm-vm 2)
8. 9ef7d38d79cf Run a worker's debugger in interrupts only in Atomics.wait (js-gc-wasm-vm 1)
9. e0c224397bed Don't call onStep handlers from interrupts that can't run script (found on the way)
10. cf36f881bf00 Web MIDI: hold the port's actor while script can run (weak lead)
11. e0ac78892a77 Popover: don't crash if script in focus events removes the popover (weak lead)

Second round, on top of these:

12. 3621ef1d63f2 Mark links that <svg:use> cloned from another document (corrects 6)
13. da7631b6e87f Web MIDI: stop if the port's actor is gone after settling a promise (corrects 10)
14. 994d888c8118 Revalidate shared scripts, sheets and images for Sec-Fetch-Site too (corrects 3)
15. b00604f127d4 List a support file of browser_WorkerDebugger_busy.js
16. a0f05f821991 Handle interrupts that come just before Atomics.wait blocks (needed by 8, found by running its test alone)

## Second round

- `javascript:` links in `<use>` clones: a click listener that gives the `<use>` another href took the clone out of the tree, and the link ran in the page; the extended test shows it without the fix, for href and xlink:href. Now SVGAElement::CopyInnerTo marks the clone. A change of the source makes a new clone, so nothing is synchronized into a marked one, and since the mark is on the element and not on the attribute, `<animate>` and `<set>` are covered.
- Web MIDI: right, State() etc. dereferenced a null Port(). FireStateChangeEvent returns then. No test.
- Sec-Fetch-Site: right, the exception is gone. Reuse is decided at three places, so a check of the triggering principal there isn't easy. It costs no request: with "Vary: Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site" and max-age, three documents of one origin made one request each for the sheet and the image, since the HTTP cache compares the header.
- Origin: left ignored. A CORS request takes it from the loading principal, except if an extension triggers it, and images compare the triggering principal then. "null" after redirects follows from the redirects of the same URL. A no-cors GET only sends Origin along with "Sec-Fetch-Storage-Access: inactive", and its response is opaque.
- Interrupts before Atomics.wait: browser_WorkerDebugger_busy.js, alone, once took 60 s and failed (1 of 27 runs). requestInterrupt only wakes a thread that is already blocked, and Atomics.wait didn't look for a pending interrupt, so the debugger's timer got stuck. The defect is upstream's and could also swallow the interrupt of worker.terminate(), but since 8 the debugger depends on it. The new jit-test fails without the fix ("timed-out" instead of "ok").
- Message of e0c224397bed, corrected sentence: "The invokeInterruptCallback function of the shell allows script, since it is a call like any other and tests of the debugger depend on that."

## Findings

- dom-core 1 (GetListenerInfo): fixed. The proposed script blocker would not have been enough: when AutoJSAPI reports an exception, the engine reads `name` and `message` of the error at once, so a getter that the page put on `SyntaxError.prototype` runs even under a script blocker. So all handlers are compiled first, and the infos are taken after that.
- dom-core 2 (XRSession::StartFrame): fixed, with the same mistake in `VRDisplayClient::FireEvents` and `XRInputSourceArray::Clear`.
- dom-core 3 (Vary): fixed without a reland. The reland was backed out for slower page loads, because it revalidated for "Vary: Accept-Encoding" too. Decision per header:
  - `accept-encoding`, `available-dictionary`: ignored, they only select the coding of the body, which the caches keep decoded.
  - `accept`, `sec-fetch-dest`, `sec-fetch-mode`, `origin`, `access-control-request-*`: ignored for subresources, since they follow from the kind of cache, the CORS mode and the principal of the document, which are in the key. Not ignored for image documents, which share entries with images but send the headers of a navigation.
  - `sec-fetch-site`: revalidated (since 14).
  - everything else (`referer`, `user-agent`, `accept-language`, `cookie`, unknown ones, `*`): revalidated.
  - 918 cacheable subresources of 48 popular front pages: accept-encoding 542, origin 97, accept 53, sec-fetch-* on fonts.googleapis.com; revalidated now: x-user-state 16, sec-ch-prefers-color-scheme 15, user-agent 3. So the common cases keep their speed.
- dom-markup 1 and origin-policy-ipc 5 (`<svg:use>`): fixed at both roots. Forbidden nodes aren't cloned at all, and no inline handler is registered on a clone. Weak lead about `javascript:` links in clones of another document: fixed.
- js-gc-wasm-vm 1 (console and busy worker): the runnables stay queued, except in `Atomics.wait`. Always allowing script isn't safe: Ion's interrupt check has no aliases, and natives (`TypedArrayJoinKernel`, JSON) rely on state that script can change. Always leaving them queued isn't possible: bug 1821250 added the interrupts so that the DevTools work with a worker that is blocked in `Atomics.wait`, and nothing there relies on such state. The same assertion could be hit with an `onStep` handler at an interrupt: fixed in a commit of its own.
- js-gc-wasm-vm 2 (IsXrayExpandoProperty): fixed.

## Written, then dropped

The owner wants no fixes for really low-impact defects. These were written and built, but aren't committed; the patch is `work/dom3/dropped.patch`:

- WebTransport: a getStats promise might never settle if script calls getStats while the connection closes. No test possible without a server.
- FedCM: indexes from the browser's own prompts were checked with `>` instead of `>=`. The pref is off.
- Both sanitizers and processing instructions: only matters with `dom.template-for.enabled`, which is off.
- Strong references in innerText, AutoActiveConstructorRegistry and XSLT: no way to reach freed memory is known.
- ClientManagerService::RemoveSource removes another source's entry with the same ID, and null checks in RemoteAccessible and DocAccessibleParent: only a compromised process, and at most a crash of the parent.

## Weak leads left

- UpdateScrollbarActivity: lay2's directory, and no path for script found.
- ContainerTimingRecordMap: pref off.
- `ClientSourceParent::RecvInheritController`, `ServiceWorkerRegistrationParent::RecvUpdate`, WebAuthn checks in the child, FedCM checks of pref and activation, `GetTokenFromPopup`: only a compromised process, and each needs a design. `RecvPreventSilentAccess` can legitimately be called with the pref off.
- Accessibility `AccAttributes` recursion, `PruneRelationsOnShutdown`, table spans: only a compromised process can crash the parent with them.
- FetchCompleteRunnable null request, ImageDocument null `mImageContent`, `InvokeReactions`: not shown to be reachable, and a null dereference at most.
- `nsXMLContentSerializer::SerializeAttr` doesn't escape `<` in handlers and `javascript:` attributes: gives ill-formed XML, isn't a security defect, and a fix changes saved files.
- AppendAtLocation / AbortNodeInsertion: harmless. txXPathNodeUtils stale index: safe crash. DOMSVG*List after OOM: bounds are checked. `Document::mOpenDialogs`: all paths remove their entries.
- readSavedFrameHeader principals: leaks on corrupt data only. Array key "length": no broken state found.

## Tests

Build: browser from the committed tree on aclank (exit 0), and a debug JS shell from the same tree (`obj-jsdbg`). "Without the fixes" is `dom3-base` there: a copy of `sec-fin` with only my test files added.

- New tests: all pass, and each fails without its fix. The listener, WebXR and popover tests crash there, the worker test hangs (crashed tab), the others fail in the checks for the defect. `Frame-onStep-interrupt.js` was checked against `/tmp/secvar/bin/js-{opt,dbg}`, which it crashes. Web MIDI has no test.
- jit-test `debug atomics basic wasm cacheir proxy saved-stacks sharedbuf async`: 9659 pass, 0 fail. jstests Atomics: 389 pass, 0 fail.
- xpcshell js/xpconnect/tests/unit and parser/xml/test/unit: nothing unexpected.
- Crashtests of dom/html, dom/svg, layout/svg, dom/workers (502 pass), dom/vr with OpenGL: nothing unexpected.
- Browser tests of the script and sheet caches, dom/tests/browser, dom/workers, dom/midi: only browser_bug1236512.js fails, also without the fixes.
- Plain mochitests of dom/svg, image, dom/workers, dom/midi and others (247): only image/test/mochitest/test_bug1132427.html fails, also without the fixes.
- DevTools tests of workers (24) and of the inspector's event listeners (20): only browser_webconsole_worker_promise_error.js fails (its worklet half), also without the fixes. browser_dbg-browser-toolbox-workers.js needs 3 minutes on both.
- layout/reftests/svg: 1770 pass, 5 unexpected (textpath-transform-zoom, text-shadow, dynamic-text-shadow, box-decoration-break-01 and -03; none has a <use>); the same 5 without the fixes.
- WPT svg/struct, svg/linking, webxr, popovers, trusted-types, workers/interfaces, dom/nodes: 27281 of 27295 checks as expected. The 13 unexpected ones are all in webxr/idlharness.https.window.html, which needs a WebGL context, and this headless run had none (not run without the fixes).
- `mochitest --flavor chrome dom/workers/test`: nothing unexpected. (It only hangs with `--timeout-as-pass` and `--max-timeouts`.)
- Second round, on a build with 12 to 15: the tests of `<use>`, of the caches and of dom/midi, the chrome tests of dom/workers, and WPT svg/linking and svg/struct: nothing unexpected. The new parts of the tests for 12 and 14 fail without the fixes. With 16 too: jit-test `debug atomics basic wasm sharedbuf async` 9101 pass, jstests `Atomics shell` 398 pass, 0 fail (debug shell); browser_WorkerDebugger_busy.js alone passes 41 of 41 times, and all of dom/workers/test (plain, browser, chrome) passes on the final build.

Reproducers of the findings, on both builds: WebXR, Vary (Referer), `<use>` (5 pages), the console with a busy worker (it now answers when the loop ends) and the Xray symbol work without the fixes and no longer with them. The one for GetListenerInfo timed out on aclank on both builds, even in its control mode, so only the mochitest shows that fix.

## New, not fixed

- When AutoJSAPI reports an exception, getters on the page's error prototypes run synchronously, even under a script blocker. The coordinator has a commit for that.

## Changes that can be noticed

- The console and debugger of a worker in a busy loop answer when the loop ends or the worker blocks in `Atomics.wait`. Previously, the tab crashed.
- Scripts and sheets with e.g. "Vary: Referer" or "Vary: User-Agent" aren't reused from memory by other documents, and images are revalidated.
- `javascript:` links in `<use>` clones of another document do nothing.
- The deprecation warning about inline handlers in `<use>` now appears when the element is cloned, not when the event fires.
- With svg.use-element.block-inline-event-handlers off (the default outside Nightly), handlers on allowed SVG elements in clones, also of another document of the same origin, still run as before.
