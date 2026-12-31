# policy: fixes for findings/origin-policy-ipc.md

Working copy ~/tmp/ffperf-wk/s4-policy, branch sec, base e2b1800c89f8. The base with only the new tests was built as s4-policy-base (deleted again). The fixed browser is here in ~/tmp/secaudit4/ff-policy (copied through `wk`, because the links in dist/bin point to ~/tmp/ffperf-dev).

## Commits, in order

1. 93816e8f6fed E1. The principal of the document goes along with the form data, the parent validates it and saves its origin (without origin attributes) as `origin` in each node of `formdata`; restoring needs the same URL and the same origin, checked in parent and child. Session files without `origin`: restored if the URL tells the origin (http, https, ...), not for about:blank, about:srcdoc and data:. Opaque about:blank and about:srcdoc documents (sandboxed frames) are never restored. Covers restored, reopened, discarded tabs and GeckoView (same buildRestoreData).
2. 80cc3bbeddeb found on the way: PrivacyFilter (privacy_level 1) shifted the frame positions of form data.
3. 1ac613ba28f8 E2, with the path filter of the weak leads. Both topics (cookie-changed, private-cookie-changed) go through the new check, and events held back during bfcache are only queued after it. The service worker path (CookieStoreSubscriptionService) already filtered right.
4. 037426552961 E3.
5. 4a602a0d9eb7 E5, by the pref.
6. 00d8fffa02cb E6, with the null dereference of the weak leads. Both suggested fixes were not enough or broke honest use: dropping a foreign id isn't enough, since the frame's docshell fills in its own window for 0; requiring a same-site triggering principal breaks location.reload() in the frame, because a history entry keeps the embedder's principal.
7. 3bf37485b8d2 weak lead ClientManagerService::RemoveSource.
8. 64593ab46701 weak lead Pickle::AlignInt.

## Left

- E4 (padding of opaque responses): no small and safe way. `work/fix-policy/pad/del.py`, on the unfixed browser: the growth of caches.sqlite stays visible in navigator.storage.estimate() after the entries, and all padding with them, are deleted (0.65 MB for 200 entries without headers, then 0.83 MB with 7 headers of 500 bytes). So no padding of an entry can hide the size of the headers. RoundUp over body + metadata would also leave the overhead per header of the database, which N clones measure exactly. A real fix has to make the usage that a page sees coarser, or not store the headers of opaque responses in full; both are decisions for the owner or upstream.
- MOZ_CRASH / MOZ_RELEASE_ASSERT on wrong messages (GetDirectoryListingTaskParent, WindowGlobalParent::RecvUpdateChannels and its sibling in CreateDisconnected): deliberate and fail closed, only denial of service by a compromised child.
- ClientHandleParent::FoundSource: the inverted IsEmpty() is unreachable, FindExistingSource already compared the principals.
- WebRenderBridgeParent test messages: only animations can be disturbed; the actor may live in the GPU process, where IsInAutomation() doesn't know the answer, and many tests use them.
- IndexedDB IsActive() after a nested event loop: functional only, needs the check in about a dozen methods.
- The other weak leads have no known effect.

## Noticed, not changed

- SessionStoreUtils.restoreFormData(document, data) (WebIDL, JS version) has no caller any more and only compares the URL; could be removed.
- With browser.sessionstore.privacy_level = 1 the data of about:blank, srcdoc and data: frames in an https page is saved if the page itself has no form data, because PrivacyLevel.check() only looks at the URL. `origin` could now tell.
- Session history: work/fix-policy/hist.py and hist2.py show that going back and reloading don't restore form data into another site.

## Tests

- Reproducers, unfixed `ff` against fixed `ff-policy`: ss/t.py and ss/t2.py (E1): script ran in the victim's editor and "FORGED" was in its srcdoc frame, now both are empty. b/t.py (E2): the frame got viaDoc, viaStore and viaHttp with values, now nothing, and it now gets the events of its own partitioned cookies.
- browser_formdata_origin.js, browser_cookieStore_change_event_filter.js, test_PrivacyLevel.js: pass with the fixes (the first two 5 times), fail in s4-policy-base for the right reasons.
- xpcshell: sessionstore unit, simpledb, quota, netwerk/cookie: 149 tests, 0 unexpected.
- mochitest browser/components/sessionstore/test (236 files): browser_formdata_format.js listed the allowed keys, `origin` added there (passes since); browser_tab_label_during_restore.js fails the same without the fixes.
- mochitest netwerk/cookie, dom/quota, cleardata browser_quota.js: 0 unexpected.
- mochitest toolkit/components/antitracking/test/browser (125 files): browser_triggeringClassificationFlags.js and browser_urlDecorationStripping.js fail the same without the fixes.
- WPT cookiestore, storage-access-api, two service worker client tests: 120 tests, 0 unexpected. requestStorageAccess-cross-origin-iframe-navigation (reload and navigation by the frame itself keep the access, navigation by the page doesn't) 4/4; its -relax sibling 1/2 with and without the fixes.
- gtest Pickle, BigBuffer, DataPipe, TestCookie, QuotaManager, Client: 138 tests, 0 failures. Without the fix, AlignInt's release assert ends TestPickle (read in the code, not run).
- Not run: GeckoView, macOS, Windows, a build of each single commit.
- No test possible for E3, E5, E6 and RemoveSource (needs a modified child).
