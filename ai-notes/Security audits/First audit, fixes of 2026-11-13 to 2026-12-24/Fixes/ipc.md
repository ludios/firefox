# Fixes for the parent-side findings (5, 6, 7, 8, 12, 13, weak leads)

Working copy ~/tmp/ffperf-wk/sec-ipc, branch `sec`, 10 commits on 8c8fbd5f298c:

1. c818a1ab9810 Only let the embedder decide about a frame's sandbox flags
2. da68e2ca903c Don't let content processes set fields that the parent process owns
3. d5a05cf534e4 Only accept an HTTPS-Only exception from a toplevel error page
4. 057eceeb8f2b Check that a process can have the system principal before trusting it
5. 7248f9735c70 Only let a frame's embedder set its permissions and referrer policy
6. dc8e1fadc153 Ignore session history messages about tabs of other processes
7. 0fce384cbfdd Check the principal of a session storage cache in the parent process
8. 0989a5cb95ff Check the partitioned origin attributes of cookieStore requests
9. 88fde9bc9a6d Don't crash the parent process if a DOM cache operation is invalid
10. 1430e0fa5357 Validate the principals that come with a location change

## Fixed

- 5, sandbox flags (commit 1): only the parent process and the embedder set `SandboxFlags` and `InitialSandboxFlags`; the owning process of a toplevel context may only add flags (window.open in a sandboxed document, BackgroundThumbnailsChild). `OnePermittedSandboxedNavigatorId`: owner of a new toplevel, once. Everything else is reverted, not killed.
- 13 (commit 2): `IsCaptivePortalTab`, `UseGlobalHistory`, `HasSessionHistory`, `HasRestoreData`, `HadOriginalOpener`, `TimezoneOverride` only from the parent process; `EmbedderPolicy` of a window only from its owner; `ForceEnableTrackingProtection` can be turned on by the owner, not off.
- 6 (commit 3): `RecvReloadWithHttpsOnlyException` needs the current toplevel window and a failed channel that was upgraded.
- 7 (commit 4): the system principal counts in `HttpChannelParent::DoAsyncOpen` only if the process can have it.
- 8 (commit 5): `RecvSetContainerPermissionsPolicy`, `RecvSetReferrerPolicyForEmbedderFrame` only from the embedder.
- 12 (commit 6): `RecvRemoveFromBFCache`, `RecvConsumeHistoryActivation` only from a process with a frame in the page; `RecvRemoveFromSessionHistory` only from the embedder.
- Session storage (commit 7): the cache actor took principal and origin key unchecked, so a compromised process could read the session storage of all sites in all tabs. This is worse than the "weak lead" says. Both are checked now.
- CookieStoreParent (commit 8): the partitioned origin attributes must equal the others apart from the partition key.
- DOM cache (commit 9): an operation of the wrong type doesn't crash the parent process anymore (CacheStorageParent and CacheParent).
- BrowserParent::RecvOnLocationChange (commit 10): both principals are validated. This was already written when the function went to the fixer `fe2` (who handles the unchecked URI in `SetCurrentRemoteURI`); it is the last commit and stands alone, so it can be dropped or moved without touching the others.

## Left

- 13, other fields: `Closed`, `IsPrinting`, `Name`, `UserActivationStateAndModifiers`, `SHEntryHasUserInteraction`, `HasActiveCloseWatcher`, `Loading`, `HistoryEntryCount` and similar are set across processes by honest pages; the media feature overrides, zoom, `DisplayMode` and `AuthorStyleDisabledDefault` are set from content by devtools, PageStyleChild and tests; `IsPopupRequested` and `IsDocumentPiP` only restrict or decorate.
- MIDI: the parent gets neither a principal nor a window with `CreateMIDIPort`/`CreateMIDIManager`, and a grant can be temporary, so a check needs new plumbing.
- Legacy LocalStorage cache: the principal is validated already, and the key is only a hash key there: messages go only to actors with an equal principal. The legacy database actor is refused while LSNG is on (default).
- `FetchParent::RecvFetchOp`: `interceptionTriggeringPrincipal` is honestly a foreign principal or the system principal (a service worker that passes on a navigation it got from the parent process), so it can't be checked against the process. A compromised process can use it to make a cross-site request with SameSite cookies; the same value also comes in with the load info of every PHttpChannel. A fix has to remember in the parent process which intercepted request it is. `associatedBrowsingContextID` is for webRequest and devtools; `isThirdPartyContext` decides about cookies in the same way.
- `RecvRegisterProtocolHandler`: the parent repeats the checks and asks the user with the handler's host. `RecvShowCanvasPermissionPrompt`: only asks the user. `RecvSetSiteIntegrityProtected`: the feature is off, and nothing reads the entry. `RecvInvokeDragSession`: the principal is validated; the window contexts only affect the comparison of source and target.

## New leads, not fixed

- `ContentParent::RecvStorageAccessPermissionGrantedForOrigin` and `RecvCompleteAllowAccessFor` take the tracking principal and the allow mode from content, so a compromised process can grant storage access without a prompt. Honest senders name principals of other sites (window.open heuristics), so a simple principal check breaks them.

## Tests

New or changed, all pass on `sec-ipc` and fail on the unchanged build `ipc` in the expected assertions:

- docshell/test/browser/browser_browsingContext-canSet.js (commits 1 and 2)
- dom/security/test/https-only/browser_iframe_buttons.js (commit 3)
- dom/base/test/test_bug599295.html (commit 4)

Commits 5 to 10 have no test: the senders are C++ code in the content process, and nothing in the suites can play a compromised process that sends other values. For the same reason the tests of commits 1 and 2 only cover the content-side half of the shared check.

Broad runs on `sec-ipc` (logs on aclank, ~/tmp/ffperf-wk/sec-ipc.t-*.log):

- docshell/test, toolkit/components/windowwatcher, thumbnails, dom/documentpip: 374 mochitests, 7356 checks, nothing unexpected.
- xpcshell docshell/test and netwerk/test/unit_ipc: 64 of 64.
- dom/ipc, dom/cache, sessionstorage, localstorage, storageevent, httpsonlyerror: 4 files fail (browser_observer_notification.js, browser_ProcessPriorityManager.js, test_cache.html, test_cache_worker_gc.html), and the same 4 in the same way on `ipc`. The two of dom/cache are the use-after-free in CacheWorkerRef that is fixed in bd7f621a5b00.
- dom/base, dom/html, dom/security, browser/components/sessionstore: 129,677 mochitest checks. 5 files fail (browser_tab_label_during_restore.js, browser_timeout_throttling_with_audio_playback.js, browser_fullscreen-sizemode.js, test_nsITextInputProcessor.xhtml, test_image_protocol_document_context.html), and the same 5 with the same messages on `ipc`.
- wpt cookiestore, webstorage, navigation-api, close-watcher, permissions-policy, fetch/metadata, content-security-policy/sandbox and html/ (sandboxing, history, history-traversal, navigating-across-documents, the-window-object, the-iframe-element, COEP, COOP): 10,832 checks. The 8 crashed or aborted cache-storage tests all crashed at the address of the CacheWorkerRef bug (checked with the core dumps). The other two failing files, open-features-non-integer-screeny.html and permissions-policy/reporting/serial-report-only.https.html, fail with the same messages on `ipc`.
- With `--disable-fission`: docshell/test, dom/ipc, sessionstorage, storageevent, windowwatcher, thumbnails, https-only: 8,122 checks. 4 files fail: the two media timeouts of dom/ipc from above, browser_cross_process_csp_inheritance.js (it asserts two processes, so it can't pass without Fission) and browser_bug2007897.js (all 4 fail the same way on `ipc`).
- browser/base/content/test/browser-captivePortal: 106 checks, only browser_captivePortal_certErrorUI.js fails (the same on `ipc`).

No failure is new in any of these runs.

## Behaviour changes and doubts

- The HTTPS-Only exception button works only on the error page of a toplevel load that was upgraded. The page has had no button in frames since bug 1909396.
- A content process is killed for: setting a parent-only field, or the EmbedderPolicy of a window that it does not run (commit 2; a process that tries it on itself crashes first), and a foreign principal in a location change (10). I found no caller in content that does any of it, and no test run showed such a kill. Commit 4 refuses the channel with NS_ERROR_CONTENT_BLOCKED. Commits 7 and 9 only refuse the actor, because `BackgroundParentImpl::ProcessingError` ignores a constructor that returns null (the messages of 0fce384cbfdd and 88fde9bc9a6d say that the process is killed, which is wrong). The other commits ignore or revert.
- If content code that isn't covered by tests relies on clearing sandbox flags or ForceEnableTrackingProtection from content, that now silently has no effect.
- The build that was tested has the same code as the commits, except for the formatting of StorageIPC.cpp and browser_browsingContext-canSet.js.

## Review round

Branch `rev` of the same working copy, on prime at f16c626c214f. On prime, the commits 1 to 10 above are c818a1ab9810, da68e2ca903c, d5a05cf534e4, 057eceeb8f2b, 7248f9735c70, dc8e1fadc153, 0fce384cbfdd, 0989a5cb95ff, 88fde9bc9a6d, 1430e0fa5357.

### Fixed

- a8dcb595b4ec (repairs c818a1ab9810): the flags of a nested frame must include those that every document in the outer frame has had. The outer frame's current flags aren't right for that, because its sandbox attribute can change after the load, so `CanonicalBrowsingContext::LeastSandboxFlags()` is what its initial, current and all past values have in common. Wrong values are reverted.
- c8d9492cfedf (completes dc8e1fadc153): `RecvRemoveDynEntriesFromActiveSessionHistoryEntry` is ignored unless the sender owns the context or is still unloading its old document there (`mUnloadingHosts`, which already existed for that).
- 38d43f5d4be6: the parent process clears its copies of sessionStorage itself when it gets the notification. `ClearStorages` is gone.
- ce7f9add4bcd: a process gets the sessionStorage of a tab only if the tab is in one of its browsing context groups. Otherwise it gets an empty store (and a warning in debug builds), no kill.
- d5dcd133d8ee: two comments that c818a1ab9810 and 1430e0fa5357 made wrong.
- 0ad781d7a709 (repairs 0989a5cb95ff): `cookieStore.get()` checks for both jars whether the process may read them, including the partition key. `CookieServiceParent::TrackCookieLoad` now notes the partitioned jar for each document load. Before, it didn't for frames that use the unpartitioned jar without the storage access permission (cookie behaviors 0 and 4, tracking protection off for the site), and the check alone would have hidden their partitioned cookies.
- afeccc6b61a3 (repairs da68e2ca903c): `IsCaptivePortalTab`, `UseGlobalHistory` and `TimezoneOverride` are reverted instead of a crash if chrome JS in a content process sets them. This also covers `docShell.loadURI()` and `fixupAndLoadURIString()`. The other fields of that commit have no setter in JS, and their C++ callers run in the parent process only.
- 6854f38fa0ed (repairs the test of 057eceeb8f2b): no uncaught exception in `SpecialPowersChild.loadChannelAndReturnStatus`.

### Real, but left

- HTTPS-Only exception: the status of the failed channel isn't checked. This belongs into 6771082d4ce2 (fe2), and the coordinator adds it: `nsresult status; if (NS_FAILED(failedChannel->GetStatus(&status)) || NS_SUCCEEDED(status)) { return IPC_OK(); }` after the check for `!failedChannel`. `CouldBeHttpsOnlyError` is the worse check: it returns true for NS_OK, and false if the user has turned HTTPS-Only off since. It only raises the bar: a compromised process can cancel its own channel with any error, but it then only gets an exception for the site that it runs.
- `ValidatePrincipal` ignores origin attributes (bug 2064204), so `RecvOnLocationChange` accepts the principals of the process's own site in another container, and `CookieServiceParent::RecvGetCookieList` registers and serves cookies for any origin attributes of the own site. The second one is a way around 0ad781d7a709. A fix belongs into `ValidatePrincipal`; honest principals (about: pages, pdf.js, extension pages, null principals) don't always have the attributes of their browsing context.
- `RecvOnLocationChange` sets the current URI before it validates the principals: no effect. The sender chooses the URI anyway and could send valid principals with it. Nothing in the parent process uses the partitioned principal.
- A popup or an unsandboxed new tab opened by a sandboxed frame: its flags come from the opener's process, and the parent process can't tell which frame of that process opened it.
- `RecvSetContainerPermissionsPolicy`: the policy fixer has it.
- The message of 057eceeb8f2b says that only tests load a document with the system principal in a content process. The inference process does that too, and the check allows it (it asks whether the process can have the system principal).

### Wrong, or not worth a change

- `OnePermittedSandboxedNavigatorId` ignores the value: the sender owns the toplevel context. With a wrong value it can only allow another sandboxed frame to navigate a tab that it can navigate itself.
- `CookieStoreParent::SetRequestOnMainThread` crashes the parent process for bad cookie names: `MOZ_DIAGNOSTIC_CRASH` is compiled out in this fork, and what remains is the refusal.
- `CacheParent.cpp`, a null actor doesn't kill the sender: true, but a wrong operation has no effect either. Only the claim was wrong (corrected above).
- browser_browsingContext-canSet.js needs a tracking protection pref: the pref is off by default and in the test profile, and the test passes in all runs.
- Wording of commit messages.

### What an honest user could notice

- Clearing data (cookies and site data, forgetting a site, an extension's browsingData, a removed container) now also clears the sessionStorage of tabs whose process is gone. Before, it came back when the user returned to the site in such a tab.
- With tracking protection off for a site, or cookies of other sites allowed, `document.cookie` in a frame can now show a partitioned cookie of that frame as soon as it changes. Before, only the server and cookieStore did.

### Tests

Build: "exit 0", from b11s, all commits. After it, only browser_browsingContext-canSet.js changed. Logs on aclank: ~/tmp/ffperf-wk/sec-ipc.t-rev-{a,b,c,w}.log, unchanged build ipc.t-rev-base.log, new tests on old builds sec-final.t-ipcold.log and b11s.t-ipcold2.log. No "Processing error" in any of them, and no crashed tab in the runs on the new build. The warning of ce7f9add4bcd is only in debug builds, so these logs don't show whether it ever came up; the sessionStorage tests would fail if a tab got the empty store by mistake.

- New tests that fail on the old build in the expected place: browser_browsingContext-canSet.js (a nested frame's sandbox is lifted; the tab crashes when a parent-only field is set) and browser_sessionStorage_navigation.js (the old value is still there). browser_cookie_chips.js got a check that `cookieStore` still returns the cookies of both jars in a frame, for three cookie behaviors; it passes on both builds.
- The refusals of c8d9492cfedf, ce7f9add4bcd and 0ad781d7a709 have no test: only a compromised process sends such messages.
- docshell/test/{browser,iframesandbox,navigation,chrome}, netwerk/cookie/test, test_bug599295.html, captive portal, places/tests/chrome, cleardata: 7,994 checks. browser_captivePortal_certErrorUI.js fails (the same on `ipc`). browser_uriFixupIntegration.js timed out once while it waited for the focus of a new window, and then passed 3 of 3 times.
- dom/tests/browser, sessionstorage, storageevent, localstorage, sessionstore, contextualidentity, dom/ipc/tests, browsingData and cookies of extensions, some of antitracking, cookie filtering: 8,782 checks. browser_tab_label_during_restore.js, browser_observer_notification.js, browser_ProcessPriorityManager.js fail as before; browser_usercontextid_tabdrop.js (no drag service) and browser_bug1236512.js (window occlusion) fail the same way on `ipc`.
- wpt cookiestore, partitioned and third-party cookies, webstorage, storage-access-api, sandboxing, the-iframe-element, the-window-object, CSP sandbox: 3,929 checks, only open-features-non-integer-screeny.html fails (the same on `ipc`).
