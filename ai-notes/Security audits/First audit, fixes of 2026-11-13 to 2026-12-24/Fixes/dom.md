# dom

Working copy ~/tmp/ffperf-wk/sec-dom, branch `sec` (sec-dom2 is a symlink to it, for a second build on aclank). Eight commits on top of 8c8fbd5f298c, tree clean.

## Fixed

- Finding 2 of dom-core (raw pointers in SanitizerState): 3cf67d43235a. The recorded location (parent and next sibling) now holds references. Test parser/htmlparser/tests/mochitest/test_stream_sanitizer_replaced_location.html: on `ipc` it fails and then the content process gets SIGSEGV; it passes with the fix. foster.html survives.
- Finding 3 of dom-core (streamAppendHTMLUnsafe without Trusted Types): acf23d85bef6. New TrustedTypeUtils::CheckHTMLStreamSink. Tests: six existing WPT files in domparsing/, now with the preference on; 12 subtests pass that were expected failures, 11 of them still fail on `ipc` with the preference on. tt.html is blocked.
- Finding 4 of dom-core (fragment directive): 302580f0889d (hashchange) and 13c532e0ac26 (FetchEvent, navigations only). Two new WPT in scroll-to-text-fragment/, both fail on `ipc`. hash.html and www/ no longer show the directive; the page still scrolls to the text, with a response made by the service worker and with one from fetch(event.request).
- Finding 3 of 2-diffonly (cycles in the parser): 08ec75b5c382. Two new WPT in html/syntax/parsing/custom-element-reparenting-*: on `ipc` one crashes the content process and the other hangs, both pass with the fix. aa1, aa2, ds1, ds2, ds3 survive with the fix; aa1 and ds3 still end in signal 11 on `ipc`. The report's proposal CanInsert() would be wrong for AppendChildrenToNewParent: it lets a childless element through, and the clone can be the first child of the furthest block itself (custom-elements/append-children-to-new-parent-cycle.html covers that), so that place calls ContentIsHostIncludingDescendantOf() directly.
- Weak lead ScriptLoader::ProcessExternalScript: 75f8aaa4f716. No test: I know no way to get there while scripts can't run.
- Weak leads SavedFrame cycle and js::AsyncModuleExecutionRejected: 1bbeedbf7a67 and 6397a8c500cc. Built as a shell with assertions (sec-dom2/obj-jsdbg on aclank). The two new jit-tests fail in /tmp/secvar/bin/js-opt and js-dbg and pass in the fixed shell, also with gczeal 14, 2 and 7. jit-test modules, structured-clone, saved-stacks, promise, async: 680 pass; jstests (test262 modules, dynamic import, WeakRef; non262 extensions, module, Promise, async-functions): 2050 pass, no failure in either. The whole jit-test suite wasn't run to its end.

## Left or dropped

- CallIRGenerator::tryAttachCallHook argument limit: the IC fallback makes the same copy without a check, and values are pushed one at a time, so not attaching the stub changes no worst case.
- EnterJit argument limit against the stack margin: at worst the tab crashes on the guard page when it's already a few KB from the JS stack limit; same reason.
- WeakRef constructor and symbols: the set of kept objects is itself traced as a root, and no path runs a cycle collection before it is cleared.
- Document::AdoptNode and shadow roots (weak lead of 2-diffonly): dropped. The check protects nothing: AdoptNode removes the node, which destroys the iframe's browsing context, before it adopts it, and appendChild() of the same node into the inner document never reaches the check, because nsINode::InsertBefore removes the node first (ad3.html: adoptNode throws, appendChild right after it works). ad1.html and ad2.html ran without an assertion in the debug build. A stricter check would only make more pages throw than the specification does.

## Every other raw pointer the parser keeps between two chunks (finding 2)

Script runs only between chunks and when the update block at the end of a chunk ends, never inside one.

- Context node: held by HTMLStreamingSink::mTarget. mFragmentParseRoot and the fragment case's formPointer are only compared.
- Stack nodes, formatting elements, head/form pointers, scriptElement, template contents and declarative shadow roots: made by the parser, held by mOwnedElements (or by an element there).
- Foster parents: the network parser holds them in opGetFosterParent; the op-less builder looks them up again at each insertion.
- Template patching targets and markers: RefPtr. Clones of opShallowCloneInto are held.
- XML sinks: no raw node members.
- Side observation, not fixed: HTMLStreamingSink's cycle collection covers only mTarget, not the parser, so a stream that is never closed probably leaks its document (pref off by default). Read from the code, not measured: the sink reports mTarget but not mParser, and nsHtml5StringParser isn't cycle collected.

## Test runs

- WPT on sec-dom2 (html/syntax, the-template-element, custom-elements, shadow-dom/declarative, domparsing, sanitizer-api, dom/nodes, scroll-to-text-fragment; 49050 checks): 13 unexpected results after the metadata was synced, 11 reftests in html/syntax/charset and timeouts of customized-builtins/HTMLMediaElement.html and HTMLSourceElement.html. The same 13 on `ipc`. The charset tests have metadata that expects the failure on Ubuntu 24.04 with x11 only.
- WPT on sec-dom (trusted-types, sanitizer-api, service-workers/service-worker, browsing-the-web, the-script-element; 14683 checks): 22 unexpected, from known failures on `ipc` and from content process crashes in CacheWorkerRef::Notify, which the unchanged build has too and which policy.md covers.
- After the last change, on sec-dom2: parser/htmlparser/tests/mochitest 0 unexpected of 2255 checks; crashtests of parser/htmlparser, dom/html and dom/base exit 0.

## Review round

Review: r5-dom-net.txt. Commits on `rev` in ~/tmp/ffperf-wk/sec-dom, based on prime f16c626c214f.

Fixed:

- 1d6fb4b8a556: Stream that is never closed leaks (nsHtml5TreeBuilderCppSupplement.h:289): the sink reports the parser's builder, registry, sanitizer and recorded insertion locations to the cycle collector and cancels the stream on unlink. test_stream_unclosed_cycle.html: section and body are never collected on sec-final.
- 47fd2e17d0ed: opGetShadowRootFromHost checked the outer template instead of the element it patches (nsHtml5TreeOperation.cpp:1569). The op-less builder goes through appendElement, which already checked the right one. The new test hangs sec-final. A marker needs a quoted name: with <?marker name=m> nothing is patched, and the test doesn't reach the code.
- a770f39151a3: hashchange with oldURL === newURL still told a page about its text directive (nsGlobalWindowInner.cpp:4793): fixed in nsDocShell, where the hashes are compared. Only the event changes, not history. location.hash = location.hash never got here, because Location::SetHash returns early; location.href = "#a" or a link did.
- f7bb2a861cfc: Quadratic walk over SavedFrame parents, from 1bbeedbf7a67: 20000 frames that name one finished chain of 20000 as their parent took 5.3 s in the debug shell and 63 ms now. Not a flag for "still being read": frame A has its parent slot set as soon as the header of B is read, so the slot doesn't tell, and a flag would need more state. The reader's stack has the answer; each frame on it is looked at once.
- 28d2d3856ee7: GatherAvailableModuleAncestors() without recursion. In the old shell, neither the awaited module nor the last of its 20000 parents is fulfilled when the awaited promise resolves.

Real, but left:

- After #a:~:text=foo, navigating to #a still adds a history entry instead of replacing the current one, because mIdentical compares the hash with its directive. A page can see that in history.length (read from the code, not measured). Replacing would match the spec, but Back would no longer lead to the highlighted text, so it's a decision about behavior, not part of this fix.
- The jit-test saved-frame-cycle.js writes the clone as little-endian words. So do its neighbours allobjs.js and saved-frame-bad-column.js; no big-endian target here.
- CanInsert(x, x) is true: no caller can pass the same node twice. (Wrong: finding 4 in the third audit's `dom-markup-streams-workers.md`.)
- "Bugs 2091646 and 2098809" in the message of 08ec75b5c382 doesn't autolink: commits on prime aren't reworded.
- Text reviewer: wording, titles of tests, claims in messages of commits on prime. Only one comment said something false (the parser "inserts" a template that the test expects to be dropped); it's corrected in 47fd2e17d0ed. The logging in FragmentDirective (only with MOZ_LOG) and the section numbers in Modules.cpp are upstream's.

Wrong or on purpose:

- "In the URL of any other request, a page put it there" (ServiceWorkerPrivate.cpp): true also with redirects, because a request other than a navigation bypasses the service worker once it goes to the network (InterceptedHttpChannel.cpp, LOAD_BYPASS_SERVICE_WORKER).
- Use after free of the form pointer (getFormPointerForContext): every place that hands the form to a new element passes null when `fragment` is set, and the pointer is set there only for a fragment. It is compared with null, never dereferenced.
- ShadowRoot::StreamAppendHTMLUnsafe passing the host: the same as its three siblings; the comment at SetHTMLUnsafe says why. UA widgets don't call any of the four.
- `slow` for async-rejection-long-parent-chain.js: 3.3 s with --ion-eager --ion-offthread-compile=off --more-compartments in the debug shell. With the header, the test wouldn't run by default.

Tests: (sec-dom built on b11s, exit 0; JS shell with assertions, exit 0)

- jit-test modules, structured-clone, saved-stacks with --slow: 410 pass, 0 fail.
- parser/htmlparser/tests/mochitest: 2149 plain and 110 browser checks, 0 unexpected. docshell/test mochitest, iframesandbox, navigation: 1337 checks, 0 unexpected.
- WPT html/syntax/parsing, scroll-to-text-fragment, domparsing, the-template-element: 14170 checks, the only unexpected result was the first version of the new patching test, which passes since its marker is quoted.
- WPT history-traversal, scroll-to-fragid, html/browsers/history: 898 checks, 2 timeouts (location-ancestor-origins.sub.html, location-encoding-parse.html) while both browsers stalled at the same moment under load 60. Alone, both pass on this build and on `ipc`.
- The new tests on the unfixed code: the leak test and the hashchange subtest fail, the patching test hangs (all sec-final), the module test fails (old shell). The new case in saved-frame-cycle.js passed before too; the change there is about time.
