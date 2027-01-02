# dom-markup-workers

One finding, which needs a compromised content process. Nothing that web content alone can reach.

File and line references are for `/home/at/tmp/secaudit6-src` (726541c48b9e). Reproducers are in `/home/at/tmp/secaudit6/work/dom-markup-workers/`; run them there one at a time. They use ports 30630 (Marionette) and 30631-30633.

## 1. A compromised content process reads another site's pages through that site's service worker

- **CONFIRMED**: reproduced in `ff/firefox` (ctl.py), and every link read. **[CP]**, all platforms.
- **Severity guess: moderate to high.** It defeats site isolation for every site with a service worker that answers from the network or a cache, including what the site keeps only for a logged-in user. It needs code execution in a content process first, and the victim's service worker must have been registered earlier.
- **Original fixes:** the fork's check of what content processes ask for, `NeckoParent::IsValidLoadInfoFrom` (c99b043149fd), and 0841672134f7 for number 80 of known.md ("lets that site's service worker answer"). Both closed this for navigation flags only. Bug 2038803 (008bab1f0dff) is why the answer is then readable: a tainting that the service worker synthesized replaces the CORS and same-origin checks.
- **Upstream `origin/main` (249bbe33a9a0): yes**, by reading. It refuses document loads from a child too, but has the same rule for the two worker types, and no `IsValidLoadInfoFrom` and no `ChildMayReadResponse`.

**Variant.** For most requests the parent takes the service worker of the client. For a "non-subresource" request it takes the one of the *URL*, and these include two types that a content process may still send:

`nsContentUtils::IsNonSubresourceInternalPolicyType` (dom/base/nsContentUtils.cpp:11573):

    return aType == nsIContentPolicy::TYPE_DOCUMENT || … ||
           aType == nsIContentPolicy::TYPE_INTERNAL_WORKER ||
           aType == nsIContentPolicy::TYPE_INTERNAL_SHARED_WORKER;

`NeckoParent::IsValidLoadInfoFrom` (netwerk/ipc/NeckoParent.cpp:265) knows these types, but returns before it looks at them:

    if (nsContentSecurityManager::SecurityModeToRequestMode(
            aLoadInfo->GetSecurityMode()) != dom::RequestMode::No_cors) {
      return true;
    }
    switch (aLoadInfo->InternalContentPolicyType()) {
      case nsIContentPolicy::TYPE_INTERNAL_WORKER:
      case nsIContentPolicy::TYPE_INTERNAL_SHARED_WORKER:
        return false;

**Path.**
1. The process of attacker.test sends `PHttpChannelConstructor` for `http://victim.test/private` with its own principal as loading and triggering principal, type `TYPE_INTERNAL_WORKER` and mode `SEC_REQUIRE_CORS_INHERITS_SEC_CONTEXT`. `HttpChannelParent::DoAsyncOpen` refuses documents, subdocuments, objects and the navigation flags, not this type.
2. `ServiceWorkerInterceptController::ShouldPrepareForIntercept` (dom/serviceworkers/ServiceWorkerInterceptController.cpp:45) makes the principal from the URL of the channel. Nothing compares it with the loading principal. `ServiceWorkerManager::DispatchFetchEvent` (ServiceWorkerManager.cpp:2222) does the same: "non-subresource request means the URI contains the principal".
3. The partition comes from the `cookieJarSettings` that the child sent. With honest ones attacker.test gets its own partition, where the victim has no service worker. With cookie behaviour 0 in them it gets the unpartitioned registration.
4. The victim's worker sees a `fetch` event for its own URL. Its `fetch(e.request)` is same-origin, so it sends cookies, and its answer has basic tainting.
5. `FetchEventOpChild::StartSynthesizedResponse` marks the tainting as synthesized, `nsCORSListenerProxy` skips its check, and `nsContentSecurityManager::ChildMayReadResponse` (dom/security/nsContentSecurityManager.cpp:1611) returns true for `loadInfo->GetServiceWorkerTaintingSynthesized()`. The body goes to attacker.test's process.

**Reproducer:** `timeout 100 python3 ctl.py ff`. victim.test has a service worker with `respondWith(fetch(e.request))` and an HttpOnly cookie. A privileged script in attacker.test's content process plays the compromised process. The test uses http with `dom.serviceWorkers.testing.enabled`, as it has no certificate.

| request from attacker.test's process | cookieJarSettings | result |
|---|---|---|
| TYPE_FETCH, CORS (control) | honest | blocked |
| TYPE_INTERNAL_WORKER or TYPE_INTERNAL_SHARED_WORKER, CORS | honest | blocked |
| TYPE_FETCH, CORS (control) | forged | blocked |
| **TYPE_INTERNAL_WORKER, CORS** | forged | `SECRET sid=s3cret GET`, NS_OK |
| **TYPE_INTERNAL_WORKER, same-origin, `initialSecurityCheckDone` set** | forged | read too |
| **TYPE_INTERNAL_WORKER, CORS, own URL that redirects to the victim** | forged | read too |
| TYPE_FETCH, same-origin, `initialSecurityCheckDone` set (control) | forged | empty body |

The victim's SameSite=Lax and Strict cookies aren't sent; those without the attribute are. What the worker answers from a cache doesn't depend on cookies at all.

**Refutation attempts.** Subresources aren't affected: for them `GetClientRegistration` takes the client's own registration. Nor is a worker's `fetch()`: `FetchParent::RecvFetchOp` checks the principal and the client. `RecvRedirect2Verify` checks the controller and the client principals (bug 2033181), which `DoAsyncOpen` doesn't, but that gains nothing, because of `GetClientRegistration`. Validating `cookieJarSettings` alone wouldn't be enough: a registration that the victim made while framed by attacker.test is in the attacker's partition and would still answer.

**Minimal fix.** The real loads of these two types for http(s) URLs always have the same-origin mode, in `GetClassicSecFlags` and `GetModuleSecFlags` (dom/workers/ScriptLoader.cpp:370-440).
- In `ShouldPrepareForIntercept`, before the URL's principal is used: if the type is one of the two, don't intercept unless `loadInfo->GetLoadingPrincipal()->CheckMayLoad(aURI, false)` succeeds. This is the part that matters, because it also covers redirects and a forged `initialSecurityCheckDone`.
- In `IsValidLoadInfoFrom`, move the `switch` above the early return and require the same-origin mode and a same-origin URL for the two types.

## Weak leads

- **[second stage of an expat bug, mostly parent process] The sandbox of a compromised expat is used again for documents of other principals.** `RLBoxSandboxPool::PopOrCreate` (xpcom/base/RLBoxSandboxPool.cpp) gives out a used sandbox of the last 10 seconds without resetting its memory, and the one pool for expat is shared by all principals of the process. The parent parses XML from the web, for example in `OpenSearchParser.parseXMLData`; a chrome XHTML document that it parses next gets the same sandbox, whose output becomes the document. The baseline CSP limits what that can do. Not reproduced, and it needs memory corruption within expat first. Fix: don't put a sandbox back into the pool after a document without the system principal, or have a pool for each kind. Upstream has it.
- The follow-up that bug 2028319 left, a check for `NS_ERROR_HTMLPARSER_STOPPARSING` in the other handlers of `nsExpatDriver` (character data, comments, processing instructions, CDATA, doctype, XML declaration, start tags), isn't done, here or upstream. Both sinks cope with such calls: their stacks are checked for being empty and the text buffers are arrays now. Only the depth limit can be passed: `--mTagDepth` in `HandleEndElement` wraps below zero if a compromised expat sends end tags without start tags.
- **[local file]** `XULPersist::ApplyPersistentAttributesToElements` (dom/xul/XULPersist.cpp) still sets any attribute from xulstore.json, other than event handlers, on any element with an id, also if the element has no `persist` attribute. So `src` on a frame of browser.xhtml would be taken. Whoever can write xulstore.json can usually write prefs.js too. Fix: only take the attributes that `persist` lists.
- **[WEB]** The message of an uncaught `Error` in a cross-origin classic script without CORS isn't muted in `window.onerror`: `js::ErrorObject::getOrCreateErrorReport` (js/src/vm/ErrorObject.cpp:742) doesn't set `isMuted`. Known upstream: `muted-errors.sub.html` is marked as failing (swscript.py).

## What was tested without a finding

- **Response tainting** (swtaint.py): a page with its own service worker that answers with cross-origin responses in eight ways (redirect 302 and 307, no-cors, CORS, manual redirect, from the cache, wrapped in a new Response, cloned), asked for with fetch in each mode, XHR, images, scripts, style sheets, EventSource, JSON modules and workers, and from within a worker. Nothing of a cross-origin body, its size, status or URL was readable, other than the error message above.
- By reading only: navigation preload (the request has the principal of the URL, its answer goes only to that site's worker), 206 and 416 answers (`FetchEventOpChild::StartSynthesizedResponse` refuses opaque ones without a Range request) and media that mixes range responses of several origins (`ChannelMediaResource::UpdatePrincipal` stops the load). Fonts, text tracks and XSLT behind a service worker weren't tested.
- **CSP of workers** (csp.py): dedicated, shared and nested workers from blob: and data: URLs, classic and module, made by the page, about:blank (initial and navigated), srcdoc, blob: and data: documents, `javascript:` URLs, `document.open()`, sandboxed and removed frames. With `connect-src 'none'` no request reached the server and `eval` was blocked; without a CSP all arrived. Constructors kept over a navigation throw.
- **Kept APIs of a discarded window** (kept.py 0, 2, 3): fetch (also keepalive), XHR, EventSource, WebSocket, sendBeacon, images, `import()`, `addModule`, FontFace, WebTransport, `cache.add`, script and form elements. No request.
- No https server was used, so mixed content and upgrade-insecure-requests (2004804) are by reading only.

## Table

| Bug | Phrase | Result |
|---|---|---|
| 1767455 | web-accessible extension URLs as workers | complete, no variants found |
| 1960363 | CSP of the pdf.js viewer | complete, no variants found (desktop, GeckoView and the embed fallback have one; `resource://pdf.js/` isn't accessible to content, so its exemption from CSP is of no use to pages) |
| 1996495 | Local Network Access of workers | variant: known, 5G1 and number 92; the rest complete (read) |
| 2004804 | mixed content with null principals | complete, no variants found (read, not tested) |
| 2005113 | cloned bodies | variant: known, 5G3; the rest complete |
| 2023545 | BYOB respond() | complete, no variants found beyond the null dereferences that the third audit has |
| 2024439 | InternalHeaders changed after respondWith | complete (finished by 2082192); no variants found |
| 2025956 | ErrorResult reference in the worker loader | complete, no variants found |
| 2025960 | WorkerDebugger runnables | complete, no variants found |
| 2028319 | text buffers of the XML and XUL sinks | complete as to memory safety; the follow-up isn't done, see the weak leads |
| 2028615 | expandos of cloned Blobs (the fix is 2025415, 80c4e24ce5ae) | complete, no variants found; the other readers of structured clones make new objects |
| 2029770 | main-thread getters on the worker thread | complete, no variants found |
| 2030641 (fix 2029071) | foster parent not held | complete, no variants found |
| 2034489 | SharedWorker constructor kept over a navigation | complete, no variants found (csp.py, kept.py) |
| 2038623 | stencil that borrows from a freed buffer | complete, no variants found (off-thread decoding, ScriptPreloader, startup cache and XUL scripts read) |
| 2038660 | baseline CSP of chrome documents | complete (extended by 2040297 to all documents with the system principal); the only exceptions are test files and a pref |
| 2038669 | event handlers from xulstore.json | complete for event handlers; weak lead. Session store restores only `customizemode` |
| 2038800 | DOM cycles made by the parser | complete here: 08ec75b5c382 (number 132), 47fd2e17d0ed and 1991831b81e0 closed what it left |
| 2038803 | tainting after interception and redirects | complete for web content; variant: see 1 |
| 2039873 | SharedWorker with the system principal | complete, no variants found (PSharedWorker, PRemoteWorker, PServiceWorker* and blob URL registration read) |

## Not done

- The speculative and off-thread side of the HTML parser (`nsHtml5StreamParser`, `nsHtml5SpeculativeLoad`) wasn't read, only the tree operations, the string parser and the streaming fragment parser.
- WebCodecs as a user of streams; of WebTransport only the datagram stream.
- Whether finding 1 also works with POST requests, and on Android, wasn't tested.
