# Fixes for origin-policy-ipc.md 1, 2, 3, 4, 9, 10, 11 (branch `sec` of ~/tmp/ffperf-wk/sec-policy, base 8c8fbd5f298c)

State: done; HEAD of `sec` is 7375fe126ec4, frozen since the coordinator took it into the combined build.

## Per finding (commits by subject; hashes in the list below)

- **1 `<frame>`**: "Make a <frame> inherit the permissions policy of its document". The specification: HTML makes `<frame>` a navigable container; Permissions Policy 9.4 gives every element other than iframe an empty container policy ("If element is not an iframe element, then return an empty policy directive") and 9.7 applies to every navigable container. So a `<frame>` inherits like `<object>`/`<embed>` and can't delegate to another origin.
- **2 navigation.activation**: "Keep a redirect's URL out of the session history until the load commits".
- **3 Local Network Access**: "Check the policy of a frame's current document for local network access".
- **4 relands**: bug 2072541, bug 2087711, bug 2056124 cherry-picked with `-x`.
  - 2072541 was backed out because browser_downloads_jsonview.js failed. Cause: `Document::MaybeRecomputePartitionKey` gives the JSON viewer's document the partition key of resource://devtools, while `saveBrowser` makes the download with the principal of the page's URL. Repair: "Give a saved JSON viewer page the partition key of its URL".
  - 2056124 was backed out for wpt failures. Cause: the preload test loads cacheable-script.py, which was never committed. Repair: "Use an existing script in the test for preloads from the script cache". Two holes in the upstream fix itself: "Don't give credentialless documents credentialed scripts from the cache".
  - 2087711 was backed out for wpt failures. Cause: the fix also makes "SharedWorker WebSocket doesn't inherit storage access" (storage-access-api/requestStorageAccess-shared-worker) pass, whose expectation was FAIL; an unexpected pass counts as a failure. It is the only such change in the wpt suites that I compared (below). Repair: "Expect WebSockets of shared workers not to use storage access" (deletes the .ini).
- **9 CSP of cached stylesheets**: "Check the imports of a cached stylesheet with the document's CSP".
- **10 COEP/CORP of cached stylesheets and images**: "Key the image and stylesheet caches by the document's embedder policy".
- **11 stale copies of a history entry**: "Update all copies of a session history entry together".

## Commits, in order

- d245a18c4df0 Bug 2072541 - Compute the third-party context of loads from windowless documents from their partition key. r=necko-reviewers,cookie-reviewers,emz,jesup
- eb360f2684a9 Bug 2072541 - Add a test for loads from documents without a window. r=emz,jesup
- 74035a81d0a2 Bug 2087711 - Propagate the worker's third-party context to XHR, WebSocket and imported script channels. r=dom-worker-reviewers,edenchuang
- ba26fbab0006 Bug 2056124 - Extract MaybeCreateSecCheckLoadInfo r=arai
- 90ac24ccc13c Bug 2056124 - Add origin principal and request mode to SubResourceNetworkMetadataHolder r=arai
- ab55e0f07cfa Bug 2056124 - Extract static version of HttpBaseChannel::ProcessCrossOriginResourcePolicyHeader r=necko-reviewers,kershaw
- b01e246af908 Bug 2056124 - Check CORP policy for in-memory cache entry r=arai,necko-reviewers,valentin
- d1a86e93bdb7 Bug 2056124 - Add testcase r=arai,valentin
- 9c639ca33482 Bug 2056124 - Perform CORP check on preload requests r=arai
- 42e73c6ecbbe Bug 2056124: apply code formatting via Lando
- 5d4e706b979e Give a saved JSON viewer page the partition key of its URL
- 4a7a5afd2649 Use an existing script in the test for preloads from the script cache
- 02739ee0793b Don't give credentialless documents credentialed scripts from the cache
- 1d5fa2b95097 Make a <frame> inherit the permissions policy of its document
- b68cb4fc2f4b Check the policy of a frame's current document for local network access
- b3078a77b295 Key the image and stylesheet caches by the document's embedder policy
- 00fc8029d5b1 Check the imports of a cached stylesheet with the document's CSP
- 18716cc9f9bb Keep a redirect's URL out of the session history until the load commits
- e29c656abc36 Update all copies of a session history entry together
- 897ea882b0ac Cache API: remove actors from the list without diagnostic assertions
- 7375fe126ec4 Expect WebSockets of shared workers not to use storage access

## Dropped on the way

- A commit "Let extensions download with SameSite cookies as before" was on this branch as 0706a11a532b and is gone. I had only read the code and believed that bug 2072541 makes an extension's downloads third-party. It doesn't matter for downloads: DownloadCore.sys.mjs sets `forceAllowThirdPartyCookie`, so `ThirdPartyUtil::IsThirdPartyChannel` doesn't read the changed flag. The commit's own test passed on a build without the commit.

## New bug found: use after free in the Cache API since 1c05d36504e4

`CacheWorkerRef::RemoveActor` removed the actor inside a `MOZ_DIAGNOSTIC_ASSERT` unless `RELEASE_OR_BETA` is defined. Since prime turned the diagnostic assertions off, nothing removes it, and `CacheWorkerRef::Notify` uses freed actors when the worker ends. 18 tests with status CRASH in a wpt run of the unchanged build `ipc`, most in service-workers/cache-storage; two core dumps resolve to CacheWorkerRef.cpp:116. Fixed: "Cache API: remove actors from the list without diagnostic assertions". It is on prime as 897ea882b0ac already (moved and tested by the coordinator); my 897ea882b0ac stays on this branch only to keep the test runs clean and must not be moved. Searched for other diagnostic assertions with side effects in all C++ directories (regular expression): none.

## Left

- Finding 9, in-flight loads: a document that joins a stylesheet load which another document of its origin has already started gets imports that were checked with the first document's CSP only. A second load for the same key isn't possible (`LoadStarted` has a release assertion).
- Report-only CSP violations for the imports of a cached sheet aren't reported (as before).
- LNA: a denied frame that navigates itself to a local address is checked with the browsing context of the embedder.
- LNA: the Permissions-Policy header of the requesting document isn't known in the parent (the pref for the header is off by default).

## Behaviour changes

- Documents of one origin with different Cross-Origin-Embedder-Policy no longer share cached images and stylesheets.
- Inline stylesheets with @import are parsed again for each use.
- After history.replaceState() in a frame, going back in another frame no longer brings back the old state of the first one.
- Documents that aren't in a window: their third-party requests no longer carry SameSite cookies, and a storage access grant doesn't count for them (bug 2072541). That includes a file that the user saves from a third-party frame (from reading the code, not tested).
- Workers in third-party frames no longer send or see the first party's cookies with XHR, WebSocket and importScripts (bug 2087711).
- A <frame> obeys the permissions policy of the page around it.

## Tests

"ipc" is the unchanged build with the test files of this branch.

- New web platform tests on ipc: all 7 files fail (15 subtests), as expected.
- browser_history_entry_copies.js on ipc: all 3 tasks fail. browser_test_local_network_access_feature_policy.js on ipc: the 2 new tasks fail. browser_partitionedDetachedDocument.js on ipc: 4 checks fail.
- Reproducers, each run on ipc and on the first build of sec-policy (everything except the Cache API commit and the deleted .ini): all of them work on ipc and none on sec-policy. pp (frame-in-iframe: granted -> denied), lna (via-same-origin-src and frame-in-denied-iframe: "local secret" -> NetworkError), nav (204 and race: victim.test's /secret?uid=12345 -> the page's own URL), css (/csp?k=warm1 import and /coep?k=warm2 import, crosscss, img: true -> false), dom-core's worker cookies (XHR, WebSocket, importScripts: fp=firstparty -> none).
- New web platform tests on sec-policy: all 85 checks pass.
- "norepair" (the build with the relands, but contentAreaUtils.js as before): browser_downloads_jsonview.js fails 3 of 9 checks, the cookie is missing, as in the backout.
- xpcshell on the first build: test_ext_downloads_cookies.js, test_ext_downloads_partitionKey.js, antitracking/test/xpcshell, netwerk/cookie/test/unit: 36 pass, 0 fail.
- wpt suite B (navigation-api, html/browsers/history, html/browsers/browsing-the-web, permissions-policy, geolocation, html/cross-origin-embedder-policy, content-security-policy, css/css-cascade, html/semantics/document-metadata, the-img-element, the-script-element, preload; 20091 checks): compared with ipc, only the new tests change, all to PASS, and addEmbed.window.html timed out once under a load of 100; repeated 15 times on the patched build it passes 15 times.
  - The new test require-corp-load-from-style-and-image-cache.https.html ended with ERROR on both builds in this run, because the browser went away under it: a content process had crashed. All 16 crashes of suite B (8 on each build) are the Cache API bug (CacheWorkerRef.cpp:116), whose fix this first build doesn't have.
- wpt suite A (workers, service-workers, websockets, xhr, cookies, storage-access-api, cookiestore, html/anonymous-iframe, fetch/local-network-access, fetch/api/credentials, fetch/cross-origin-resource-policy; about 14000 checks): compared with ipc, the only change outside of the Cache API crash is the test above.
- Final build (sec-policy2 = 7375fe126ec4):
  - New and relanded wpt files: 85 of 85 checks as expected; browser tests (history copies, LNA, detached document, jsonview): 65 pass, 0 fail.
  - html/cross-origin-embedder-policy, service-workers/cache-storage, storage-access-api, workers/interfaces: 1933 checks, 0 unexpected, no crash. The ERROR and the crashes of suite B are gone.
  - partitioned-cookies-samesite-attribute.https.html showed one subtest less than on ipc in suite A. That is a race in the test: its iframe only starts when the outer test has already ended (visible in the log). The subtest is expected to fail anyway.
  - docshell/test/browser, netwerk/test/browser, netwerk/cookie/test/browser, downloads and jsonview tests: 299 tests; the only failing files are browser_indicatorDrop.js, browser_library_clearall.js, browser_libraryDrop.js and browser_test_local_network_access_notification.js, which also fail on ipc.
  - antitracking/test/browser, sessionstore/test, image tests, docshell, xhr, websocket, workers and permissionspolicy mochitests: these files fail, and all of them fail in the same way on ipc: browser_triggeringClassificationFlags.js (waits for an mp4), browser_tab_label_during_restore.js, browser_mozicon_file.js, test_bug415761.html, test_bug1132427.html (8 wrong pixels on ipc, 12 here).
  - browser_urlQueryStringStripping_telemetry.js failed once here and once on ipc, and passed 9 times here and 8 times on ipc: the test doesn't wait until the list of parameters is loaded.
  - browser_allowListSeparationInPrivateAndNormalWindows.js timed out once on the first build while aclank ran out of memory; it passed 3 times on the final build.
  - The reproducers ran on the first build only; what came later are the Cache API commit and the deleted .ini.


## Review round

Branch `rev` of ~/tmp/ffperf-wk/sec-policy, base c9a252cb2f9a (prime). "I" is the coordinator's list, "M" the second list (claude-mythos-5-2).

### Fixed

- 0db604d4e0b6 **I1, I9: imports of cached stylesheets.** The cache is now keyed by what the document's policies say about imports (the style-src-elem sources that don't depend on an element, enforced and report-only, plus Integrity-Policy), instead of checking the imports of a cached sheet afterwards and evicting it. So a strict document neither evicts the sheet of lax ones nor joins their loads, or they its loads; report-only policies report again. Integrity-Policy would have reported a blocked import twice; that is from reading the code, `security.integrity_policy.stylesheet.enabled` is off by default. This also closes the hole for loads in flight that round 1 left.
- 70241629a220 **I2: scripts and `credentialless`.** The script cache is keyed by the embedder policy too, like styles and images. Before, a script with a CORP header was reused with credentials in a credentialless document, and in the other order a normal document got the one without cookies.
- dca1f74411eb **I3: session history.** The copies keep whether the user interacted with them; a copy whose frames have navigated stays as it is if the reload brought another document; SessionStore hears of a redirected reload of a frame; the current entry is replaced once; undoing an uncommitted redirect doesn't write into the shared state of the old document.
- 8f0ed7d7f2c5 **I6: feature names from content processes.** Unknown names are skipped. In a build without assertions they had no effect.
- 2057520d80d8 **I4, M3: local network access.** The permissions policy is checked before a stored permission counts, for all ancestors, and for navigations that something else than the embedding document starts. For these, it's the policy of the document that starts them (the load info's triggeringWindowId, if its principal is the triggering one), or else of the one in the frame. So a frame can't navigate itself, but a window that it opened may navigate it with its own permission, as fetch/local-network-access/iframe-opener wants. Navigations by the page, by extensions, by the browser, and by documents that already come from a local address don't change.
- 0875e4ac3c3c **M1: sandboxed frames with an allow attribute.** This was a regression by b68cb4fc2f4b. The content process doesn't help here: it also denies such a frame, since a null principal never matches the src entry. So the parent lets the allow attribute match the origin that the sandboxed document was loaded from, but only if the attribute names the feature.
- 9ac766a2af71 **I5: partition keys without a site, or without a scheme** (`privacy.dynamic_firstparty.use_site` = false).
- 2337d5966f1c **I8: hash of the image cache key.**
- 3cb48251c09b **I7: JSON viewer.** The settings are a copy of the document's, with another partition key.
- c0c6c295dd4b **An invalid Cross-Origin-Resource-Policy header counted as permission** for a document with an embedder policy. Older bug; the Fetch standard treats it as no header.
- 322a498bb989 Older bug in a memory report (one token).
- Tests: db5e19ff1fc1, c329ffe43029, e83dfbd34b0a, 03c21ca26692, bd0b980738c1 (new: XHR, WebSocket and importScripts of workers in third-party frames, which only one test covered so far). The last assertion of style-src-cached-stylesheet and the server state of browser_partitionedDetachedDocument.js are repaired in the commits above.

### Left

- M2 (any process could set a frame's container policy): fixed on prime already by 404e3a054052.
- M4, LNA and the document's own Permissions-Policy header: the pref `dom.security.permissionsPolicy.header.enabled` is off, so the header isn't enforced for any feature, and the parent process doesn't know it; that needs a new field of WindowContext.
- LNA: a `data:` worker is checked with the current document of its frame, which can be a new one if the frame navigates at that moment. A change of the allow attribute counts at once and not from the next navigation on (older).
- Stylesheets: a top-level sheet that a nonce allowed and that was redirected; `upgrade-insecure-requests` isn't in the key; a second document with the same report-only policy gets no report of its own for the imports of the cached sheet; the imports of a preloaded sheet are loaded before the policy of a later <meta> element exists.
- `navigation.updateCurrentEntry()`, titles and scroll positions still update only one copy of a history entry (older, not security).
- A reload that ends in a 204 keeps its unused loading entry until the browsing context goes away (older).
- AntiTrackingUtils: a load whose browsing context is gone compares with the loading principal although it knows the top-level one (upstream). The cookies are partitioned anyway, because IsInThirdPartyContext now comes from the partition key.
- The parser of partition keys rejects a port together with the ancestor bit (upstream). Nothing makes such keys, and they would count as third-party now.
- nsICookieJarSettings.idl describes aIsPrivate the wrong way round (upstream).
- `Cache.match()` accepts any value of the CORP header (abba6edc4d39, not mine), also an invalid one.
- ScriptLoader::PreloadURI marks the request as a preload only after the cache lookup: no effect.
- Commit messages, missing reviewer prefixes: they're on prime.

### Wrong or without effect

- `GetCorsIncludeCredentials` failing: it can't fail.
- "A redirected reload doesn't notify SessionStore": wrong for top-level pages, where ReplaceEntry() already does it; right for frames (fixed above).
- "b3078a77b295 alone leaves inline sheets open": right for that commit, but not for the range.

### What an honest user could notice

- A cross-origin frame without `allow="local-network"` (or `loopback-network`) is now blocked from local addresses even if the user has given its site the permission on a page of its own, and it can't navigate itself to a local address. Documents that already come from a local address still can.
- Sandboxed frames with an explicit allow attribute can use the local network again.
- Documents of one origin with different style-src, Integrity-Policy or embedder policies no longer share cached stylesheets or scripts, so some are fetched again.
- A page with an embedder policy no longer gets cross-origin responses with a misspelled or repeated Cross-Origin-Resource-Policy value, as the Fetch standard says.
- After a redirected reload, the back button no longer skips a step.

### Tests

"Old" is sec-final, prime without this round. The local network, permissions policy and new browser tests ran on the final state (bd0b980738c1); docshell and sessionstore on the build before the change to LNAPermissionRequest.cpp in 2057520d80d8; the others also without the `!IsTop()` in SessionHistoryCommit.

- New checks on old: these fail, as they should. Stylesheets: an import that was redirected, two loads at the same time in both orders, a report-only policy. Scripts and `credentialless`: both orders. Invalid CORP: stylesheet, import, image. LNA: 5 checks. History: 3 (steps, user interaction, and the notification for a frame: 0 instead of 1). Detached document: 4. JSON viewer: the allow-list check. The test for the requests of workers passes on old, since the fix is on prime; on ipc it fails 6 of 6.
- New: all 157 checks of the new and changed web platform tests as expected; the 5 browser tests pass.
- wpt html/cross-origin-embedder-policy, content-security-policy, permissions-policy, fetch/cross-origin-resource-policy, fetch/local-network-access, preload, subresource-integrity, navigation-api, the-link-element, the-script-element, css/cssom (19452 checks), compared with old: only the intended checks change, plus these: (1) local-network-access/iframe-opener failed; that was a real mistake in the commit about the policy of a frame, which is fixed in 2057520d80d8. After the fix, the directory passes 3 of 3 runs (249 checks), and permissions-policy is as on old. (2) local-network-access/iframe.tentative failed once: the test's iframer.html adds the frame before there is a body; it passed in the 3 later runs. (3) Three files in the-script-element/moving-between-documents timed out while all four browsers of the run stood still for more than a minute; repeated 10 times on both builds, they pass every time. preload/prefetch-document.html and preload/preconnect.html changed too; the first is a known intermittent failure and passes 10 of 10 on both, the second is expected to fail.
- Mochitests: docshell/test (602 browser and 1155 plain checks, 0 failures), dom/security csp, sri and permissionspolicy (0), the script and stylesheet cache tests (0), antitracking's partitioned and static partition tests (0), sessionstore (3106 passed; browser_tab_label_during_restore.js fails as on ipc; browser_wireframe_basic.js failed once and passed 2 of 2 times alone: if the session is saved during the test, its check finds the `wireframe` of the closed tab, which session.schema.json doesn't know. That is from reading the code; I couldn't repeat it on old, because aclank went away). image, downloads, jsonview and local network tests: 6 files fail, all of them also on ipc (browser_indicatorDrop.js, browser_libraryDrop.js, browser_library_clearall.js, test_bug415761.html, test_bug1132427.html, browser_test_local_network_access_notification.js).
- A temporary test (not committed) counted the requests: a preloaded stylesheet is still fetched once under each kind of policy, also with one in a <meta> element.
- No "Processing error" in any log.
