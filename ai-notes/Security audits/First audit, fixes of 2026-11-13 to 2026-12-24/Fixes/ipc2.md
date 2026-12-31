# Fixes for 2-ipc-storage.md: 3, 4, 6, 9, 10, 11 and the weak leads

Working copy ~/tmp/ffperf-wk/sec-ipc2, branch `sec`. Everything is committed there, 23 commits on 8c8fbd5f298c.

| Commit | Finding | Subject |
|---|---|---|
| e38e4248b7de | 9, upstream bug | Write the start of a new RemoteLazyInputStream as 64 bits |
| 3937b1c6ebed | 9 | Don't give the receiver of a sliced blob the whole file |
| 7ad01b660df3 | 10 | Take the principals of a permission request from its window |
| e0ea62ec74e4 | 6 | Send the user's position only to processes that may have it |
| 6a97878488c5 | 3 | Validate extension principals from web processes in the parent |
| c5a73258b992 | 11 | Store storage access permissions only for reasons the parent knows |
| 25627e8dda96 | weak lead | Fail an object load whose window isn't the one that sends it |
| 1ead260b1ce2 | weak lead | Ignore a second Close of a writable file stream in the parent |
| ae11b4984d57 | weak lead | Make an empty blob from an IPCBlob without a stream |
| 97fca3c747f7 | weak lead | Ignore the end of a garbage collection that the parent doesn't know of |
| ade32cd978d1 | weak lead | Don't crash on an alternative data stream for nothing |
| 87b189a4a366 | weak lead | Refuse a continuePrimaryKey that the cursor can't do in the parent |
| 87335e3c3f70 | weak lead | Give a prepared LocalStorage observer only to the process that asked |
| 61c505412b0a | none, prime's 4649852fc018 | Cache API: remove actors from the list without diagnostic assertions |
| 4cc78fe70cf4 | 4, preparation | HTTPS-only error page: look for the www. page in the parent process |
| 7d141007ac2d | 4, preparation | Reader mode: follow redirects to other sites in another process |
| 836d9d514e50 | 4 | Decide in the parent what a content process may read of a response |
| 6270e70c7284 | 4 | Don't let a content process make a navigation of a redirected request |
| b18e3b23e040 | 4 | Validate the principals of the requests of content processes |
| 8f7f29b9f792 | new bug | IndexedDB: store only the data of a sliced blob |
| 8560110e53f0 | 3, repair of 6a97878488c5 | Don't kill the process of about:blank that an extension opened |
| 35e110e2fab0 | 3, test only | Call waitForCondition of TestUtils in an extension test |
| 9779606ff56e | 4, test only | Send the request of test_bug599295.html from the parent process |

## Fixed

- 9: differs from the finding. A blob that a page sends to another process is unwrapped in the parent (`InputStreamHelper::DeserializeInputStream`), so the receiver's actor and ID stand for the slice only, not for the whole file. What did leak: the parent answered the receiver's ordinary request for the data with the descriptor of the whole file plus the range (`SlicedInputStream::Serialize`), or with all of the data if it was in memory and small. Now it sends the data of the slice through a pipe. browser_ipcBlob.js (file slice) and the gtest SlicedInputStream.SerializesOnlyTheSlice cover this.
  - The other half of the commit (`RemoteLazyInputStreamStorage::AddSlice`: an ID of its own for a lazy stream with a range that the parent sends on) is reached by chrome code that stores slices with IndexedDB in the parent process (16 times in the xpcshell form of test_blob_slice.js) and by the gtest. I found no path from web content to it. The first version of the commit message said otherwise; the coordinator's copy has the corrected one, my branch still has the old one.
  - New bug on that path, found by the coordinator with my gtest: `RemoteLazyInputStream::IPCWrite` wrote the start of a stream without an actor as a 32-bit int, and `IPCRead` reads 64 bits. Upstream has it too. Own commit, first in the series.
  - My first `gt` run stopped at compile errors in the gtests. I fixed those, but the coordinator's build ran the tests before mine did.
- 10: principal, top principal and delegation come from the `WindowGlobalParent`. The user activation and the "unsafe delegate" flag still come from the child.
- 6: a process gets positions only while one of its current windows has an accepted geolocation request (or the stored permission).
- 3: a `moz-extension:` principal is valid for a process outside of the extension process only if the parent loaded a page of the extension there, injected something there, or the extension has or had a content script whose patterns fit a site of the process. This covers IndexedDB, Cache, OPFS, LocalStorage, SimpleDB and blob URLs, because all of them use `ValidatePrincipal(Info)`. Extensions with content scripts for all sites (uBlock Origin, password managers) stay readable: their scripts open `storage.local` in the web process by design.
  - The first version (6a97878488c5) killed honest content processes: `browser.windows.create({url: "about:blank"})` of an extension without scripts or pages there makes a document with a null principal whose precursor is the extension, and `RecvNewWindowGlobal` refused it. Fixed in 8560110e53f0, which the coordinator folded into the original commit. A null principal may now have any extension as its precursor (it gives no access to the extension). A document that inherits the extension's principal itself (tabs.update of a discarded tab to about:blank) goes through the parent now, which moves it to the extension process.
  - I missed this at first, because one of the two tests that showed it still passed and I only looked for FAIL lines. "Processing error" in a log is the line to look for.
- 11: grants need a reason that the parent knows: accepted prompt in this window, existing permission, automatic grant recomputed, or an opened window for the opener heuristic.
- 4: three parts. (a) The parent validates the loading and triggering principals, the container and private browsing attributes and an `Origin` header of every HTTP channel and WebSocket that a content process opens. (b) The original URI is gone from the message, and the result principal URI, the tainting and the no-cors request mode are the parent's. (c) The parent keeps back the body, the alternative data and the cache entry of a response that the principal may not read (same-origin, CORS or opaque response blocking).
  - Honest senders of foreign principals, found by logging every mismatch in the tests and by reading: style sheets of any site trigger images, fonts and other style sheets; developer tools fetch sources with the principal of the URL; the PDF viewer (range requests, headers copied from the request for the document) and reader mode use the system principal for URLs of their own site; the HTTPS-only error page used it for another site (moved to the parent).
  - What a system principal load may do in a content process: only URLs of the site that the process is for, also after redirects. Reader mode follows redirects to other sites in the other site's process now; that second request never sends cookies.
  - New: on the channel that a request was redirected to, a content process could set LOAD_DOCUMENT_URI and LOAD_DOCUMENT_NEEDS_COOKIE (`RecvRedirect2Verify` took the flags as they came). The parent then sent it all cookies of that URL (`TrackCookieLoad`) and let that site's service worker answer. Own commit.
  - New: a content process could read the whole cache entry of an opaque response (`OpenOriginalCacheInputStream`), without any change to the load info. Shown on the unchanged build by test_cache in browser_test_child_requests.js.
- Weak leads: object load with a dead or foreign window, second OPFS `Close`, `IPCBlob` without a stream, `DoneGC`/`PrioritizedOperationDone` without a start, alternative data stream for nothing, `continuePrimaryKey`, LocalStorage observer of another process.

- New bug, not in the findings: slices of IndexedDB blobs that are stored again (8f7f29b9f792, for this landing). `Database::GetBlob` looked up the file by the stream's ID and ignored the range, so after `put(blob.slice(2, 5))`, `get()` returned a blob with `size` 3 whose `text()` was all of the original. Plain web content can do this, and a frame of another site that was sent the blob read all 200000 characters (seen on `ipc`). A part now gets a file of its own; `slice(0, size)` still shares the original's file, by its file ID.
  - Still copied although it's all of the data: `new File([blob.slice(0, size)], …)` and whole slices that chrome code stores in the parent process.
  - Parts that were stored before the fix stay wrong, because the range was never written down.
  - The same mistake elsewhere: none found. Fetch and XHR bodies, form data, Response, Cache API, OPFS, blob URLs with and without Range, BroadcastChannel, MessagePort, postMessage to another site and history.state all give the slice only, on `ipc` too.
  - (An earlier version of these notes said that this was measured and right. That was a mistake in reading the log.)

## Dropped

- `UDPSocketParent::RecvBind`, `DoConnect`: no defect. `nsUDPSocket::GetLocalAddr`, the only implementation that gets there, always returns an object.
- `RecvGetIconForExtension` (Android): the product wraps in the same way on both sides, and the copy only happens if the lengths are equal, so nothing is written out of bounds.


## Left

- Clipboard reads without user activation or focus: the parent process would have to know the paste gesture itself, and content scripts with `clipboardRead` read honestly without one.
- Principal validation ignores origin attributes everywhere (`STRIP_ALL`), so a process of one container can name the same site in another one. Known upstream (bug 2064204); it needs a change of `LoadedOriginSet` and of every caller.
- `RecvBlobURLDataRequest`: the principals are unchecked. A blob URL is unguessable, and the system principal is an honest trigger for navigations. Known upstream (bug 2089478).
- `WebrtcTCPSocketParent`: no local network check; it needs a prompt.
- Request methods CONNECT and TRACE, and the `Host` header, from the child: no effect found for the methods; devtools' "Edit and Resend" sets headers.
- `RecvSetURITitle`, `RecvPExternalHelperAppConstructor`: the parent doesn't know the documents of the process well enough.
- `TemporaryIPCBlobParent`: the child keeps a writable descriptor of the file after it became a blob; a fix has to copy the file.
- `WindowGlobalParent::RecvUpdateCookieJarSettings`, sandbox flags, HTTPS-only status: these only concern the process's own window.
- 4 and 3, by design: with an extension that has content scripts and host permissions for all sites (uBlock Origin), a compromised process can act as its content script. For Manifest V2 that includes cross-origin requests with cookies. The parent can't tell this from honest use.
- 4, what remains: the content process decides whether a request needs a CORS preflight; it gets the headers of responses that fail CORS; `interceptionTriggeringPrincipal`, the partition key, the storage permission and the third-party flags in the load info; `Cookie` and `Host` headers; and all of the checks are off in the processes of a tab that developer tools watch.
- WebTransport's browsing context ID: `net`'s area.

## Seen on the unchanged build `ipc`, for a report to Mozilla

"Seen" means that a test, run in a content process of `ipc`, had the effect. "Only read" means that I have no run that shows it.

- (a) Forged principals on HTTP channels: seen (test_principal, test_http in browser_test_child_requests.js: a load with another site's principal got "secret"; the system principal for another site too, also after a redirect). Forged result principal URI: seen (test_http: it gets around the same-origin, CORS and opaque response blocking checks). Forged tainting, security mode, origin attributes, private browsing and `Origin` header: only read.
- (b) WebSocket with a forged principal, and so with a forged `Origin` header: seen (the test server's log had the request with `Origin: http://example.org`).
- (c) Load flags in `RecvRedirect2Verify`: seen that the parent's channel took the flags (65540 instead of 0, test_redirect_flags). That the cookies are then sent to the child: only read.
- (d) `RecvOpenOriginalCacheInputStream`: seen (test_cache read an opaque response).
- (e) moz-extension principals: seen that the parent accepts the principal (browser_ext_principal_in_web_process.js). Opening the storage of an extension with it: only read.
- (f) `SlicedInputStream` descriptor of the whole file: only read. The gtest SerializesOnlyTheSlice has never been run without the fix.
- (g) Geolocation: seen (a process without an allowed window got a position).
- (h) Permission request with a foreign principal: seen (got "allowed" instead of "prompted", and a permission was stored for https://example.org).
- (i) Storage access grants: seen (test_auto_grant_only_for_webcompat).
- (j) 32 and 64 bits in `RemoteLazyInputStream::IPCWrite`: seen by the coordinator (gtest RemoteLazyInputStream.SliceCannotReachRestOfStream failed until the fix). That is my test on sec-all, not on `ipc`.
- (k) Weak leads (object load window, second OPFS `Close`, `IPCBlob` without a stream, `DoneGC`, alternative data, `continuePrimaryKey`, LocalStorage observer): only read, all of them.
- IndexedDB slices: seen, with plain web content and across sites.

## Checks against false positives

- In all runs, logging in the parent printed every refused request, every response held back and (since 8560110e53f0) every refused extension principal. "Processing error" (a message that gets the content process killed) was searched for as well.
- 35 real sites (news, shops, video, maps, search, web apps) in a browser with the same logging, before 8560110e53f0: no request refused. The only responses held back were requests that the page had aborted before there was a response, so nothing that the page could have read.
- uBlock Origin 1.78.2 and the owner's Dark Reader fork on local pages: same results as on the unchanged build `ipc`.
- Documents that extensions open or cause (windows.create and tabs.create with about:blank, containers, private windows, update, duplicate, reload, history, crash, new window, discard, restore, window.open, extension frames with about:blank, srcdoc, data: and blob: frames, storage and workers in them): same process, principal and URL as on `ipc`.
- One honest load was refused until the review round: the https images, fonts and `@import`s of an extension's style sheet, if a page links it in a process where the parent knows no page or script of that extension.

## Tests

Builds, all of them with the logging: A = an earlier state of the series, without the last changes; B = b18e3b23e040; C = 8560110e53f0. "Also on `ipc`" means that the test fails in the same way on the unchanged build.

| Tests | Build | Result |
|---|---|---|
| My browser tests (dom/file/ipc, geolocation, PermissionUI, storage access, extension principals, child requests) | B | 616 pass |
| browser_ext_principal_in_web_process.js with 35e110e2fab0 | C | 20 of 20 checks pass |
| Reader mode, pdf.js | B | only browser_localfile_readerMode.js fails, also on `ipc` |
| netwerk/test/mochitests and browser, dom/fetch, xhr, websocket, cache, network | B | browser_test_local_network_access_notification.js and test_udpsocket.html time out, also on `ipc` |
| toolkit/components/extensions browser and mochitest | C | browser_ext_windows_popup_title.js fails, also on `ipc`; test_ext_identity.html failed once and passed all repeats |
| browser/components/extensions browser | C | menus_targetElement, tabs_audio, tabs_move_discarded, windows, windows_size fail, all also on `ipc` |
| toolkit/components/extensions xpcshell | C | 794 pass |
| wpt service-workers, content-security-policy, workers | C | 117 unexpected results, all also on `ipc` |
| gtests of streams, blobs, storage, OPFS | C | 201 of 202 pass; TestFileSystemUsageTracking.LockAfterUncleanCloseShouldRecoverUsage fails, not compared; the coordinator looks at it |
| dom/indexedDB, localstorage, fs, base, html and others | C | browser_page_load_event_telemetry, browser_timeout_throttling_with_audio_playback, browser_fullscreen-sizemode and test_nsITextInputProcessor fail, also on `ipc`; test_bug599295.html failed because of 4 and passes with 9779606ff56e; all of dom/indexedDB passes (mochitest), test_blob_slice.js also in xpcshell |
| dom/serviceworkers, workers, worklet | A | all pass |
| dom/security | A | test_image_protocol_document_context.html fails, also on `ipc` |
| netmonitor, style editor, viewsource, favicons, page info | A | browser_title_flicker, browser_net_simple-request-data, browser_toolbox_styleeditor fail, also on `ipc`; browser_net_copy_headers.js failed once (clipboard) and passes on C |
| docshell, image, uriloader (stopped in the plain docshell tests) | A | test_bug415761, browser_mozicon_file, browser_save_filenames fail, also on `ipc`; browser_open_internal_choice_persistence.js failed once and passes on C |
| wpt fetch, cors, xhr, websockets, cookies | A | 8 unexpected results; the video case of dangling-markup and three cookie tests also on `ipc`; /websockets/unload-a-document/005.html?wpt_flags=h2 timed out once, and passes on C and on `ipc` |

Not run on my builds: antitracking, permissions, plain docshell, newtab, misc and the last wpt group (the coordinator runs them on the final combination).

## For the merge

- The coordinator's sec-all2 has these commits with other hashes; 8560110e53f0 is folded into "Validate extension principals from web processes in the parent". 35e110e2fab0 and 9779606ff56e only change tests and can be folded too (into that one, and into "Validate the principals of the requests of content processes").
- `Cache API: remove actors from the list without diagnostic assertions` on branch `sec` is a cherry-pick of prime's 4649852fc018 (at the coordinator's request, only for my builds and tests): leave it out. The build `ipc` doesn't have it, so crashes in cache-storage and service worker tests there are the known use-after-free in `CacheWorkerRef::RemoveActor`.

## Review round

Branch `rev` of ~/tmp/ffperf-wk/sec-ipc2, on prime's f16c626c214f. a68620228a4d is 70172a44db1a there.

- a68620228a4d repairs test_cacheflags_wrap.js and test_orb_empty_header_wrap.js in netwerk/test/unit_ipc, which failed since 78e80a109d84. Only the tests were wrong: they run in a content process that never loaded a page, and requested with made-up principals. `NeckoParent::IsValidLoadInfoFrom` refused the first because a process for non-private pages sent a private request, the second because no page of http://example.com was loaded there (0x805e0006 is NS_ERROR_CONTENT_BLOCKED). They are the only two of the unit_ipc wrappers whose requests have a content principal; the others use the system principal. Now the cache test does too, and the test of opaque response blocking uses a null principal without a precursor. The cache test still fails if the private request isn't private.
- Honest pages, compared on `ipc` and on the new build with a temporary browser test: a page and a sandboxed frame in a normal, a container and a private tab, each making the same fetches (all cache modes, CORS, no-cors, redirects, 404, 500, blocked JSON, no server), scripts, images, style sheets with @import, frames, XHR and worker requests twice. What the page sees, the error codes of XHR channels in the child, and status, cache use and tainting of each channel in the parent are the same (1858 lines, except the length of a random ID), and no request got NS_ERROR_CONTENT_BLOCKED.
- All of netwerk/test/unit_ipc passes (55 tests).

### Fixed after the reviews

Regressions for honest pages, all from round 1:

- 0948e9076a7f: images, fonts and @imports of userContent.css, of extension CSS (as code, and @import in content script CSS files, also in containers and private windows) and of an extension's sheet that a page links. The system principal and extension principals are now accepted for the load types that a sheet can start, but such loads are treated like the page's own (opaque response blocking, CORS), and a document-less @import must be text/css.
- a8b3a63c9730: xsl:import and xsl:include in an XSLT sheet of another site.
- 0269fd1519fc: with developer tools, sources of other sites were empty (body withheld), and Edit and Resend was blocked for WebSocket, save-as downloads and FedCM. At the same time the exception is now limited to processes with a page or frame of a debugged tab (`WatchedByDevTools`), instead of all processes.
- 7e5439560520: CORS requests that developer tools make with an expanded principal were withheld.
- 409e67a6e69f: overlapping storage access requests turned an automatic grant for the session into a permanent one.
- 6309304af745: getCurrentPosition with a timeout called the error callback twice if the parent withheld the position.
- 0737bbe6f9d0: reader mode showed an error for an about:reader URL that another site redirects to, if the article's site sets a cookie with a redirect and wants it back. Compared: `ipc` shows the article, sec-final the error, and with the fix the article. It now leaves out cookies only with first-party isolation, the only mode in which they are those of normal pages. The existing test turns that on now; before, it couldn't fail.
- d28de3d0ab36: no www. suggestion for view-source: URLs. The parent process checks the pref too now, and doesn't download the page.

Gaps in the fixes of round 1:

- 24fab6e1c5f4: a request typed as an image with POST, or a WebSocket typed as an image, could carry any site's Origin header.
- 7e5439560520: a response without Access-Control-Allow-Origin was given to a process that asked with an expanded principal.
- a88d0fff5eb4: processes that aren't for web sites (extensions, files, …) could load any URL as the system.
- a82808f7ee34: automatic storage access for trackers, or after the user blocked it.
- 55214bc1f704: the opened-window heuristic worked for a tab that had gone to another site. The parent remembers the site of the opener's tab, not its window: after a navigation within the site, honest popups still get the grant.
- 8ca2f57a550e, 0a5abb5be60c: which processes may use an extension's principal. The schemes of the patterns count, tabs.detectLanguage doesn't allow it any more, and executeScript and a click allow it only for processes with a frame that the extension may access.
- b46dc15e12ba: any web process could put `{ isCrossSiteRedirect: true }` for any URL into reader mode's cache of articles, which is shared by all tabs. The mark is now kept per tab. A process can still fill the cache with articles of its own site (Reader:EnterReaderMode, as upstream).
- ec96054ca5ad: a missing container policy, permissions that cross-origin frames never get, and Web Serial.
- 35255491a2a3: ContinuePrimaryKeyParams for object store cursors.
- 0f7e6e2409f5: overlapping garbage collection requests of one process.
- 84bd4acc7725, 0fce6c9fff56, 5a6222407f01: size of a blob without a stream; second lookup of the embedder; leak of an object load that OpenObject refuses.
- Tests only: 0b69fae3f1e0, 40dcc10c8d26.

Not covered by a test that fails without the fix: a82808f7ee34, 0f7e6e2409f5, 35255491a2a3, 0fce6c9fff56, 5a6222407f01, d28de3d0ab36, Web Serial in ec96054ca5ad. 84bd4acc7725 has a gtest.

### Real, but left

- `ExtensionPolicyService::ContentScriptPatterns`: patterns of scripts that were unregistered still count for processes created later. To do better, each process needs its own history of the patterns that applied while it ran.
- `queryContent` in ext-tabs-base.js: for a Manifest V2 extension with activeTab, executeScript still allows the extension's principal in the processes of all frames it is meant for. Which frames the click covers depends on how they were created, and a wrong "no" gets an honest process killed.
- `MayHaveContentScript`: http(s) patterns for all hosts count in every process, because about:blank of a web page can stay in e.g. a file process. `data:` patterns count everywhere.
- Service workers aren't seen by 0269fd1519fc: if only the worker is debugged, a source of another site can be missing.
- `ChildMayReadResponse` also holds back opaque responses while developer tools are open; it did on prime too.
- The content process still says whether it is third-party, whether the user interacted before, and which sheet triggered a GET request (used for Sec-Fetch-Site and local network access). A lie gives it nothing that it couldn't get otherwise, or can't be told from an honest sheet.
- Storage access prompts can be requested for any site; the user has to agree, and the prompt names both sites.
- Geolocation: a process without permission can start the provider and choose its accuracy, but gets no position. Refusing races with honest windows. A permission that is revoked in the UI clears the window's grant only on the next check.
- Processes for shared web content (without Fission) may load any site as the system, because reader mode needs that and the process isn't tied to a site.
- The UUIDs that `RemoteLazyInputStream::IPCWrite` makes and doesn't always need (nothing next to the socket pair it makes too), CORS preflights and the origin "null" decided in the content process, asserts in debug builds (IndexedDB, initialSecurityCheckDone), commit messages.

### Wrong

- "Reader mode loops between two sites" (cookie bounce): the bounce happens within one request, which necko ends after 20 redirects, and then the reader shows its error page (seen on sec-final: 17 requests, then AboutReaderContentError). A second round only starts if a URL answers with a page the first time and with a redirect to another site the next time, each time. So there is no count of the hops. But the error page itself was a regression, see 0737bbe6f9d0.
- "Internal redirects (HSTS, HTTPS-Only) never update the tainting in the parent": those upgrades aren't internal redirects (`REDIRECT_PERMANENT | REDIRECT_STS_UPGRADE`), so `CheckChannel` runs for them. Internal ones keep the URL.
- "The child can lower the tainting": `MaybeIncreaseTainting` only raises it.
- `ExtensionPolicyService::GetSingleton()` can't be null there.

### More triggers of the same kind, checked

Service workers that pass on a request (`fetch(event.request)`) use their own principal; the page's or the sheet's is only in the interception info. Favicons, media, workers and the PDF viewer use the page's principal or the system's for the page's own site. Extension pages and their frames load as the extension, which is known in their process.

### Tests

Build: `rev` on f16c626c214f, on top of `b11s`. Compared with the same tests on `ipc`; "Processing error" was in no log.

| Tests | Result |
|---|---|
| browser_test_child_requests.js, browser_import_from_other_site.js, browser_ext_remote_css.js, browser_ext_principal_in_web_process.js, browser_PermissionUI_principals.js, browser_storageAccessAutograntRequiresUserInteraction.js, browser_openerAfterUserInteractionHeuristic.js, browser_geolocation_no_permission.js, browser_readerMode_forged_messages.js, browser_readerMode_samesite_cookie_redirect.js | pass; the new checks fail on sec-final |
| storage access tests of antitracking | pass |
| extensions (content scripts, executeScript, insertCSS, activeTab, origin controls, browser and mochitest), permissions, geolocation, XSLT, blobs, HTTPS-only error page | only browser_ext_windows_popup_title.js fails, also on `ipc` |
| dom/security/test/general, reader mode, resending requests and style editor in the developer tools | only browser_localfile_readerMode.js fails, also on `ipc`; browser_trusted_types_*.js failed once because my test left its style sheet behind, and pass with the corrected test |
| geolocation, XSLT, WebSocket, permission, notification, CORS, dom/security/test/general (plain) | test_image_protocol_document_context.html and two notification tests (…serviceworker_show, …swr_worker_show) fail, also on `ipc`; three more notification tests that time out on `ipc` were left out. websocket_hybi/test_receive-arraybuffer.html and test_ext_userScripts_execute_injectImmediately.html timed out once at a load of 50, and passed 5 times after that |
| netwerk/test/unit_ipc, content scripts (xpcshell) | pass |
| wpt IndexedDB up to keygenerator (with all cursor tests) | only blob-slice-put.any.js differs from its expectation: it passes since 220eace30b9e; 7bb2263214cd removes the outdated expectation |
| wpt permissions-policy | only serial-report-only.https.html differs from its expectation, in the same way as on `ipc` |
| userContent.css in a real profile, image and font of another site | load as on `ipc`; on sec-final they're missing |

Not run: gtests (RemoteLazyInputStream.*, IPCBlobUtils.*) for 84bd4acc7725 and 0b69fae3f1e0. The file compiles.

### Fixed after the reviews

Regressions for honest pages, all from round 1:

- 0948e9076a7f: images, fonts and @imports of userContent.css, of extension CSS (as code, and @import in content script CSS files, also in containers and private windows) and of an extension's sheet that a page links. The system principal and extension principals are now accepted for the load types that a sheet can start, but such loads are treated like the page's own (opaque response blocking, CORS), and a document-less @import must be text/css.
- a8b3a63c9730: xsl:import and xsl:include in an XSLT sheet of another site.
- 0269fd1519fc: with developer tools, sources of other sites were empty (body withheld), and Edit and Resend was blocked for WebSocket, save-as downloads and FedCM. At the same time the exception is now limited to processes with a page or frame of a debugged tab (`WatchedByDevTools`), instead of all processes.
- 7e5439560520: CORS requests that developer tools make with an expanded principal were withheld.
- 409e67a6e69f: overlapping storage access requests turned an automatic grant for the session into a permanent one.
- 6309304af745: getCurrentPosition with a timeout called the error callback twice if the parent withheld the position.
- 0737bbe6f9d0: reader mode showed an error for an about:reader URL that another site redirects to, if the article's site sets a cookie with a redirect and wants it back. Compared: `ipc` shows the article, sec-final the error, and with the fix the article. It now leaves out cookies only with first-party isolation, the only mode in which they are those of normal pages. The existing test turns that on now; before, it couldn't fail.
- d28de3d0ab36: no www. suggestion for view-source: URLs. The parent process checks the pref too now, and doesn't download the page.

Gaps in the fixes of round 1:

- 24fab6e1c5f4: a request typed as an image with POST, or a WebSocket typed as an image, could carry any site's Origin header.
- 7e5439560520: a response without Access-Control-Allow-Origin was given to a process that asked with an expanded principal.
- a88d0fff5eb4: processes that aren't for web sites (extensions, files, …) could load any URL as the system.
- a82808f7ee34: automatic storage access for trackers, or after the user blocked it.
- 55214bc1f704: the opened-window heuristic worked for a tab that had gone to another site. The parent remembers the site of the opener's tab, not its window: after a navigation within the site, honest popups still get the grant.
- 8ca2f57a550e, 0a5abb5be60c: which processes may use an extension's principal. The schemes of the patterns count, tabs.detectLanguage doesn't allow it any more, and executeScript and a click allow it only for processes with a frame that the extension may access.
- b46dc15e12ba: any web process could put `{ isCrossSiteRedirect: true }` for any URL into reader mode's cache of articles, which is shared by all tabs. The mark is now kept per tab. A process can still fill the cache with articles of its own site (Reader:EnterReaderMode, as upstream).
- ec96054ca5ad: a missing container policy, permissions that cross-origin frames never get, and Web Serial.
- 35255491a2a3: ContinuePrimaryKeyParams for object store cursors.
- 0f7e6e2409f5: overlapping garbage collection requests of one process.
- 84bd4acc7725, 0fce6c9fff56, 5a6222407f01: size of a blob without a stream; second lookup of the embedder; leak of an object load that OpenObject refuses.
- Tests only: 0b69fae3f1e0, 40dcc10c8d26.

Not covered by a test that fails without the fix: a82808f7ee34, 0f7e6e2409f5, 35255491a2a3, 0fce6c9fff56, 5a6222407f01, d28de3d0ab36, Web Serial in ec96054ca5ad. 84bd4acc7725 has a gtest.

### Real, but left

- `ExtensionPolicyService::ContentScriptPatterns`: patterns of scripts that were unregistered still count for processes created later. To do better, each process needs its own history of the patterns that applied while it ran.
- `queryContent` in ext-tabs-base.js: for a Manifest V2 extension with activeTab, executeScript still allows the extension's principal in the processes of all frames it is meant for. Which frames the click covers depends on how they were created, and a wrong "no" gets an honest process killed.
- `MayHaveContentScript`: http(s) patterns for all hosts count in every process, because about:blank of a web page can stay in e.g. a file process. `data:` patterns count everywhere.
- Service workers aren't seen by 0269fd1519fc: if only the worker is debugged, a source of another site can be missing.
- `ChildMayReadResponse` also holds back opaque responses while developer tools are open; it did on prime too.
- The content process still says whether it is third-party, whether the user interacted before, and which sheet triggered a GET request (used for Sec-Fetch-Site and local network access). A lie gives it nothing that it couldn't get otherwise, or can't be told from an honest sheet.
- Storage access prompts can be requested for any site; the user has to agree, and the prompt names both sites.
- Geolocation: a process without permission can start the provider and choose its accuracy, but gets no position. Refusing races with honest windows. A window keeps its grant when the user revokes the permission, until the window is gone, like in the content process.
- Processes for shared web content (without Fission) may load any site as the system, because reader mode needs that and the process isn't tied to a site.
- The UUIDs that `RemoteLazyInputStream::IPCWrite` makes and doesn't always need (nothing next to the socket pair it makes too), CORS preflights and the origin "null" decided in the content process, asserts in debug builds (IndexedDB, initialSecurityCheckDone), commit messages.

### Wrong

- "Reader mode loops between two sites" (cookie bounce): the bounce happens within one request, which necko ends after 20 redirects, and then the reader shows its error page (seen on sec-final: 17 requests, then AboutReaderContentError). A second round only starts if a URL answers with a page the first time and with a redirect to another site the next time, each time. So there is no count of the hops. But the error page itself was a regression, see 0737bbe6f9d0.
- "Internal redirects (HSTS, HTTPS-Only) never update the tainting in the parent": those upgrades aren't internal redirects (`REDIRECT_PERMANENT | REDIRECT_STS_UPGRADE`), so `CheckChannel` runs for them. Internal ones keep the URL.
- "The child can lower the tainting": `MaybeIncreaseTainting` only raises it.
- `ExtensionPolicyService::GetSingleton()` can't be null there.

### More triggers of the same kind, checked

Service workers that pass on a request (`fetch(event.request)`) use their own principal; the page's or the sheet's is only in the interception info. Favicons, media, workers and the PDF viewer use the page's principal or the system's for the page's own site. Extension pages and their frames load as the extension, which is known in their process.

### Tests

Build: `rev` on f16c626c214f, on top of `b11s`. Compared with the same tests on `ipc`; "Processing error" was in no log.

| Tests | Result |
|---|---|
| browser_test_child_requests.js, browser_import_from_other_site.js, browser_ext_remote_css.js, browser_ext_principal_in_web_process.js, browser_PermissionUI_principals.js, browser_storageAccessAutograntRequiresUserInteraction.js, browser_openerAfterUserInteractionHeuristic.js, browser_geolocation_no_permission.js, browser_readerMode_forged_messages.js, browser_readerMode_samesite_cookie_redirect.js | pass; the new checks fail on sec-final |
| storage access tests of antitracking | pass |
| extensions (content scripts, executeScript, insertCSS, activeTab, origin controls, browser and mochitest), permissions, geolocation, XSLT, blobs, HTTPS-only error page | only browser_ext_windows_popup_title.js fails, also on `ipc` |
| dom/security/test/general, reader mode, resending requests and style editor in the developer tools | only browser_localfile_readerMode.js fails, also on `ipc`; browser_trusted_types_*.js failed once because my test left its style sheet behind, and pass with the corrected test |
| geolocation, XSLT, WebSocket, permission, notification, CORS, dom/security/test/general (plain) | test_image_protocol_document_context.html and two notification tests (…serviceworker_show, …swr_worker_show) fail, also on `ipc`; three more notification tests that time out on `ipc` were left out. websocket_hybi/test_receive-arraybuffer.html and test_ext_userScripts_execute_injectImmediately.html timed out once at a load of 50, and passed 5 times after that |
| netwerk/test/unit_ipc, content scripts (xpcshell) | pass |
| wpt IndexedDB up to keygenerator (with all cursor tests) | only blob-slice-put.any.js differs from its expectation: it passes since 220eace30b9e; 7bb2263214cd removes the outdated expectation |
| wpt permissions-policy | only serial-report-only.https.html differs from its expectation, in the same way as on `ipc` |
| userContent.css in a real profile, image and font of another site | load as on `ipc`; on sec-final they're missing |

Not run: gtests (RemoteLazyInputStream.*, IPCBlobUtils.*) for 84bd4acc7725 and 0b69fae3f1e0. The file compiles.

### Fixed after the reviews

Regressions for honest pages, all from round 1:

- 0948e9076a7f: images, fonts and @imports of userContent.css, of extension CSS (as code, and @import in content script CSS files, also in containers and private windows) and of an extension's sheet that a page links. The system principal and extension principals are now accepted for the load types that a sheet can start, but such loads are treated like the page's own (opaque response blocking, CORS), and a document-less @import must be text/css.
- a8b3a63c9730: xsl:import and xsl:include in an XSLT sheet of another site.
- 0269fd1519fc: with developer tools, sources of other sites were empty (body withheld), and Edit and Resend was blocked for WebSocket, save-as downloads and FedCM. At the same time the exception is now limited to processes with a page or frame of a debugged tab (`WatchedByDevTools`), instead of all processes.
- 7e5439560520: CORS requests that developer tools make with an expanded principal were withheld.
- 409e67a6e69f: overlapping storage access requests turned an automatic grant for the session into a permanent one.
- 6309304af745: getCurrentPosition with a timeout called the error callback twice if the parent withheld the position.
- 0737bbe6f9d0: reader mode showed an error for an about:reader URL that another site redirects to, if the article's site sets a cookie with a redirect and wants it back. Compared: `ipc` shows the article, sec-final the error, and with the fix the article. It now leaves out cookies only with first-party isolation, the only mode in which they are those of normal pages. The existing test turns that on now; before, it couldn't fail.
- d28de3d0ab36: no www. suggestion for view-source: URLs. The parent process checks the pref too now, and doesn't download the page.

Gaps in the fixes of round 1:

- 24fab6e1c5f4: a request typed as an image with POST, or a WebSocket typed as an image, could carry any site's Origin header.
- 7e5439560520: a response without Access-Control-Allow-Origin was given to a process that asked with an expanded principal.
- a88d0fff5eb4: processes that aren't for web sites (extensions, files, …) could load any URL as the system.
- a82808f7ee34: automatic storage access for trackers, or after the user blocked it.
- 55214bc1f704: the opened-window heuristic worked for a tab that had gone to another site. The parent remembers the site of the opener's tab, not its window: after a navigation within the site, honest popups still get the grant.
- 8ca2f57a550e, 0a5abb5be60c: which processes may use an extension's principal. The schemes of the patterns count, tabs.detectLanguage doesn't allow it any more, and executeScript and a click allow it only for processes with a frame that the extension may access.
- b46dc15e12ba: any web process could put `{ isCrossSiteRedirect: true }` for any URL into reader mode's cache of articles, which is shared by all tabs. The mark is now kept per tab. A process can still fill the cache with articles of its own site (Reader:EnterReaderMode, as upstream).
- ec96054ca5ad: a missing container policy, permissions that cross-origin frames never get, and Web Serial.
- 35255491a2a3: ContinuePrimaryKeyParams for object store cursors.
- 0f7e6e2409f5: overlapping garbage collection requests of one process.
- 84bd4acc7725, 0fce6c9fff56, 5a6222407f01: size of a blob without a stream; second lookup of the embedder; leak of an object load that OpenObject refuses.
- Tests only: 0b69fae3f1e0, 40dcc10c8d26.

Not covered by a test that fails without the fix: a82808f7ee34, 0f7e6e2409f5, 35255491a2a3, 0fce6c9fff56, 5a6222407f01, d28de3d0ab36, Web Serial in ec96054ca5ad. 84bd4acc7725 has a gtest.

### Real, but left

- `ExtensionPolicyService::ContentScriptPatterns`: patterns of scripts that were unregistered still count for processes created later. To do better, each process needs its own history of the patterns that applied while it ran.
- `queryContent` in ext-tabs-base.js: for a Manifest V2 extension with activeTab, executeScript still allows the extension's principal in the processes of all frames it is meant for. Which frames the click covers depends on how they were created, and a wrong "no" gets an honest process killed.
- `MayHaveContentScript`: http(s) patterns for all hosts count in every process, because about:blank of a web page can stay in e.g. a file process. `data:` patterns count everywhere.
- Service workers aren't seen by 0269fd1519fc: if only the worker is debugged, a source of another site can be missing.
- `ChildMayReadResponse` also holds back opaque responses while developer tools are open; it did on prime too.
- The content process still says whether it is third-party, whether the user interacted before, and which sheet triggered a GET request (used for Sec-Fetch-Site and local network access). A lie gives it nothing that it couldn't get otherwise, or can't be told from an honest sheet.
- Storage access prompts can be requested for any site; the user has to agree, and the prompt names both sites.
- Geolocation: a process without permission can start the provider and choose its accuracy, but gets no position. Refusing races with honest windows. A window keeps its grant when the user revokes the permission, until the window is gone, like in the content process.
- Processes for shared web content (without Fission) may load any site as the system, because reader mode needs that and the process isn't tied to a site.
- The UUIDs that `RemoteLazyInputStream::IPCWrite` makes and doesn't always need (nothing next to the socket pair it makes too), CORS preflights and the origin "null" decided in the content process, asserts in debug builds (IndexedDB, initialSecurityCheckDone), commit messages.

### Wrong

- "Reader mode loops between two sites" (cookie bounce): the bounce happens within one request, which necko ends after 20 redirects, and then the reader shows its error page (seen on sec-final: 17 requests, then AboutReaderContentError). A second round only starts if a URL answers with a page the first time and with a redirect to another site the next time, each time. So there is no count of the hops. But the error page itself was a regression, see 0737bbe6f9d0.
- "Internal redirects (HSTS, HTTPS-Only) never update the tainting in the parent": those upgrades aren't internal redirects (`REDIRECT_PERMANENT | REDIRECT_STS_UPGRADE`), so `CheckChannel` runs for them. Internal ones keep the URL.
- "The child can lower the tainting": `MaybeIncreaseTainting` only raises it.
- `ExtensionPolicyService::GetSingleton()` can't be null there.

### More triggers of the same kind, checked

Service workers that pass on a request (`fetch(event.request)`) use their own principal; the page's or the sheet's is only in the interception info. Favicons, media, workers and the PDF viewer use the page's principal or the system's for the page's own site. Extension pages and their frames load as the extension, which is known in their process.

### Tests

Build: `rev` on f16c626c214f, on top of `b11s`. Compared with the same tests on `ipc`; "Processing error" was in no log.

| Tests | Result |
|---|---|
| browser_test_child_requests.js, browser_import_from_other_site.js, browser_ext_remote_css.js, browser_ext_principal_in_web_process.js, browser_PermissionUI_principals.js, browser_storageAccessAutograntRequiresUserInteraction.js, browser_openerAfterUserInteractionHeuristic.js, browser_geolocation_no_permission.js, browser_readerMode_forged_messages.js, browser_readerMode_samesite_cookie_redirect.js | pass; the new checks fail on sec-final |
| storage access tests of antitracking | pass |
| extensions (content scripts, executeScript, insertCSS, activeTab, origin controls, browser and mochitest), permissions, geolocation, XSLT, blobs, HTTPS-only error page | only browser_ext_windows_popup_title.js fails, also on `ipc` |
| dom/security/test/general, reader mode, resending requests and style editor in the developer tools | only browser_localfile_readerMode.js fails, also on `ipc`; browser_trusted_types_*.js failed once because my test left its style sheet behind, and pass with the corrected test |
| geolocation, XSLT, WebSocket, permission, notification, CORS, dom/security/test/general (plain) | test_image_protocol_document_context.html and two notification tests (…serviceworker_show, …swr_worker_show) fail, also on `ipc`; three more notification tests that time out on `ipc` were left out. websocket_hybi/test_receive-arraybuffer.html and test_ext_userScripts_execute_injectImmediately.html timed out once at a load of 50, and passed 5 times after that |
| netwerk/test/unit_ipc, content scripts (xpcshell) | pass |
| wpt IndexedDB up to keygenerator (with all cursor tests) | only blob-slice-put.any.js differs from its expectation: it passes since 220eace30b9e; 7bb2263214cd removes the outdated expectation |
| wpt permissions-policy | only serial-report-only.https.html differs from its expectation, in the same way as on `ipc` |
| userContent.css in a real profile, image and font of another site | load as on `ipc`; on sec-final they're missing |

Not run: gtests (RemoteLazyInputStream.*, IPCBlobUtils.*) for 84bd4acc7725 and 0b69fae3f1e0. The changed test file is not compiled either, because the build slots were taken for long; please build the gtests with the combination.
