# net2: fixes in fetch, HTTP headers, cookies and session history

Working copy `~/tmp/ffperf-wk/sec-net2`, branch `sec`, base 3e6740940888. Hashes are of that copy.

## Commits

1. 679ef9bde82c PFetch: only accept the requests of fetch() from content processes (network-streams-cache 1)
2. dee3c71724c6 Check again what a content process gets of a fetch in the parent (network-streams-cache 1, second line of defence)
3. d39a243cba13 PFetch: ignore an Origin header that a content process sends (found on the way)
4. 771a95777a4d Don't send HTTP credentials to content processes (network-streams-cache 2)
5. 94ae271206ec Let only processes of secure pages set cookies for a secure URL (network-streams-cache 3)
6. ff687f158fcd Don't change shared history state while reading a SessionHistoryInfo (origin-policy-ipc 2)
7. a80b3201088e Ignore history messages from a process that didn't load the entry (origin-policy-ipc 3)
8. 658949646dd9 Let only the process of a document set its opener policy (origin-policy-ipc 4)
9. d7eb1d8d17e2 Don't let content processes clear CurrentInnerWindowId (weak lead)
10. 01a98d0f5551 Reject zip files without an End Of Central Directory record (weak lead)
11. 5855e57bc2c0 Fix the endless recursion in nsViewSourceChannel::Open (weak lead)
12. 2d376154dc28 MutableBlobStorage: don't lock the mutex twice at shutdown (weak lead)
13. 98716aa75702 browser_test_child_requests.js: wait for the right process to be killed (follow-up to 1)
14. 8056657c1df4 Only store the scroll position in the entry of the same process (follow-up to 7)
15. 1894916224a2 PdfStreamConverter: allow for a failed copy of the cookie jar settings (follow-up to 4)

The hashes that messages 10 and 11 name (bc27b23f5847, 2ea46a230d80) are upstream commits. Message 14 names a80b3201088e, commit 7 of this list, by its hash in this copy. No pending commit of the fork is named. All findings of the task were real; none dropped.

## PFetch: who sends what

- Two senders in a content process: `WorkerFetchResolver` (every kind of worker) and `FetchRequest` on the main thread for keepalive fetches. Both send the copy that the Request constructor makes, and that copy always has TYPE_FETCH, also for `fetch(event.request)` in a service worker. The only exception is the ChromeOnly `overrideContentPolicyType`, whose callers never get to PFetch. So any other type kills the process.
- `FetchDriver` filters a response only in the child: the body, `Set-Cookie` and the URL list of an opaque response all reach it. Only opaque response blocking (ORB) in the parent keeps the body back, and ORB believes the type. Types 11, 33, 43 and 57 gave a page the whole cross-site body and an HttpOnly cookie; 37 and 54 failed already.
- Second line in `FetchDriver::OnStartRequest` for fetches of a child: an opaque response must be one that ORB looked at (`ShouldBlockOpaqueResponse`), and `ChildMayReadResponse` must agree. Exempt: what a service worker synthesized. Navigation preload doesn't count, its response stays in the parent until the navigation gets it.

## Credentials

- `HttpChannelParent::OnStartRequest` is the only message that carries the request headers to a child. It now drops `Authorization` and `Proxy-Authorization` like `Cookie`.
- A page's own `Authorization` header is unaffected: the child keeps it in `mClientSetRequestHeaders` and the parent's channel copies it on a redirect (tested).
- The only code in a content process that needed them was the PDF viewer, which copied the document's headers into its range requests. The parent finds the credentials in its auth cache by the partition key in the cookie jar settings, so the requests now have a copy of the document's settings. It must be a copy made before the viewer's document exists: `Document::MaybeRecomputePartitionKey` changes the shared object to `(resource,pdf.js)`.

## Session history

- `SHEntrySharedParentState` remembers the process that loaded its document (`SessionHistoryCommit`, `CreateSharedState`). Messages about the active entry count only if it's the sender. A late or early message is ignored, never fatal.
- The inner window ID can't do this: it's 0 after some commits, and the title can arrive before the WindowGlobal.

- `SetActiveSessionHistoryEntry` stores the scroll position in the previous entry only if the same process loaded it (commit 14). The window name (`SessionHistoryEntryStoreWindowNameInContiguousEntries`) can't have this check: `MaybeResetWindowName` runs in the new process before the commit and must write into the entry of the previous site, or `window.name` isn't restored on going back. So a compromised process can still set that name.

## Left

Real, but not fixed:

- PFetch believes more fields of a compromised child: `associatedBrowsingContextID` (a local-network prompt could name another tab's page), `cookieJarSettings`, `isThirdPartyContext`, `isOn3PCBExceptionList`, the interception info and the referrer. An empty `urlList` can crash the parent. Same class as the `thirdPartyFlags` that net3 has.
- `SlicedInputStream::Seek(NS_SEEK_END)` computes the wrong position. No caller.
- `HttpChannelParent::RecvDocumentChannelCleanup`: a null dereference at most.
- `ScriptLoader::FillCompileOptionsForRequest` (excluded from my work): looks real but low. A same-origin script that was redirected through another site gets unmuted errors.

Refuted, or no effect found:

- `Set-Cookie` in `ServiceWorkerScriptCache.cpp`: the guard of the Response drops it.
- `WindowContext::CheckOnlyOwningProcessCanSet`: no callers. `Dictionary.cpp`: dead code.
- Cookie fields `schemeMap`, `isPartitioned`, `requireHostMatch` from the child.

Not pursued, as the owner doesn't want fixes for really low-impact issues: memfd in `nsFileStreamBase`, `.onion` check before IDN, HTTP/3 client certificate flag, `DecryptingInputStream`, read count of `nsHTTPCompressConv`, `RecvReplyKeyEvent`, `RecvSetNativePointerLockMode`, revocation of null-principal blob URLs, `BlobURL::Deserialize`, `ValidateHistoryLoad`, GeckoView's autoplay fields, URI comparison in `nsSHistory.cpp`, push permission in nested frames, the in-memory cache after changes of tracking protection, IndexedDB file names.

## New

- `InternalRequest::GetRequestConstructorCopy` doesn't copy `mKeepalive`, so `fetch(new Request(url, {keepalive: true}))` is not a keepalive fetch and is aborted when the page goes away. `fetch(url, {keepalive: true})` works. One line would fix it; not done, as it isn't a security bug.
- The range requests for a PDF in a cross-site frame send the unpartitioned (first-party) cookies of its site, though the first request sent the partitioned ones. `getWindowOriginAttributes` and the system principal make it so; the same without my change. Effect: such a PDF can fail to load if it needs the frame's cookies, and its server can link the two. Not fixed.

## What the owner could notice

- The Headers panel of the JSON viewer no longer shows `Authorization` (it reads the headers in the content process). DevTools and extensions read them in the parent process, so nothing changes there.
- An `Authorization` header that an extension or a GeckoView app adds to the load of a PDF is no longer copied to the viewer's range requests, and extensions don't see those (system principal). The range requests then fail with 401. With the default prefs the file still loads completely by streaming and there is no prompt (tested with `/tmp/net2-repro/pdfext.py`); a jump to the end of a big file waits for the stream. It fails only if `pdfjs.disableStream` is set too. Credentials that the user typed or saved work everywhere.
- The viewer's range requests now look for HTTP credentials in the partition of the page, like the first request. Their cookies are the same as before (compared on both builds, `/tmp/net2-repro/pdfcookies.py`).

## Tests

Builds: `sec-net2` (all commits; the sources there have the same checksums as the last commit), `sec-net2-forge` (the same plus switches that turn the fixes off, and a pref that makes a content process send forged messages; never committed, deleted), `sec-fin` (base). Only the last state was built, not each commit alone.

Attacks, without and with the fixes:

- Cross-site read through PFetch (`fetchparent2.py`): on `sec-fin`, types 11, 33, 43, 57 give the page the other site's body and an HttpOnly cookie. On `sec-net2` every wrong type kills the process. With only commit 2 (commit 1 off) they are all network errors.
- Credentials (`proxyauth.py`): on `sec-fin` the page's process sees `Proxy-Authorization` and `Authorization`; on `sec-net2` neither, and the servers still get both.
- Forged messages (`forge.py`), fixes off and on: title and cache key of the previous site's entry changed / unchanged; embedder's OpenerPolicy 1 / 0; embedder's current window removed / kept; `__Host-` Secure cookie from an http page stored / process killed.

New tests. The first five failed with the fixes turned off and pass now:

- `browser_test_child_requests.js` (`test_fetch_type`; it reads "secret" without the check), `browser_auth_headers.js`, `TestSessionHistoryInfo.ReadKeepsSharedState`, `test_no_end_record.js`, `test_view_source_open.js` (hangs without the fix).
- `browser_pdfjs_http_auth.js` guards commit 4 against breaking the viewer: it failed with my first version of the change, whose range requests looked in the wrong partition, and passes with the copied settings. It passes on the old code too.
- No regression test: 2, 7, 8, 9 (need a content process that sends forged messages; shown with the forging build), 5 (the same; `SetCookieStringFromHttp` crashes in the child by design), 12 (race at shutdown). **3 wasn't exercised at all**: no JS can send an Origin header through PFetch, so it's only checked by reading.

After commits 13 to 15 (built again, `exit 0`): `browser_test_child_requests.js`, `browser_pdfjs_http_auth.js`, docshell and 6 session restore tests (141 browser, 142 plain), and the web-platform tests about scroll restoration, history traversal and the history interface: nothing unexpected. Not run: a debug build, and a build with the crash reporter (the builds here have none), so the skipped part and the removal of `-browser.dmp` in 13 are only checked by reading. No test for 14 and 15.

Existing suites before that on `sec-net2`:

- docshell (browser, navigation, mochitest, iframesandbox) and 19 session restore tests about form data, scroll positions, history, cookies and navigation API: 152 browser and 150 plain, nothing unexpected.
- dom/security/test/general, netwerk (browser, mochitests, cookie), dom/fetch, dom/cache, dom/xhr, dom/cookiestore, pdf.js, webRequest auth, 5 netmonitor tests: 213 browser and 216 plain. Plain: nothing unexpected. Browser: 8 files failed in Xvfb. Headless, 5 of them pass and the other 3 (`browser_backgroundtask_purgeHTTPCache.js`, `browser_test_local_network_access_notification.js`, `browser_test_local_network_access_permissions.js`) fail in the same way on `sec-fin`. `browser_net_copy_headers.js` fails only after `browser_net_auth-request.js`, which leaves a login.
- dom/serviceworkers: nothing unexpected.
- Chrome mochitests of these directories: 49, nothing unexpected (they need a run without `--timeout-as-pass`).
- xpcshell: 180 tests (cookies, HTTP auth, NTLM, Negotiate, proxies, zip, `unit_ipc`, dom/cache, docshell) and 8 of extensions (webRequest, proxy auth, cookies): nothing unexpected.
- Web-platform tests, 1061 files: fetch (api, orb, corb, origin, cross-origin-resource-policy, http-cache, range), service-workers, beacon, COEP credentialless. Two files unexpected, `fetch-audio-tainting.https.html` and `fetch-event-respond-with-readable-stream.https.html`; both fail in the same way on `sec-fin`, 4 of 4 times. Not compared with `ipc` or upstream, so the second one may be a regression of a pending commit of the fork (a cancelled body isn't seen by the service worker).
- Web-platform tests, 1746 files: navigation-api, html/browsers/history, html/browsers/browsing-the-web, COOP, xhr, cookies. Four files unexpected (`partitioned-cookies-a-b-a-embed`, `schemeful-subresource`, `set-and-delete-document-cookie`, `read-media/cross-origin-video`); the same four fail in the same way on `sec-fin`.

## Doubts

- Commit 2 fails a fetch if a new kind of request skips opaque response blocking on purpose. The web-platform tests of fetch and service workers found none.
- Real NTLM or Negotiate servers and proxies: only the tests with fake ones ran.
- GeckoView and Thunderbird weren't built. Thunderbird allows TYPE_INTERNAL_FORCE_ALLOWED_DTD by a pref; commit 1 refuses it from content processes regardless.
