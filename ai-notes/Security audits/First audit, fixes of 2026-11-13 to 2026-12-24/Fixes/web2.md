# web2: findings 1, 2, 7 and 8 of findings/2-ipc-storage.md

Working copy ~/tmp/ffperf-wk/sec-web2, branch `sec`, nine commits on top of 897ea882b0ac (= 897ea882b0ac from prime, to be left out). The last commit was 91f6692380ff until I corrected its message; the code is the same.

| Commit | Finding | Subject |
|---|---|---|
| f64f4245c846 | 2 | Sandbox the initial about:blank of a sandboxed document's popup |
| eed1a09af238 | 1 | Keep the IP address space with the document, not the browsing context |
| 74f85bacbc82 | 1 | Give documents from a service worker the worker's address space |
| b56908705aa0 | 1 | Check Early Hints preloads with the address space of the new document |
| d7caf2918cb6 | 1, sibling | Give windows opened by a service worker its whole policy container |
| 68cff736c92e | 7 | Inherit the embedder policy with the policy container |
| abba6edc4d39 | 8 | Check every response that is read from the Cache API with COEP |
| 732a4a315529 | 8, sibling | Check a service worker's opaque responses for credentialless pages |
| 91f6692380ff | 2, sibling | Use the document's sandbox flags for its window.open() loads |

## 2, sandbox escape through a popup's initial about:blank: confirmed, fixed

- The browsing context gets `SandboxFlags` and `InitialSandboxFlags` when it is created, from `nsOpenWindowInfo::mSandboxFlags`, in content processes (`ContentChild::ProvideWindowCommon`, also for `noopener`) and in the parent process (`nsFrameLoader::MaybeCreateDocShell`). `nsWindowWatcher` sets them afterwards only for a window that exists already (`browser.link.open_newwindow` = 1).
- Sibling: `nsWindowWatcher::CreateLoadState` used the browsing context's flags as the triggering sandbox flags. They lack a CSP `sandbox`, so a CSP-sandboxed document whose popups may escape could start downloads through `window.open`. The first version of the commit message also named external protocols; that was wrong: `nsExternalHelperAppService` doesn't look at these flags, and never blocks an external protocol in a top-level window.
- Left: when a sandboxed popup's tab shows a parent-process page (the user opens about:config in it), the new frame loader sets its flags to 0, and they stay 0 when the user goes back. Keeping them would give about: pages an opaque origin. Web content can't cause it.

## 1, Local Network Access: confirmed, fixed

- The address space belongs to the document: policy container, and a new WindowContext field (`OwnerOnly`) for the parent process. The browsing context's field is gone, so 204 responses, downloads, old popups and bfcache no longer change it.
- Every HTTP cache entry stores the peer's address when it is made, not only those of navigations.
- Documents that a service worker makes have the address space of the registration, which is now also stored in serviceworker.txt (as a key/value pair that other versions skip).
- Early Hints preloads use the address of the server that sent the 103.
- `clients.openWindow()` lost the worker's CSP too, unless it had to open a browser window (upstream bug).
- `Unknown` still allows everything. It is now left for: documents that came through a proxy (on purpose: they have no address, and blocking them would break honest pages), documents that aren't from the web (file:, about:, extensions, error pages), cache entries and service worker registrations from before this change, and blank `noopener` popups, which no script can reach.
- Compared by hand on the old and new build: a proxied page, a localhost page and a public page. Proxied and localhost pages load everything without a prompt, as before.
- Left: a compromised content process can still choose the address space in its LoadInfo; subframe navigations are judged by the embedder's address space; preconnect; DNS rebinding of a top-level navigation.

## 7, COEP lost on blob: and about:blank: confirmed, fixed

- The policy is in the policy container, as in the HTML specification. A top-level document in an isolated tab that has none counts as `require-corp`.
- Limit: it isn't written when a policy container is serialized to disk or sent through the message manager, so a blob: link opened with ctrl-click gives a tab that isn't isolated.

## 8, Cache API skips the CORP check: confirmed, fixed

- `Cache.match`, `Cache.matchAll` and `CacheStorage.match` send the embedder policy of their caller; the parent checks every opaque response.
- More holes than the finding had: requests from `cache.keys()`, an empty CORP header, and a comparison of the requester's principal with itself.
- Sibling: a service worker without COEP could give a `credentialless` page opaque responses that it had fetched with cookies. Two disabled wpt files test exactly this; they only needed `registration.active.state` instead of `serviceWorker.state`.

## Merging

- `policy`: LoadInfo.cpp near the constructors, Document.{h,cpp} near `InitCOEP`. `Document::GetEmbedderPolicy()` returns a plain enum now, not a `Maybe`, and `SetEmbedderPolicy()` is gone. `GetEmbedderPolicyForLoads()` reads the window context, which has the inherited policy now, so it fits as it is.
- `ipc`: WindowContext.h next to `EmbedderPolicy`; its rules for sandbox flags fit, since the flags are set at creation.
- `net`: EarlyHintPreloader has one more argument.

## Behaviour that changes

- Popups of a frame with an opaque origin (`sandbox` without `allow-same-origin`) are opaque from the start, so the frame can't script their initial about:blank. This is in the specification.
- In COEP pages, `match()` and `matchAll()` reject with a TypeError for opaque responses without CORP. In `credentialless` pages this also hits entries that were stored with `credentials: "include"` before this change, until they are fetched again, and pages whose service worker has no COEP and passes on responses that it fetched with cookies. Chrome does the same.
- Windows that a service worker opens at a blob: URL have its CSP.
- Extension frames in public pages have no address space (before: Public).

## Tests

All on aclank, headless, on sec-web2b, whose C++ is that of the final commits, unless noted. "Unchanged" is a copy of the `ipc` build (prime 8c8fbd5f298c) with only my test files.

| Tests | Result |
|---|---|
| LNA browser tests (12 files), browser_103_* | all pass; the LNA documents test alone has 41 checks |
| windowwatcher, iframesandbox, iframe_sandbox, fullscreen, printing, COOP/COEP browser tests, dom/cache | pass, except browser_fullscreen-sizemode.js and browser_httpToFileHistory.js, which fail on the unchanged build too (the first according to `ipc`'s report) |
| dom/serviceworkers mochitests | 10,635 checks, 0 unexpected |
| xpcshell: LNA, dom/cache, dom/serviceworkers | 23 files, 0 unexpected |
| gtest ServiceWorkerRegistrar, PolicyContainer, LoadInfo, CSP, OpenWindow, Cache | pass, except two LockstoreKeystoreTest tests that the filter matched by accident; not compared with the unchanged build |
| wpt sandboxing, COOP, the-iframe-element, cache-storage, fetch/local-network-access, CORP, browsers/windows, xslt | 2,239 checks; the only unexpected result was a new pass in coep-blob-popup, whose expectation is updated |
| wpt html/cross-origin-embedder-policy | 769 checks, 0 unexpected; on my first build, which lacked one line of d7caf2918cb6 |
| Fission off: windowwatcher, iframesandbox, LNA documents and navigation; wpt sandboxing and two COEP files | 360 + 80 checks, 0 unexpected |

The new tests fail without the fixes: 42 unexpected results in the wpt files, 8 tasks of the LNA documents test and 2 checks of browser_sandboxed_popup_in_parent_process.js. Three tasks of the LNA documents test (inheriting documents, documents from the cache, request of a removed frame) pass on the unchanged build as well: they guard the new scheme.

Reproducers, on my first build, with and without Fission for sandbox and COEP: none returns the local secret, submits a form or runs the script without CORP any more; the Cache API ones get a TypeError, except for responses without credentials in `credentialless` pages, which are allowed.

Not tested: that each commit builds without the later ones. I only built the whole series.

## Seen on the unchanged build?

"Reproducer" is `/tmp/secvar/work/2-ipc-storage` on the b9 browser (run for the finding), "test" is one of my tests on the unchanged `ipc` build.

| | Seen | How |
|---|---|---|
| (a) 204 navigation of a frame | yes | test |
| (a) 204 navigation of the page | yes | test, reproducer `nocontent` |
| (a) frame whose load is blocked or waits for the prompt | yes | reproducer `iframe`, also after `stop()` |
| (a) popup set back to about:blank | yes | test, reproducer `popup` |
| (a) `noopener` popup of a blob: URL | yes | test, reproducer `inherit` |
| (a) back/forward | yes | test: the public page is Local after going to a local page and back |
| (a) document from the cache | no | read only; the test passes there |
| (a) request of a removed frame | no | read only; the test passes there |
| (a) document made by a service worker | yes | test, reproducer `sw` |
| (a) Early Hints preload | yes | test: the request arrived at the local server |
| (a) window opened by `clients.openWindow()` | yes | test |
| (b) `clients.openWindow()` loses the CSP | yes | test, with a blob: URL in a new tab: its document has no policy |
| (c) page or popup to blob:, popup to about:blank, popup to javascript:, popup of a srcdoc frame | yes, all five | wpt top-level-local-documents: the script without CORP ran |
| (d) `cache.match(url)`, `cache.matchAll(url)` | no hole | rejected, but with InvalidStateError; also rejected wrongly when the CORP header is in lower case |
| (d) `cache.match(request from keys())`, `cache.matchAll()`, `caches.match(url)`, `caches.match(url, options)` | yes, all four | wpt cache-storage-match-methods, `require-corp` and `credentialless` |
| (d) `cache.matchAll(url, { ignoreSearch })` | yes, only `credentialless` | same test, if a response without credentials comes first |
| (d) empty CORP header | no | read only, no test |
| (d) `credentialless` comparison with itself (same URL) | no | read only, no test |
| (e) opaque responses of a service worker for `credentialless` pages | yes | wpt service-worker-coep-none-proxy: "Fetch success" |
| (f) popup's initial about:blank | yes | wpt, reproducers `sbx f`, `sbcspso x` |
| (f) nested popups, with and without `noopener`, links and frames in the popup | yes | the same reproducers; the wpt stops at its first difference |
| (g) downloads with a CSP sandbox | yes | wpt csp_sandbox_window_open_download, with and without `noopener` |
| (g) external protocols | not a hole | see finding 2 |
| (h) tab crash when going back to a symlinked file: page | yes | browser_httpToFileHistory.js, every run (2 on the unchanged build, 2 on mine) |

## Found on the way, not mine

- **Back to a file: page that is a symlink killed the tab.** Open a symlinked file, go to a web page, press Back: "tab crashed". For a load from the session history the parent replaced the result principal's URL with the empty one of the history entry, so it registered the origin of the symlink. The child resolves the symlink again, its document has the origin of the target, and `BrowserParent::RecvNewWindowGlobal` kills the process. All upstream code. The coordinator fixed it in sec-all2 (a87b5f2206c1). `browser_httpToFileHistory.js` shows it, because the test's files are symlinks in the objdir.
- `browser_test_local_network_access_notification.js` and seven files in dom/notification/test (browser_safebrowsing_block.js, browser_userContextId_tag.js, test_notification_basics.html, _serviceworker_show, _swr_worker_show, _worker, _worker_child) fail on aclank in the same way on the unchanged build. They show real notifications, and there is probably no desktop notification service there.

## Review round

Review: /tmp/rev/r12-web2.txt (all reviewers, also claude-mythos-5-2). All of it is based on prime f16c626c214f.

### Fixed

| Commit | What was wrong |
|---|---|
| ab45a971eaf2 | Repairs abba6edc4d39 and 732a4a315529: all opaque responses of a service worker counted as fetched with credentials, so a `credentialless` page got a TypeError when it read from a cache what its worker had fetched without any. The parent now sends the flag of the worker's response with OnStartRequest. |
| 47a4644dc734 | Older than my commits, but eed1a09af238 should have closed it: if only the first part of a page is in the cache, the document got the address space of the server that sent the rest with a 206 (DNS rebinding). |
| ba7920ad10e3 | Older: the target of a redirect kept the address space of the redirecting server if it had none itself (proxy, old cache entry). |
| 23f95828175e | Repairs b56908705aa0: Early Hints of a page without an address space (proxy) used the space of the page that the tab still shows. No test: the test environment can't have a proxied document with a known one before it. |
| 8583807026c2 | Repairs eed1a09af238: Reader View, and frames that a content script points at about:blank, blob: or data:, had an unknown address space, so nothing was checked. |
| 6a1df42a9e92 | Repairs 74f85bacbc82: registering a worker again didn't store the new address space, so old registrations stayed Unknown. A debug assertion that all documents of an origin have the same space was wrong, too. |
| 38f0b8e95ee6 | Repairs d7caf2918cb6: blob: documents opened by a service worker inherited its policy container, but without its COEP. |
| 8086b1a4db17 | Repairs 68cff736c92e: popups of documents in the parent process (chrome pages, `about:` pages without a content process) took CSP, COEP and base URL from browser.xhtml. |
| 66cb80d9b17d | Repairs a9a40a3bffb3: a socket or a broken link can also be deleted just before IsSymlink(). On Windows, a deleted file is skipped now, too. Not tested: the test covers a regular file, and only Linux. |
| 5a4afcff012c | A test only, for a popup of a sandboxed document that reuses a window (`browser.link.open_newwindow=1`), which nothing covered. |
| ab36abf0e429 | Tests only: popups and caches that were left behind, a test of COEP inheritance that passed in isolated tabs without the fix, the macOS expectation of about-blank-popup. |
| 97a06d6ab28a | Three false comments. |

### Real, but left

- **Cache API entries from before the update.** `response_credentials` holds the credentials *mode* there. Old and new entries look the same: the only values are 0, 1 and 2, there is no date or build ID, and a new enum value or schema version would break going back to an older build. Entries of a plain `fetch()` (mode `same-origin`) still work. In a page or worker with `credentialless`, `match()`, `matchAll()` and `caches.match()` reject with a TypeError for opaque entries that were stored from requests with `credentials: "include"` and that have no CORP header; this includes `<img>` and `<script>` requests that a service worker passed to `fetch(event.request)`. The site recovers if it catches the error and fetches again, puts the response again, deletes or renames the cache; clearing the site's data helps as well. A cache-first worker without a `catch` fails that load. Entries with mode `same-origin` that came through a service worker with credentials are let through, but a site can't make new ones.
- **A compromised content process can still choose its address space.** `WindowContext::IPAddressSpace` can be set by the owner process, and the process can send any `parentIPAddressSpace` in a LoadInfo with inner window ID 0 or with worker client info. It was like this before my commits. To close it, the parent has to check both in `NeckoParent`, and must know the space of documents that don't come from the network.
- The serialized PolicyContainer lacks COEP, so a top-level blob: or about:blank document that is restored from the session gets the one of its new parent or none. The format's version would have to change, which older builds can't read.
- Documents from a service worker use the address space of the registration, not that of the response that the worker returned. Old HTTP cache entries and registrations are `Unknown` until they are fetched or registered again, on purpose.
- IndexedDB (89b23bb3b957, not mine): after an unsliced copy, the quota stays charged until the actor of the slice goes away. Releasing it earlier hits `MOZ_RELEASE_ASSERT(IsOnBackgroundThread())` in `QuotaClient::AsyncDeleteFile`.
- `window.open()` takes the sandbox flags of the window it is called on, not of the calling script (same origin only, old).
- CacheOpParent rejects opaque responses whose cross-origin URL redirected back to the page's own origin. `match(url)` with `require-corp` did so before, too.
- There is no test for a symlinked file: page in packaged builds.

### Wrong or harmless

- "After a 304 the page has the address space of the server that sent it": not reproduced. The transaction of a 304 has no body and always ended before the cache was read; an xpcshell test with a changed address in the cache entry passes on the unchanged build. The 206 case next to it is real, see above.
- "A reused window's initial about:blank isn't sandboxed any more, because InitialSandboxFlags isn't set": the initial document is committed as soon as `open("")` returns, and later loads use SandboxFlags. The new test passes on the unchanged build.
- "The sandbox flags of a reused window are replaced by those of the opener": a window that a sandboxed document has opened into can be navigated only by that document (OnePermittedSandboxedNavigator). The load of a second sandboxed frame never starts (tried on both builds), and one with `allow-top-navigation` can navigate the window without a popup.
- "Malformed CORP values are accepted": so does the network check, on purpose. An isolated page can load such a resource directly.
- "The opener isn't used for the address space of a popup's load": the popup's initial WindowGlobal arrives before the load does, and `noopener` had no opener before either.
- "`match()` checks one response only" (DBSchema): that is the one that it returns.
- "IndexedDB: slice(0, size) shares the file": storing the blob itself does so as well.
- "Transient zero flags in nsFrameLoader", "CreateLoadState without a document": no effect, only during teardown.

### Behaviour that changes

- Reader View of a public page, and frames that an add-on's content script loads in one, need the permission for the local network again, as before eed1a09af238. This replaces "Extension frames in public pages have no address space" above.
- A `credentialless` page can read from a cache what its service worker fetched without cookies.
- Early Hints of a proxied page aren't blocked because of the page that the tab showed before.
- blob: windows that a service worker with COEP opens have its COEP.
- A directory listing doesn't break off, or on Windows show a deleted file, if a file is deleted meanwhile.

### Tests

On aclank with a build of all changes. Its nsWindowWatcher.cpp still has one more line, which I dropped afterwards; the test of the reused window ran on prime's version. "Unchanged" is `b11s` with only my test files. I built the series as a whole, not each commit.

| Tests | Result |
|---|---|
| New or extended tests: LNA documents, windowwatcher, two xpcshell files, seven WPT files | all pass. On the unchanged build, the ones for ab45a971eaf2, 47a4644dc734, ba7920ad10e3, 8583807026c2, 6a1df42a9e92, 38f0b8e95ee6 and 8086b1a4db17 fail. |
| mochitest: LNA (without the notification test), browser_103_*, windowwatcher, iframesandbox, reader, dom/cache, dom/serviceworkers | two failures, none from these commits, see below |
| xpcshell: LNA, redirects, ranges, 304, file:, dom/cache, dom/serviceworkers | 63 files, 0 unexpected |
| WPT: cross-origin-embedder-policy, sandboxing, the-iframe-element, cache-storage, local-network-access | 2,075 checks, 0 unexpected |

- browser_localfile_readerMode.js fails in the same way on `ipc` and on the unchanged build: the test's files are symlinks in the objdir.
- dom/serviceworkers/test/test_abrupt_completion.html fails now and then: 7 of 380 runs on the unchanged build, 2 of 183 on mine. From reading the code, the test probably takes the answer of the old worker for that of the restarted one: "service-worker-shutdown" is sent before the old one is terminated.
- No "Processing error" in the logs.
