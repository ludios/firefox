# dom-core: variant analysis

HEAD d126de8347ce, upstream origin/main 878c1c96d855. Reproducers ran in the existing optimized build `~/tmp/ffperf-dev/obj-perf/dist/bin/firefox` (its source is at 9506766bc005, 2026-12-25 04:13, not HEAD; the code of each finding was read at HEAD). Pages and logs are in `/tmp/secvar/work/dom-core/`. Nothing in the repository was changed.

## 1. Requests of workers in third-party frames get the site's unpartitioned cookies (bug 2087711, backed out and never relanded)

**CONFIRMED** (reproduced with the default cookie prefs). Severity guess: moderate. It gets around the cookie partitioning that `network.cookie.cookieBehavior = 5` promises, so an embedded tracker can link visits on different sites; no memory safety or cross-origin read is involved.

- Original fix: a2b50b324e20 (2026-12-17), "Propagate the worker's third-party context to XHR, WebSocket and imported script channels". Reverted the same day by 796c8ea6aee2 "for causing wpt failures". No later commit for the bug in origin/main.
- At HEAD:
  - `XMLHttpRequestMainThread::CreateChannel` (dom/xhr/XMLHttpRequestMainThread.cpp, ~2700-2718) sets only `SetAssociatedBrowsingContextID` on the load info of a worker's XHR.
  - `WebSocketImpl::InitializeConnection` (dom/websocket/WebSocket.cpp, ~1918-1932): the same.
  - `WorkerScriptLoader::LoadScript` (dom/workers/ScriptLoader.cpp, ~1025-1031) sets `SetIsInThirdPartyContext(true)` for scripts below the top level only `if (!principal->OriginAttributesRef().mPartitionKey.IsEmpty())`. A normal third-party frame has the regular principal with an empty partition key, so this doesn't happen. Static imports of module workers go through the same function (read, not run).
- Path: third-party frame -> `new Worker()` -> sync or async XHR / `new WebSocket()` / `importScripts()` -> channel without document, whose `LoadInfo` has `mIsInThirdPartyContext == false` -> `ThirdPartyUtil::IsThirdPartyChannel` (dom/base/ThirdPartyUtil.cpp:319, `parentIsThird = loadInfo->GetIsInThirdPartyContext()`) says first party -> the cookie service uses the unpartitioned jar.
- Reproduction (`echo.py`, `fresh.sh`; the same in both frames of a run with a new profile, and in two earlier runs with a reused one): visit http://127.0.0.1:18766/set, which sets `fp=firstparty`; go to http://localhost:18766/top, which embeds a frame from 127.0.0.1. The Cookie headers that the server received from the frame:

      window fetch, window XHR, window WebSocket, worker fetch, worker EventSource   (none)
      worker XHR             fp=firstparty
      worker WebSocket       fp=firstparty
      worker importScripts   fp=firstparty

- Tried to refute: the window's requests and the worker's fetch() in the same frame are the control, and they get no cookies, so no storage access heuristic was at work. In one run with a reused profile, a frame that session restore had probably loaded again got no cookies from the worker either; I didn't find out why. Not tested: Set-Cookie in the responses, `SameSite=Lax` cookies.
- Fix: reland a2b50b324e20, after finding which wpt expectations it changes. No fork commit touches these files.
- The report of the group origin-policy-ipc has the same revert as its F8.

## 2. Streaming HTML parser: the sanitizer state keeps raw pointers to nodes that script can free between two chunks (sibling of 2105896)

**CONFIRMED** (content process crashes on freed memory). Severity guess: high as a bug class (use-after-free of a DOM node from page script), but only with `dom.template-for.enabled`, which is false by default outside of fuzzing builds (StaticPrefList.yaml). So nothing to fear today, but it must be fixed before the pref is turned on.

- Original fix: 4deed7540928 (bug 2105896) made only the pointer to the `Sanitizer` itself a RefPtr.
- Variant: `nsHtml5TreeBuilder::SanitizerState` (parser/html/nsHtml5TreeBuilderCppSupplement.h):

      struct Location { nsIContent* mParent = nullptr; nsIContent* mBefore = nullptr; };
      struct Dropped { ...  Location mLocation; };
      // Raw pointers: every element the tree builder creates is kept alive for the
      // whole parse by nsHtml5DocumentBuilder::HoldElement(), so an entry can
      // neither dangle nor be matched by a later element at the same address.

  The comment is true for elements that the parser made. But `mLocation.mParent` can be any node: `FosterLocation()` takes the table's parent in the live tree, and `ResolvePatchingLocation()` the target of a `<template for>`. Nobody holds these.
- Path: `Element.streamAppendHTMLUnsafe({sanitizer: {replaceWithChildrenElements: ["b"]}})` -> write `<table>` -> script moves the table into its own element X -> write `<b>` -> `SanitizedFosterParentChild` -> `ResolveLocationForChild` records {X, table} for the dropped `<b>` -> script takes the table out of X and drops X, which is freed -> write text -> `SanitizedAppendCharacters` -> `LocationFor(b)`: `mBefore->GetParent() != mParent`, so it only clears `mBefore` and returns X -> `AppendText` -> `ResolvePatchingLocation(X)` reads the freed node; without the crash, it would insert into it.
- Reproduction: `foster.html`. The content process gets a general protection fault at `nsHtml5TreeOperation::AppendText` / `ResolvePatchingLocation` (nsHtml5TreeOperation.cpp:355). `foster_control.html` is the same page with a reference to X kept: no crash.
- One-shot parses (setHTML, innerHTML) aren't affected, because no script runs during them.
- Refuted on the way: `formPointer`, an ancestor `<form>` that nobody holds either, does dangle, but fragment parsing never dereferences it (`!form || fragment || isTemplateContents() ? nullptr : form`); it's only compared to null.
- Fix: make both members of the `Location` in `Dropped` strong (`RefPtr<nsIContent>`), and correct the comment.

## 3. `streamAppendHTMLUnsafe()` ignores Trusted Types

**CONFIRMED** (reproduced). Severity guess: moderate if the feature were on (bypass of `require-trusted-types-for 'script'`); same pref as finding 2, off by default.

- `Element::StreamAppendHTMLUnsafe` (dom/base/Element.cpp), `ShadowRoot::StreamAppendHTMLUnsafe` (dom/base/ShadowRoot.cpp) and `HTMLStreamingSink::WriteCallbackImpl` (dom/base/nsContentUtils.cpp) never call `TrustedTypeUtils`. The sink turns each chunk into a string and parses it. The other sinks added with the feature (append/prepend/before/after/replaceWithHTMLUnsafe) all go through `GetCompliantHTMLForInsertion`.
- Reproduction `tt.html`, with the CSP in a meta element: `appendHTMLUnsafe` and `setHTMLUnsafe` throw a TypeError; writing `<img src="data:x" onerror="mark()">` to the stream works and the handler runs.
- Upstream knows: `testing/web-platform/meta/domparsing/all-stream-methods-with-trusted-types-no-policy.html.ini` lists "streamAppendHTMLUnsafe with trusted types and no default policy throws" as FAIL.
- Fix: throw a TypeError in both methods if Trusted Types are enforced and no default policy allows it, as that test expects; before the pref is turned on.

## 4. Script can still read the fragment directive of the URL (incomplete fix of 2096069)

**CONFIRMED** (both reproduced). Severity guess: low (privacy). `#:~:text=...` can be a quote of what the user searched for or was sent, and Firefox hides it from the page everywhere else.

- Original fix: 8dbc3fe29d47 and f851d0715f08 strip it from `NavigationDestination.url` and `NavigationHistoryEntry.url`.
- Variant a: `nsGlobalWindowInner::DispatchAsyncHashchange` (dom/base/nsGlobalWindowInner.cpp) uses `aOldURI->GetSpec(oldSpec)` and `aNewURI->GetSpec(newSpec)`. `nsDocShell` passes its `mCurrentURI`, which still has the directive. So a page that was opened with one only has to do `location.hash = "x"`. `hash.html#:~:text=secretword`: document.URL, location.href, baseURI and the navigation entries have no directive, but `event.oldURL` is `...hash.html#:~:text=secretword`.
- Variant b: `GetIPCInternalRequest` (dom/serviceworkers/ServiceWorkerPrivate.cpp, ~325) passes `uri->GetRef(fragment)` on, so `FetchEvent.request.url` of a navigation has the directive (`www/sw.js`, `www/index.html`).
- Checked and fine: `Client.url` (uses the document's original URI, which is set after stripping), performance entries, `Error.stack`, CSP reports (they strip the fragment). I didn't look up what the specification says about variant b.
- Fix: `FragmentDirective::GetSpecIgnoringFragmentDirective` for both specs in a; `ParseAndRemoveFragmentDirectiveFromFragmentString(fragment)` in b.

## Weak leads

- `ScriptLoader::ProcessExternalScript`: for a finished request of a parser-inserted script (`FROM_PARSER_NETWORK`) it calls `ProcessRequest` without the `IsSafeToRunScript()` check that 2093663 (a336f2fcea16) added to `ProcessInlineScript`. Missing link: how the network parser would run while a script blocker is on the stack.
- `nsDOMMutationObserver` binds to its target with a raw `mTarget` (dom/base/nsDOMMutationObserver.cpp:121); not traced through every way to unlink a target.
- Classes that keep their wrapper alive and have other `JS::Heap` members lose their JS holder when Unlink calls `ReleaseWrapper`; no class found where something reads such a member afterwards.
- Serializers: an attribute prefix may contain `=` with the relaxed DOM names; `nsHTMLContentSerializer` writes attribute values raw while `mDisableEntityEncoding` is set (elements inside noscript, noframes etc.); `AppendDoctype` can't quote a public ID with both kinds of quotes. No path to injected markup found in any of them.
- `Console`: `%<huge number>d` in a format string overflows an int or makes a huge padding. Hurts only the page itself.
- Fullscreen: the mochitest for the pagehide case (608df5ae5648, bug 2091113) was backed out (85b0cc8df69a "Document.cpp related failures") and not relanded, so an assertion may still fail there. `ExitFullscreenInDocTree` and `ResetFullscreen` look right.

## Every bug of the group

| Bug | What it was | Result |
|---|---|---|
| 2072527 | external resource documents could load and run too much | complete, no variants found |
| 2073032 | anonymous content missing in print clones | not security; read only the diff (landed again as 8880894c7e6f) |
| 2073657 | failed structured clone read left transferables behind | complete, no variants found (all TakeTransferredPorts users read) |
| 2074197 | SVG tear-off table entry outlived its element | complete, no variants found |
| 2075981 | test only | not security |
| 2079227 | autofill opened by programmatic focus | not examined, because it's front-end behavior; saw only the list of files |
| 2079678 | wrong custom element registry in the parser | not security; read only the diff |
| 2082119 | import map error reported when script can't run | complete, read only the diff |
| 2083027 | DropJSObjects called too early in Unlink | complete, no variants found (all callers read) |
| 2083894 | push records of `example.com.test` matched `example.com` | complete; same key range pattern not found elsewhere in dom/, services/, extensions |
| 2083990 | serializer escaping | complete, weak leads only |
| 2084457 | permissions policy of `<object>` not refreshed | complete, read only the diff |
| 2084492 | BOM handling in TextEncoderStream | not security; read only the diff |
| 2085708 | script and style caches kept URLs that Safe Browsing now blocks | complete, read only the diff |
| 2086297 | radio group container freed while walked | complete, no variants found |
| 2087711 | third-party state of workers not passed on | variant: see 1 (fix backed out) |
| 2088645 | popover open again after the attribute was removed | complete, no variants found (show, hide and attribute code read) |
| 2088673 | selection ranges exposed native anonymous nodes | complete; read only the diff, other APIs not checked |
| 2089012 | cssparser skipped a backslash in a bad url() | complete (whole url() tokenizer read) |
| 2089022 | unchecked D-Bus reply of ModemManager | complete, read only the diff |
| 2090077 | custom element namespace, ignored exception | complete; a text search for other ignored JS API failures showed nothing useful |
| 2090122 | service worker objects stayed registered after Unlink | complete, no variants found |
| 2090133 | WebVTT cue elements created in the wrong place | complete, read only the diff |
| 2090134 | observation outlived an unlinked element | complete, no variants found |
| 2090149 | Console: pending exceptions | complete, no variants found (Console.cpp read in full) |
| 2090289 | XSLT result laid out with stale state | complete, read only the diff |
| 2090587 | GetGlobalJSObjectPreserveColor misuse | complete, no variants found |
| 2090631 | sync loop ran tasks of another loop | complete, no variants found |
| 2090661 | transferables of WebCodecs objects | not examined, because it's in dom/media; saw only the log |
| 2090662 | IndexedDB key extraction errors | complete; the fork's 34bd77abfb05 was read and doesn't weaken it |
| 2090667 | stale style data after moveBefore | not examined beyond the start of the diff (layout) |
| 2090897 | fullscreen state not reset | complete, but see the weak lead about its test |
| 2091113 | tests | not security; one test backed out, see weak leads |
| 2091178 | serializer escaping | complete, weak leads only |
| 2091646 | XSLT / XML sink | complete, read the diff |
| 2091703 | CSP check skipped when a module is reused | complete for script elements; import() of a module already in the map isn't checked either, which as far as I know is what the HTML specification says. Only "Part 1" has landed |
| 2093663 | inline script run when unsafe | complete, one weak lead |
| 2093674 | aria-owns relocation | complete, read only the diff |
| 2094158 | XSLT output insertion | replaced on purpose by 2102066 |
| 2094167 | OnStopRequest run when unsafe | complete, no variants found |
| 2095001 | wrong document unblocked after a transform | complete, read only the diff |
| 2095609 | parser insertion checks | complete; insertion helpers read at HEAD |
| 2095615 | Console: pending exceptions | complete, no variants found |
| 2095735 | module load failure left an exception | complete, read only the diff |
| 2095755 | font code used a WorkerPrivate off its thread | complete, read only the diff |
| 2095843 | feImage taint after cross-origin redirects | complete; every GetImagePrincipal user now also checks redirects |
| 2096069 | fragment directive readable by script | variant: see 4 |
| 2096117 | parser | complete, read only the diff |
| 2096550 | parser insertion | complete; insertion helpers read at HEAD |
| 2096558 | input shadow tree and stale styles | complete, read only the diff |
| 2097369 | wrong table in icu_collator comparison | not examined beyond the start of the diff |
| 2098762 | text directive scrolled to without permission | complete, read only the diff |
| 2098770, 2100426 | telemetry | not security; TrustedTypeUtils.cpp and the sinks were read, see 3 |
| 2098809 | parser | complete, read the diff |
| 2099451 | promise resolved when unsafe | complete, read only the diff |
| 2099844 | XUL allowed in resource documents | complete; the cached answer is computed after SetDisplayDocument |
| 2101062 | SMIL serial number overflow | complete, read only the diff; other 32-bit counters not checked |
| 2102066 | XSLT output insertion | complete, read the diff and txMozillaXMLOutput's insertions |
| 2102171 | tests | not security; not read |
| 2102700 | DoneCreatingElement as a parser operation | complete; a second call is harmless for the one element that can get it (button) |
| 2103959, 2105532 | observation outlived an unlinked element | complete, no variants found |
| 2105896 | parser kept a raw Sanitizer pointer | variant: see 2 |
| 2106839 | editing state changed on every DOM update | complete, read only the diff |
| 2106932 | structured clone read | complete, no variants found |
| 2107212 | serializer escaping in createContextualFragment | complete, weak leads only |

Fork commits read for weakening a fix: 34bd77abfb05, a06183071275, 4ccf1a0d2a2d, 22fb41577381. None does. Of 8f9925ed436d, ac7d76b89488, a886d4694bdd and c1195016be9f I read only the commit messages.
