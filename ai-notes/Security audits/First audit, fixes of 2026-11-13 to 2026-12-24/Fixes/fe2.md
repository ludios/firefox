# fe2: front end, extension APIs (~/tmp/ffperf-wk/sec-fe2, branch sec)

## For ipc2: "may this extension act in this window"

One function: `Extension.prototype.mayRunInWindow(windowGlobal)` in `toolkit/components/extensions/Extension.sys.mjs`, called by `Hub.mayRunInWindow` in ConduitsParent.sys.mjs for every conduit that isn't an extension page's (envType `content_child`, `userscript_child`, anything unknown). JS, per window, no state per process. It answers true for:

- a window that the extension was activated in (activeTab injection or MV3 "activate on click"): `extension.activatedWindows`, a WeakSet that `queryContent` in parent/ext-tabs-base.js fills before it sends "Execute"/"ActivateScripts" to the child;
- otherwise, if the origin (content principal's URI; a null principal's precursor; for a null principal without precursor, e.g. the JSON viewer, the URI of the parent's `documentChannel`) matches `allowedOrigins` (host permissions now; always contains the extension's own moz-extension origin, so embedded extension pages pass), or the `matches` of a static content script, or an origin that was revoked during this session. Any of these sets that matches all web URLs accepts every window (top-level about:blank and data: have no origin).
- Never in a private window if the extension has no private browsing access.

Not checked, because it can change under a running script: exclude_matches, globs, paths, quarantined domains, restricted domains. Dynamically registered scripts need nothing extra: they are only accepted for or matched against `allowedOrigins`.
For a per-process version: the same sets against the origins of the process (webIsolated site), plus "had an activated window".

Relation to ipc2's 4a87e5dd27c1 (extension principals of web processes in C++): independent, no conflict in meaning; both touch `queryContent` in parent/ext-tabs-base.js, a few lines apart.

## RecvOnLocationChange: left alone

An honest process reports http(s) locations whose origin isn't the principal's in these cases: error pages (principal of about:neterror/certerror/blocked, location of the failed load, sometimes without a failed channel, e.g. a blocked port or a malformed address), the PDF viewer (resource://pdf.js), the JSON viewer (null principal without precursor), and error pages that come back from the session history. A check that lets these through can be avoided with a null or about:neterror principal, so it would protect nothing. The users of `currentURI` were fixed instead. A compromised process can still make the address bar show another URL.

## Status

| Commit | Finding | Regression test (fails on the unchanged build `ipc`) |
| --- | --- | --- |
| e7004dbbfe28 WebExtensions: let content scripts call only their own APIs | 1, functions and principal | xpcshell test_ext_contentscript_forged_context.js (first task) |
| 387b5b0a3cf2 WebExtensions: refuse content scripts in windows that can't have them | 1, windows | same file, other tasks; they also fail with only the first commit |
| 7c64ccc6e5df Password manager: fill logins only into pages of their origin | 2 | browser_context_menu.js: test_context_menu_forged_location, test_fill_login_of_other_origin (on the old code with the old `browser` argument added, so that it fails for the right reason) |
| fe0349d96cdf Password manager: check the origin of logins that are requested by guid | weak lead (guid) | browser_context_menu.js: test_find_login_of_other_origin_by_guid |
| 5030bbda8cae WebExtensions: check the URLs of launchWebAuthFlow in the parent | 3 | test_ext_identity.html: test_checks_in_parent_process |
| e2d8d1e5f0fe Error pages: change settings only after a load that failed | 4, DoH, TLS, enterprise roots | browser_aboutNetError_forgedMessages.js |
| f499a8f9b456 VPN: let only a page whose proxy failed continue without the VPN | 4, VPN | browser_ipprotection_neterror.js (the honest button passes before and after) |
| b90792863766 Safe Browsing: ignore the warning only for the site that was blocked | weak lead (Safe Browsing) | browser_ignore_warning.js (the honest click passes before and after) |
| 7e08746040e9 Page info: take the principal of the page from the parent process | 5 | browser_pageinfo_permissions.js: test_forged_principal |
| eb7add3d04d1 WebExtensions: check the URLs of downloads in the parent process | 6 | test_ext_downloads_download.js: test_download_url_checked_in_parent_process |
| 29c1a139cb92 WebExtensions: keep the search API away from private windows | 7 | browser_ext_search_query.js: test_without_private_browsing_access |
| 97f3dbcaeb72 WebExtensions: open page action popups only in accessible windows | weak lead (pageAction); only a functional bug, no popup opened | browser_ext_pageAction_popup.js: test_openPopup_without_private_browsing_access |
| bf9da5675a59 Link previews: always show the domain of the link | 8 | browser_link_preview.js: test_link_preview_shows_domain |
| d5b6b450a572 AI tabs: ignore messages from ordinary web processes | 9 | xpcshell test_AITabParent.js |
| b54a949e4578 View source: load only the source that was extracted from a selection | weak lead (view source) | browser_partialsource.js: partial_source_forged_url |
| d152d59d144b Report Broken Site: send the report to the tab that was opened for it | functional bug | browser_webcompat.com_fallback.js: testReportGoesToItsTabAfterTabSwitch |
| 4ba9e7fe4e61 Storage access prompt: show IPv6 addresses | functional bug | browser_PermissionUI_prompts.js: test_storage_access_prettify_host_port |

Left or dropped:

- RecvOnLocationChange: see above.
- `identity`: the login window and the check for a redirect still run as system, because SameSite=Strict cookies of the login would be missing otherwise.
- Error pages: SearchCTA:Search (a search in the default engine without a click; upstream's tests for it use error pages without a failed load) and Browser:EnableOnlineMode (every Try again button sends it).
- `sessions.restore()` without ID: browser_ext_sessions_restore_private.js expects the error.
- WebNavigation RECENT_DATA_THRESHOLD: the operands are swapped, but the units differ too (microseconds and milliseconds), and a right check would drop the transition types of slow navigations.
- NewTabAttributionParent.didDestroy (newtab is managed upstream), FormHistory canSearchIncrementally (belongs to fe).

What a compromised web process can still do:

- For an extension with access to all sites (uBlock Origin, password managers): read and change storage.local and storage.sync, read storage.managed, and send messages as its content script. Content scripts really have these rights, so only the extension can protect itself. storage.session, runtime.reload, setUninstallURL and getContexts are closed.
- Send forged `Extension:StorageLocalOnChanged:UUID` process messages.
- Cause a real failed load and then reset the TLS settings to the defaults, turn off enterprise roots, or exclude its own site from DoH, without a click.
- Claim `context.incognito` of a content script context.

## Reproducers

Run on aclank with the changed files over `ipc` (all changed files are symlinks in the objdir, so that equals a build); outputs in aclank:/tmp/secvar/work/2-frontend/fixed/. b2.py and b3.py needed a longer script timeout there, because no tab opens any more.

| Script | Result now |
| --- | --- |
| a1, a2 (contexts, tab messages, reload) | conduit refused, "Bad window for content_child of victim@test"; nothing read, written, received or reloaded |
| b1 (view source, error page) | no tab opens for about:, file: and chrome: URLs; DoH exclusion only for the site that failed. Still possible: TLS reset and SearchCTA on a real failed load |
| b2, b3 (view source) | only `view-source:data:` opens, with a null principal in a `web` process; the honest selection still works |
| c1 (page info, search) | page info shows and changes evil.test; search in the private tab: "Invalid tab ID" |
| k1 (identity, downloads) | own redirect is ignored, no window for file: and about:, "Access denied for URL file:///etc/os-release" |
| n1 (error page host, link preview) | exclusion of evil.test instead of bank.test; the card shows evil.test |
| p1 (context menu logins) | no logins offered or sent, top level and frame, with and without the forged location |

## Tests

On aclank. The changed files are JS, so they were laid over the build `ipc`; the build of this copy (`rbuild sec-fe2 ipc`) also ended with exit 0. "Same on ipc" means that the same subtests fail on the unchanged build.

| Tests | Result with the changes |
| --- | --- |
| xpcshell: all of toolkit/components/extensions and browser/components/extensions, aiwindow/ui, passwordmgr/test/unit | 571 of 573 passed; the other two were an error in my new test, which passes now |
| mochitest: all of toolkit/components/extensions/test/mochitest | no failures (12494 checks) |
| browser: all of toolkit/components/extensions/test/browser | only browser_ext_windows_popup_title.js, same on ipc |
| browser/components/extensions/test/browser: the 103 files about search, page actions, sessions, downloads, scripting, activeTab, content scripts, messaging, storage, permissions, devtools, private browsing and popups | no failures, after an error in my new page action test was fixed |
| passwordmgr: all browser and mochitest files | no failures in the browser files; test_submit_without_field_modifications.html failed once and then passed twice alone (and on ipc) |
| browser-about, -safebrowsing, -pageinfo, -contextMenu, -siteIdentity, ipprotection, viewsource, browser/modules, genai, aiwindow/aitab, reportbrokensite, test_reporturl.html, policy for page info, felt privacy | failures same on ipc: browser_aboutDialog_distribution.js, browser_aboutDialog_referrals.js, browser_contextmenu.js (times out in test_imagelink, so its later tasks didn't run), browser_link_preview.js (test_link_preview_with_typing, only when run after other files), browser_IPPProxyManager.js, browser_BrowserWindowTracker_minimize.js, browser_UpdatePolicyEnforcer.js, five files of reportbrokensite |
| xpcshell: toolkit/components/ipprotection | test_IPPAlwaysOn.js and test_IPPLifecycleHelper.js time out, same on ipc (there test_IPProxyManager.js too, on a busy machine); the causes weren't looked into |

Every new test fails on `ipc` and passes with the changes. (test_mayRunInWindow was never reached there, because an earlier task of its file fails; it calls the new function directly.) No tests were run on Windows or Android (GeckoViewAutocomplete.sys.mjs has a small change). `review-commits` from AGENTS.md wasn't run, because the brief forbids subagents and codex.

## Review round

For /tmp/rev/r2-browser.txt (a23aa69b72ad..0295ba7d0adc). 25 commits on branch `rev` in ~/tmp/ffperf-wk/sec-fe2, on top of prime 52d2dca9e088. "Repairs" names the commit on prime.

### Fixed

| Commit | What | Repairs |
| --- | --- | --- |
| cd137b457684 | context menu on password fields of the browser's own dialogs threw an exception | 7c64ccc6e5df |
| 7f70a9824f18 | unused lookup of logins by guid removed (couldn't work on Android any more) | fe0349d96cdf |
| 36e17bdb0d74 | GeckoView: a chosen login wasn't filled in srcdoc, about:blank and blob: frames; not tested, Android only | 7c64ccc6e5df |
| 6db40b1a734d | pageAction.openPopup could open in a window behind a private one, and grant activeTab there | 97f3dbcaeb72 |
| fe0a662f5dae | search with a tabId took engine and private state from another window | older, next to 29c1a139cb92 |
| 4f6d41745d64 | activeTab counted cross-origin frames as activated | 387b5b0a3cf2 |
| ec6b9e22bb8c | conduit without an extension ID skipped the window check; a web page could message any extension | 387b5b0a3cf2 |
| 4f9beef687a6 (test corrected in 584a9da39c16) | API paths don't lead to inherited functions | e7004dbbfe28 |
| b9b82729ae22 | launchWebAuthFlow rejected everything if the redirect domain pref wasn't normalized | 5030bbda8cae |
| a7d7f597330b | revoked origins are kept once each | 387b5b0a3cf2 |
| d063b9ab7e9e | origin and documentId of a message's sender come from the document that sent it | older |
| a9aa14cff9bc | NS_ERROR_PROXY_NOT_IMPLEMENTED was undefined in JS (missing in xpc.msg): windows without a failure passed, a real 501 didn't | f499a8f9b456 |
| 24bd3b1b2131 | settings change only after a load that really failed; DoH exclusion only for a name that couldn't be resolved | e2d8d1e5f0fe |
| 0cce6e303f84 | Safe Browsing exception only for a load that the classifier blocked; the warning bar follows the blocked site | b90792863766 |
| 8a75a899d590 | HTTPS-Only exception for the site that failed, not the reported location (C++) | older, next to 9a6de8626481 |
| cbde8c35bce1 | AI tabs: no listeners and no updates for documents that aren't viewers | d5b6b450a572 |
| 25941a6ef037 | page info shows the address of the principal for http and https | 7e08746040e9 |
| d887b4bd1265 | view selection source: answer without a URL | b54a949e4578 |
| 84ee9a891afb | startup bundle: a malformed entry is skipped alone; preview entries are skipped by bucket; only integer timestamps | e980e437214d, e755b8d41156 |
| c36b1dc745fc | freshness of the bundle, and of data that gets its missing signature, is checked in the transaction that writes (`onlyIf` of `Database.importChanges`) | e755b8d41156 |
| 1445a6df3db7 | an expired or not yet valid certificate doesn't count as corrupted data | 4e74845fd4f0 |
| 704f0d454145 | first sync also removes records without a timestamp, which no signature covers | older |
| ce0e3b13f878 | get({ verifySignature }) reads the data again after it had to sync | older, more likely since ee4ae8a904b0 |
| d79935ee81d7 | wrong comment | e980e437214d |

### Wrong

- mayRunInWindow and embedded moz-extension: iframes: `allowedOrigins` always has the extension's own origin (test_ext_subframes_privileges.html passes).
- blob: downloads in private windows and containers: the principal of a blob: URL is made with the attributes of the loader; test_ext_downloads_private.js covers both.
- `Schemas.isAllowedInContent` breaks experiments with `content_parent`: content scripts only ever get the built-in schemas (`apiManager` of ExtensionContent.sys.mjs), so no experiment API reaches them, with or without the check. docs/basics.md promises more than the code does.
- Pollution of Object.prototype through an API path: the prototypes of the shared global are frozen. Inherited functions could be called, though; that is fixed.
- The bundle ignores the timestamps of packaged dumps: get() replaces older data by a newer dump.
- permissions.request from content scripts: that module has no parent scope for them. `SIGNERS_BY_BUCKET` with "constructor": verification just fails.
- `ExtensionError` isn't defined in ext-pageAction.js: it is, through the shared global. Named in the file now anyway.

### Real, but left

- A server that controls the x5u address can still make honest local data look corrupted by serving another valid chain, and then an old changeset is accepted. Needs the chain (or its hash) to be stored with the metadata.
- Profiles in which a dump already replaced synced data keep the old signature until the collection changes the next time.
- The bundle sends no "sync" event when it replaces data, and doesn't look at `_syncRunning`; as upstream. `_status` fields of the server are stored though unsigned. If the chain of the first of several signatures can't be fetched, the others aren't tried. The diagram in docs/index.md is still the old one.
- Error pages: TLS and enterprise roots reset after any real failure; Browser:EnableOnlineMode (each "Try again" sends it, offline pages may have no failed channel), Browser:PrimeMitm (acts only if its own request shows an interception), IPP:TryAgain, SearchCTA:Search and Browser:CertExceptionError are unchanged. IPP:ContinueWithoutVPN asks for a proxy failure, not for an active VPN, because the VPN can go down while the page is shown.
- Origins of revoked permissions keep counting for new documents, and content script patterns count by origin only: by design, see 387b5b0a3cf2.
- LoginManagerParent searches by `autoFilledLoginGuid` from the page (guids are random, nothing goes back to the page).
- Page info: title and the address in the General tab come from the page. For documents without an http or https principal, documentURI is still used (PDF viewer).
- Not looked at closely: downloads.open checks its permission only in the child; sidebarAction and Android page actions with private windows; the source of a frame (context menu) uses the address from the page; ReportBrokenSite leaks a listener if the tab is closed; link previews name the domain of the link and not of a redirect's target, and the error card names none.

### test_get_can_verify_signature_pulled

Not caused by the commits. With `NONET=1` the network namespace has no default route. Firefox notices that about one second after its start (`kNetworkChangeCoalescingPeriod`), then `Utils.isOffline` is true and each sync gives up with NetworkOfflineError; get() logs that and returns its empty list. So whichever task happens to sync after the first second fails; g2-w5.log shows "sync status is offline_error" there. All of services/settings/test/unit passes without `NONET=1`, also test_success_with_partial_list, which failed on both builds before. browser_ipprotection_network_error.js needs it off too.

### Tests

On aclank, build of the final state with exit 0 (`rbuild sec-fe2 sec-final`). No "Processing error" in the logs. Each new test of a hole or a bug was also run on `sec-final` with only the test files changed, and fails there, except test_view_source of browser_exception_site.js, which wasn't reached because the task before it timed out there.

| Tests | Result |
| --- | --- |
| services/settings/test/unit, without NONET | pass |
| test_IgnoreList.js and the three url-classifier tests that import into RemoteSettings | pass |
| toolkit/components/extensions xpcshell: contentscript, runtime, permissions, schemas, storage, experiments; mochitest: identity, runtime, sendMessage, tabs, scripting, userScripts, documentId, activeTab, about:blank, subframes | pass |
| browser/components/extensions: page actions, search, activeTab, activeScript, getContexts, connect | pass |
| passwordmgr: browser_context_menu.js and three autocomplete and autofill mochitests | pass |
| browser_aboutNetError_forgedMessages.js, _trr.js; browser-safebrowsing, browser-pageinfo, viewsource, aitab/page; test_AITabParent.js, test_AITabDelete.js | pass |
| dom/security/test/https-only (browser and mochitest), https-first (browser) | pass |
| browser_ipprotection_neterror.js; browser_ipprotection_network_error.js | pass; the second one only without NONET, same on sec-final |

Without a test: 36e17bdb0d74 (Android), a7d7f597330b, d063b9ab7e9e, and the status of a failed channel that didn't fail (can't be forged cheaply). `review-commits` wasn't run (no subagents, no codex).
