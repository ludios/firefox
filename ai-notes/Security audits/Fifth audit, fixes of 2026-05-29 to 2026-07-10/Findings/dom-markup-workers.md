# dom-markup-workers

Tree: /home/at/tmp/secaudit4-src (prime 15afc8cb2a25). Upstream was compared at origin/main e98bc733c15b. Reproducers are in /home/at/tmp/secaudit5/work/dom-markup-workers/; run each with `timeout 60 python3 NAME.py ff` (or `ffdbg`). They use ports 30330 (marionette) and 30331-30332 (servers on 127.0.0.1; for the network tests, a pref makes 30331 count as a public address).

Nothing here is memory corruption. Findings 1 and 2 let a web page do something it should not; 3 and 4 are robustness bugs.

## 1. Violation reports and service worker updates skip the Local Network Access check

**CONFIRMED** (reproduced). **[WEB]**, no user action, all platforms. Severity: low to moderate. A public page can send blind requests to services on localhost, without the prompt; it can't read the answers.

**Original fix:** bug 1996495 (7ae63f93f524, 2ded9bc609cf, 57e636493fef): requests of workers had no parent address space, so they weren't checked. The fix takes it from the policy container of the worker's client.

**Variant:** three kinds of channel are opened with a principal only: no document, no client info. For them `LoadInfo::UpdateParentAddressSpaceInfo` (netwerk/base/LoadInfo.cpp:2094) says

    mParentIpAddressSpace =
        window ? window->GetIPAddressSpace() : nsILoadInfo::Local;

and `GetParentIPAddressSpace` (netwerk/base/nsNetUtil.cpp:4413) finds neither a WindowContext nor a policy container and returns that `Local`, from which every address may be reached (`nsHttpTransaction::AllowedToConnectToIpAddressSpace`).

- a. **CSP `report-uri`**: `nsCSPContext::SendReportsToURIs`, dom/security/nsCSPContext.cpp:1386, the branch without a document: `NS_NewChannel(getter_AddRefs(reportChannel), reportURI, mLoadingPrincipal, ...)`. Reached for violations in dedicated, shared and service workers, and for `frame-src` and `frame-ancestors`, which the parent process checks. A POST without a preflight; the page controls parts of the body (policy, blocked URL, sample). No cookies, redirects aren't followed.
- b. **Reporting API** (`Reporting-Endpoints` with CSP `report-to` and the other report types): `SendReports`, dom/reporting/ReportDeliver.cpp:117, fetches from a new sandbox global that has only the principal. Reached from documents and all kinds of workers. If the endpoint is cross-origin, OPTIONS goes first and the POST follows only if the server allows it. `http://127.0.0.1:PORT/` is accepted as an endpoint because it is potentially trustworthy.
- c. **Service worker update**: `CompareNetwork::Initialize`, dom/serviceworkers/ServiceWorkerScriptCache.cpp:686, `NS_NewChannel(getter_AddRefs(mChannel), uri, aPrincipal, secFlags, contentPolicyType, cookieJarSettings, nullptr, loadGroup, nullptr, mLoadFlags)`. Reached when a worker that called `importScripts("/x.js")` is updated and /x.js by then redirects to a local address: a GET. (For the main script redirects are forbidden.)

**Path (a):** a response with `Content-Security-Policy: connect-src 'none'; report-uri http://127.0.0.1:PORT/x` for a worker script -> the worker calls fetch() -> violation -> SendReportsToURIs without a document -> LoadInfo with `Local` -> the transaction is allowed.

**Reproduced:** report_lna.py (a in workers, b), worker_lna.py (a for framing), sw_update_lna.py (c). In each of them the direct fetch of the page was blocked, and so was the `report-uri` of a document for its own violations, which passes the document.

**Tried to refute:** mixed content blocking limits https pages to loopback addresses, which count as trustworthy; pages on http can also name private addresses (read, not tested). All other loads that I tried were blocked: in workers fetch, keepalive fetch, XHR, WebSocket, EventSource, FontFace, cache.add, dynamic import, importScripts, nested data: and blob: workers (worker_lna.py, sw_update_lna.py); loads that start in pagehide/unload or are redirected after their document is gone (unload_lna.py); favicon, manifest, preload, prefetch (icon_lna.py). WebTransport and notification icons sent nothing either, but the test doesn't prove that a check stopped them. The fork's commits about Local Network Access (ad3572bc9b64, 35f32ecd562b, 677eae9c9c91, af38db7f4413 and others) and the older reports don't mention these three.

**Upstream:** has it too (the same fallback in LoadInfo.cpp and the same code in nsCSPContext.cpp; ReportDeliver.cpp and ServiceWorkerScriptCache.cpp are identical).

**Fix:** (c) after creating the channel, `loadInfo->SetParentIpAddressSpace(...)` with `mRegistration->GetIPAddressSpace()`, as image/FetchDecodedImage.cpp does for push icons. (b) Store the address space of the reporting global in `ReportData` and set it on the request's channel. (a) Give nsCSPContext the address space of its policy container (or the client info of the worker) and set it on the report channel. More general: let the fallback be `Public` for content principals (not `Unknown`, which `IsLocalHostAccess` and `IsPrivateNetworkAccess` allow everything) and `Local` only for the system principal; that would also catch the next such caller, but needs a run of the LNA tests.

## 2. A service worker sees the subresources of cross-origin style sheets (bug 1201160: backed out, still open)

**CONFIRMED** (reproduced, sw_css.py). **[WEB]**, all platforms. Upstream rates it sec-moderate: an information leak from another site.

**State:** 596b0965fb77 landed on 2026-01-13, 909008cca9d4 reverted it on 2026-06-03, and the bug is open again. No fork commit covers it.

**What is open:** a page with a service worker loads `<link rel=stylesheet href=https://other/x.css>` without CORS. `cssRules` throws, but the page's worker gets a fetch event with the full URL of every `@import`, image and font in that sheet, which may depend on the user's cookies at the other site. `ServiceWorkerInterceptController::ShouldPrepareForIntercept` (dom/serviceworkers/ServiceWorkerInterceptController.cpp:64) decides for subresources only by `*aShouldIntercept = controller.ref().HandlesFetch();`, with an exception for media range requests only.

**The reverted fix was wrong too:** it tested the destination Style together with the triggering principal. So it skipped the cross-origin `<link>` sheet itself, which broke offline pages (bug 2029029), but not images and fonts inside such a sheet. Don't reland it as it is.

**Fix:** skip interception if the request is no-cors and the *triggering* principal of the load (for `@import`, images and fonts in a sheet this is the sheet's principal, see the comment at layout/style/Loader.cpp:1264) isn't subsumed by the loading principal. The `<link>` itself has the document as trigger and stays interceptable. The price: a site that caches a cross-origin no-cors sheet for offline use can no longer serve that sheet's fonts and images from its worker; with `crossorigin` it still can. That is a decision for the owner. I did not check what principal a sheet has that the worker itself answered with an opaque response.

**Related:** Resource Timing lists the fonts of such a sheet (seen in the same test); layout/style/Loader.cpp:1586 hides only imports (`SetReportResourceTiming(false)`). Upstream knows it: the web platform test no-entries-for-cross-origin-css-fetched is marked as failing.

## 3. clone() of one Response breaks another that shares its body stream

**CONFIRMED** (reproduced). **[WEB]**, all platforms. Severity: low: the tab crashes at a release assertion, or a body never ends. No memory unsafety found.

**Original fix:** bug 2005113 (c5c27e3b196b, 38e360c0d435): `clone()` replaces an input stream that can't be cloned with a copy; the ReadableStream that script already had still pointed at the old one. The fix makes the stream follow the replacement.

**Variant:** two bodies can share one native stream. `CreateAndInitializeAResponse` (dom/fetch/Response.cpp:270; the same in dom/fetch/Request.cpp:500):

    if (nsIInputStream* underlyingSource =
            readableStream.MaybeGetInputStreamIfUnread()) {
      bodyStream = underlyingSource;

After `r2 = new Response(r1.body)` both InternalResponses hold the same nsIInputStream, and neither stream is locked. `r1.clone()` -> `InternalResponse::Clone` -> `NS_CloneInputStream` -> `NS_AsyncCopy` starts to read the old stream on a background thread; `MaybeRebindReadableStreamBody` (dom/fetch/Fetch.cpp:1883) updates the shared ReadableStream and r1, but not r2's InternalResponse. `r2.text()` -> `FetchBody::ConsumeBody` -> `GetBody()` then reads the old stream at the same time as the copy.

**Effect:** body_share.py: the clone gets all 8388608 bytes and `r2.text()` never settles, while the control completes. body_share_loop.py: the tab crashes; the debug build shows `!link->mProcessingSegment (Only one thread may be processing a segment at a time)`, ipc/glue/DataPipe.cpp:316, which is a MOZ_RELEASE_ASSERT.

**Tried to refute worse:** DataPipeReceiver and the ReadStream of the Cache API guard their state with mutexes, so the two readers can only split the data or hit the assertion.

**Upstream:** has it too (Response.cpp is identical).

**Fix:** as in the spec, where `new Response(stream)` takes the stream over and clone() tees it. Smallest: when clone() replaced the input stream and script has the ReadableStream, lock the old ReadableStream and drop `mReadableStreamBody` instead of rebinding it, and let `ConsumeBody` reject if its ReadableStream is locked. `Response::CloneUnfiltered` (chrome only) lacks even the rebinding.

## 4. nsTreeSanitizer sanitizes the browser's own shadow trees

**CONFIRMED** (reproduced, ts1.py). **[WEB]** with a click (`navigator.clipboard.write()` of text/html), also paste and other users of nsTreeSanitizer such as Reader View. All platforms. Severity: low; not exploitable as far as I can see.

**Original fix:** bug 2049409 (23ddd2a35b65): the Sanitizer API changed the UA shadow tree of elements such as `<select>`, which their C++ code relies on. dom/security/sanitizer/Sanitizer.cpp:2305 now checks `shadow && !shadow->IsUAWidget()`.

**Variant:** the older sanitizer has no such check, dom/base/nsTreeSanitizer.cpp:1419:

    if (RefPtr<ShadowRoot> shadow = elt->GetShadowRoot()) {
      ...
      SanitizeChildren(shadow);

2b57d3c7506d (bug 2051256 part 2) added this after the original fix.

**Effect:** `slot` isn't on the allowlist, so the slots are removed. `<details>` shows only "Details" and its content is invisible. With `<select>`, a build with assertions stops at `slot->IsHTMLElement(nsGkAtoms::slot)`, dom/html/HTMLSelectElement.cpp:412. Without assertions the slot is null and the code copes: the slots' children move up, the picker is empty, and `MaybeSlotHostChild` returns early if there are no slots.

**Upstream:** has it too (the file is identical).

**Fix:** `if (RefPtr<ShadowRoot> shadow = elt->GetShadowRoot(); shadow && !shadow->IsUAWidget())`.

## Fix that is backed out: bug 2036601

c7d9cbd36dee checked in LoadInfoArgsToLoadInfo that the principals a content process sends fit its remote type; 8dd34b491a0f reverted it on 2026-07-02 and it hasn't relanded. ipc/glue/BackgroundUtils.cpp has no such check. The fork checks the loading and the triggering principal of HTTP channels and WebSockets itself (0cea85156d1d, `NeckoParent::IsValidLoadInfoFrom`; for the system principal see also 057eceeb8f2b). It is number 79 in known.md, so not a new finding. The other principals in `LoadInfoArgs`, such as the one to inherit, weren't examined.

## Weak leads

- dom/serviceworkers/ServiceWorkerScriptCache.cpp:1078: an update accepts a JSON MIME type for every imported script, also for classic importScripts(), unlike NetworkLoadHandler (rest of 2044063).
- `StructuredCloneBlob::Holder::ReadStructuredCloneInternal` checks blobOffset/blobCount only under FUZZING; otherwise a release assertion stops the reader. [CP], crash only; whether the parent reads such a holder was not verified.
- `nsParserUtils::Sanitize` with AllowComments returns `<noscript><!--</noscript><img src=x onerror=...>--></noscript>`, which is live if parsed with scripting on; I found no caller where that crosses a boundary.
- nsHTMLContentSerializer: inside script, style, noscript and noframes the attribute values of descendants aren't escaped either, and prefixes other than xml/xlink are dropped (`x:onclick` becomes `onclick`); copy encoder only.
- The check of WebTransport in workers for local addresses was only read (it depends on the policy container of the client), not tested against an HTTP/3 server.

## All bugs of the group

"Read" means the diff, the current code and the bug file where there is one; tests are named.

| Bug | What it was | Result |
|---|---|---|
| 1201160 | service worker sees subresources of cross-origin CSS | backed out, open: see 2 |
| 1996495 | requests of workers skip Local Network Access | variant: see 1 |
| 2005113 | body stream stale after clone() | variant: see 3 |
| 2025067 | XSLT exempt from strict-dynamic | complete, no variants found (strict_dynamic.py: 15 kinds of markup without a nonce, among them modulepreload, preload, SVG, srcdoc and XSLT; none ran a script) |
| 2026301 | worker script loading, request handles across threads | complete, no variants found |
| 2029840 | wrong namespace in UnsetAttr | complete, no variants found |
| 2036601 | principals in LoadInfoArgs not validated | backed out; the fork has its own check, see above |
| 2036929 | stream listener freed during its own callback | complete, no variants found (searched the member listener calls and ScopeExits in netwerk, dom, uriloader, image) |
| 2038476 | is attribute not escaped by the serializer | complete; weak leads |
| 2040696 | structured clone holder clean-up | complete; weak lead |
| 2041856 | custom element reactions in sanitizer/parser insertion | complete, no variants found (sanitizer.py: 3570 calls with 255 inputs and 7 configurations, no script, handler, javascript: navigation or href animation left) |
| 2041864 | page-icon: in privileged worker scripts | complete, no variants found |
| 2042058 | custom element state after is= is stripped | complete, no variants found |
| 2042268 | ObservableArray proxy keeps a raw pointer to a dead owner | complete, no variants found (three attributes: adoptedStyleSheets, phrases, channels) |
| 2043143 | test for 2042268 | tests only |
| 2043845 | FORCE_ALLOWED_DTD from content | complete, no variants found |
| 2044063 | MIME check of imported scripts | complete; weak lead |
| 2045396 | object loading in the parser runs script | complete; upstream closed it more broadly later (0f6a348263ae, a336f2fcea16), and so did the fork (c84f6f50ddb9) |
| 2045397 | cache load failure while the network load runs | complete; code reworked since |
| 2045417 | template handling in the tree builder | complete, no variants found |
| 2045496 | SVG animation of href, xlink namespace | complete, no variants found (sanitizer.py) |
| 2045513 | form owner in the tree builder | complete, no variants found |
| 2045514 | options collection with a raw select | complete, no variants found |
| 2045515 | manual slot assignment, raw back-pointers | complete, no variants found |
| 2045516 | SetBaseURI while pagehide runs script | complete, no variants found |
| 2045604 | print callback reaches the static clone | complete, no variants found (read; named frames of a clone aren't targetable, BrowsingContext::IsTargetable; no test) |
| 2046748 | base element in the sanitizer | complete, no variants found |
| 2049409 | sanitizer changes UA shadow trees | variant: see 4 |
| 2050430 | URLs in deprecation and policy reports not stripped | complete, no variants found (read all callers of ReportingUtils::Report and the CSP report; COEP/COOP reports don't exist, network error logging is off by default) |
