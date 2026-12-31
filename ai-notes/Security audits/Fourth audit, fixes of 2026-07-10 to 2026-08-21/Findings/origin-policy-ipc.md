# origin-policy-ipc: variants of the upstream fixes of 2026-07-10 to 2026-08-21

(Line numbers are for /home/at/tmp/secaudit4-src)

[CP] = needs a compromised content process. Findings 1, 2 and 4 need only plain web content.

## Finding 1: session restore puts the form data of one site's frames into the frames of another site (script execution in the other site)

- **Rating:** CONFIRMED (reproduced in two ways in the release build with default prefs).
- **Severity guess:** moderate to high. Plain web content gets script to run in another origin; no compromised process. It needs (a) a tab that is restored: reopened after it was closed, restored after a restart or crash, or only discarded and selected again; and (b) a victim page with an `about:blank` frame in design mode (older rich text editors) at a frame position that the attacker can imitate. With any `about:blank` or `about:srcdoc` frame that has form fields, the attacker chooses only their values. A CSP that forbids inline handlers should stop the script, because the frame inherits it (not tested).
- **Original fix:** bug 2054670 (6087fa3421ed) checks which browsing context a process may send session store updates for. What the data is later restored into isn't tied to the document that it came from.
- **Variant:** `docshell/base/CanonicalBrowsingContext.cpp`, `RequestRestoreTabContent`: `mRestoreState->mData->FindDataForChild(context)` finds the data by the offsets of the frames only, and `if (data->CanRestoreInto(aWindow->GetDocumentURI()))` compares only the frame's own URL. The ancestors are never compared. For `about:blank` and `about:srcdoc` the URL says nothing about the site.
- **Path:** the attacker's page has a parser-inserted `about:blank` frame, sets `designMode`, makes a trusted `input` event with `execCommand('insertText')`, and sets the body to markup with an event handler -> the session store saves `children: [{url: "about:blank", innerHTML: ...}]` -> the tab is restored, and the attacker's server now answers the same URL with a redirect to the victim -> the victim's own frame at that position asks (`RestoreTabContentObserver::Observe`) -> `RequestRestoreTabContent` -> `SendRestoreTabContent` to the victim's process -> `SessionStoreUtils::RestoreFormData` -> `SetInnerHTML` -> `bodyElement->SetInnerHTMLTrusted(aInnerHTML, aDocument.NodePrincipal(), rv)`.
- **Tests:** `/home/at/tmp/secaudit4/work/origin-policy-ipc/ss/` (sites `evil.localhost` and `victim.localhost`):
  - `t.py`: close the tab, redirect at the top level, undo close. The handler ran with the origin of the victim and read its cookie; the field in the victim's `srcdoc` frame had the attacker's text.
  - `t2.py`: the same with the victim in a frame of the attacker's page (the frame's URL redirects), and with a tab that is discarded (by `gBrowser.discardBrowser(tab, true)`) and selected again, so nothing has to be reopened. Same result. Whether `browser.tabs.unloadOnLowMemory` discards such a tab by itself was not tested.
  - Control: the attacker's data for a field of its top page was not restored into the victim's field of the same id, because those URLs differ.
- **[CP] part (read, not run):** `SessionStoreParent::RecvIncrementalSessionStoreUpdate` also believes `FormData.uri`. A compromised process can name any page there, so the values (and the markup, in design mode) go into any page that the restored tab is redirected to, not only into `about:` frames.
- **Tried to refute:** session history does this right: after a redirect to another site, the victim's frames load their own content, not the attacker's child entries (`t3.py`). In `t2.py` the saved data has the URL of the attacker's frame and the victim's page is there instead, and its children are filled all the same.
- **Upstream:** `origin/main` has the same code in all files named here.
- **Minimal fix:** in `RequestRestoreTabContent`, restore into a frame only if the saved URL of every ancestor matches the ancestor's current document URI. Nodes without form data of their own have no URL today (see the output of `t2.py`), so the parent has to record it for each node with children, from `WindowGlobalParent::GetDocumentURI()`. Taking the node's own URL from there too, instead of from `FormData.uri`, fixes the [CP] part.

## Finding 2: `cookieStore` change events give a third-party iframe the values of its unpartitioned cookies

- **Rating:** CONFIRMED (reproduced in the release build with default prefs, `network.cookie.cookieBehavior` = 5).
- **Severity guess:** moderate (sec-moderate, privacy). Plain web content bypasses Total Cookie Protection: a tracker's iframe reads name and value of the tracker's first-party cookies on another site, without storage access. No compromised process needed.
- **Original fix:** bug 2050482 (606afcd16b12), which made `CookieStore` itself use the partitioned jar and the cross-site cookie filter for reads. The event path was left as it was.
- **Variant:** `dom/cookiestore/CookieStoreNotifier.cpp`, `CookieStoreNotifier::Create` and `Observe`:
  - `RefPtr<CookieStoreNotifier> notifier = new CookieStoreNotifier(aCookieStore, baseDomain, host, principal->OriginAttributesRef());` where `principal` is `document->NodePrincipal()`, whose origin attributes have no partition key;
  - `if (cookie->OriginAttributesNative() != mOriginAttributes) { return NS_OK; }` is the only jar check. Nothing asks for storage access, `CookieCommons::ShouldIncludeCrossSiteCookie`, or cookie blocking.
- **Path:** any page embeds `https://tracker` -> the iframe sets `cookieStore.onchange` -> the user has (or opens) a first-party tab of the tracker, whose process the iframe shares (`browser.tabs.remote.subframesPreferUsed` = true) -> any change of a non-HttpOnly cookie of the unpartitioned jar -> `CookieServiceParent::AddCookie` sends it to every process that has the unpartitioned key -> `cookie-changed` in the child -> `Observe` -> `change` event in the iframe with name and value.
- **Reproduced:** `/home/at/tmp/secaudit4/work/origin-policy-ipc/b/` (`srv.py`, `t.py`): first-party tab `b.localhost`, then `a.localhost` with a `b.localhost` iframe, then a write by a first-party tab in another process and one by a `Set-Cookie` header. In the iframe, `document.cookie` is empty and `cookieStore.getAll()` gives `[]`, but the events are `+viaDoc=secret1`, `+viaStore=secret2`, `+viaHttp=secret3`.
- **Also wrong in the other direction:** the iframe gets no event for the cookies that it can see (its own writes of `part` and `part2` gave none).
- **Refuting:** the first try, with the iframe opened before any first-party tab, put the two in different processes and the iframe's process didn't have the unpartitioned key. So a first-party tab must have been there first, or the count of processes for the site (4) must be used up. The service worker path (`CookieStoreSubscriptionService::Observe`) compares with the registration's own attributes, which have the partition key, and is right.
- **Upstream:** `origin/main` has the same file, unchanged.
- **Minimal fix:** in `Create`, take the attributes from the principals that `CookieCommons::CheckGlobalAndRetrieveCookiePrincipals` gives for the window (cookie principal, plus the partitioned one), and compare with those in `Observe`; the set must be renewed when storage access is granted. Also apply `ShouldIncludeCrossSiteCookie` there, as `CookieStore::GetInternal` does.

## Finding 3: a process without a cookie service actor can set a cookie for any domain

- **Rating:** CONFIRMED by reading (every link read; not run, because it needs a modified child).
- **Severity guess:** moderate; needs a compromised content process. Cookie tossing / session fixation on any site, in any container the process's principal is accepted for.
- **Original fix:** bug 2050425 (7f6acbd461fe): the check was skipped when the cookie service actor was missing. The fix checks the principal of `aCookieURI`, but the cookie is stored for `aDomain`.
- **Variant:** `dom/cookiestore/CookieStoreParent.cpp`, `CheckContentProcessSecurity`: with an actor, `cs->GetContentProcessCookieAccess(aDomain, aOriginAttributes)` checks the domain; without one, only
  `BasePrincipal::CreateContentPrincipal(aCookieURI, aOriginAttributes)` / `ValidatePrincipal(principal)` is checked and `aDomain` is ignored.
- **Path:** compromised process of evil.test -> `PCookieService.__delete__` (a message of the child, `PCookieService.ipdl`, `parent: ... async __delete__();`), or a process that only hosts a service worker and never made the actor -> `PCookieStore::SetRequest(aCookieURI = https://evil.test, aDomain = "victim.test", ...)` -> `SetRequestOnMainThread`: `domainWithDot = ".victim.test"` -> `CheckContentProcessSecurity` gives `eAll` for evil.test -> `CookieService::AddNative(aCookieURI, ".victim.test", ...)` -> `AddInternal` computes the base domain from the host it is given and runs only `CookieValidation::Validate` (name, value, attributes, prefixes), not `ValidateForHost` / `CheckDomain` -> `CookieStorage::AddCookie` stores a Secure cookie for `.victim.test`.
- **Refuting:** looked for a domain comparison in `RecvSetRequest`, `SetRequestOnMainThread`, `AddNative`, `AddInternal`, `ValidateInternal` and `AddCookie`: none. The only comparison is in the child (`ValidateCookieDomain` in `CookieStore.cpp`). An existing HttpOnly cookie with the same name, host and path isn't overwritten. `GetRequest` and `DeleteRequest` use the host of `aCookieURI`, so they are all right.
- **Upstream:** `origin/main` has the same code.
- **Minimal fix:** in `SetRequestOnMainThread`, after `CookieCommons::GetBaseDomain(etld, aCookieURI, baseDomain, requireHostMatch)`: when `domain` isn't empty, require the host of `aCookieURI` to equal it or to end with `"." + domain`, and `domain` to equal or end with `"." + baseDomain`; else `eSilentFailure`.

## Finding 4: more padding doesn't hide the header size of opaque responses in the Cache API

- **Rating:** CONFIRMED (reproduced in the release build with default prefs).
- **Severity guess:** low to moderate, the same as the original bug (cross-origin information leak by plain web content; no compromised process). Total Cookie Protection limits it: the cookies that go with a `no-cors` request from another site are partitioned, so it works fully only between origins of the same site, for intranet servers, and where the embedded site has storage access.
- **Original fix:** bug 2025732 (2eb4d9c5af74) raised two constants: the random part of the padding from 100 KB to 1 MB (`kMaxRandomNumber`, `dom/fetch/InternalResponse.cpp`) and the rounding from 20 KB to 128 KB (`kRoundUpNumber`, `dom/cache/FileUtils.cpp`). The reported leak was that the headers, the status and the URL list in `caches.sqlite` aren't padded.
- **Variant (the fix is incomplete):** `dom/cache/FileUtils.cpp`, `BodyGeneratePadding`: `return RoundUp(randomSize, kRoundUpNumber) - aBodyFileSize;`. So body plus padding is always an exact multiple of 128 KB, and the metadata isn't part of the sum. The random number is made once per response (`InternalResponse::GeneratePaddingInfo`) and all clones of the response share it.
- **Path:** a page fetches a cross-origin URL with `mode: 'no-cors'`, calls `cache.put()` N times with clones of that one response, and takes the difference of `navigator.storage.estimate().usage`. All N entries add the same multiple of 128 KB, so `difference % (N * 131072)` is exactly the growth of `caches.sqlite`, whatever the random number was.
- **Test:** `/home/at/tmp/secaudit4/work/origin-policy-ipc/pad/t2.py` (200 clones per round; the server alternates between a response with no extra headers and one with seven headers of 500 bytes, as in the bug). After the first round the growth was 98304 or 131072 bytes without the headers, and 884736 to 917504 with them, in every one of 11 rounds: 4.4 KB instead of 0.6 KB per entry. One fetch per state is enough.
- **Tried to refute:** looked for rounding or noise in `StorageManager.estimate()` (none for the origin's own usage, `dom/quota/StorageManager.cpp`); the 32 KB growth steps of the database only limit the resolution, which N compensates.
- **Upstream:** the same code; the fork has no change here.
- **Suggested fix:** let the rounding cover the metadata too: `RoundUp(body + metadata + random) - body - metadata`, where metadata is the length of all stored headers, URLs and the status text of the entry (known in `CachePutAllAction`, `dom/cache/Manager.cpp`, before `BodyMaybeUpdatePaddingSize`). Then the visible sum depends on the header size only by the rounding of a random number. Larger constants don't help.

## Finding 5: SimpleDB in the parent believes the child's persistence type, and works although the feature is off

- **Rating:** CONFIRMED by reading (every link read; not run, because it needs a modified child).
- **Severity guess:** low to moderate, the same as the original (rated sec-moderate): unlimited, never evicted disk use by a compromised content process, for its own origin only.
- **Original fix:** bug 2059185 (646f03709dbf): `Factory::AllocPBackgroundIDBFactoryRequestParent` now requires `metadata.persistenceType() == IDBFactory::GetPersistenceType(principalInfo)`.
- **Variant:** `dom/simpledb/ActorsParent.cpp`, `AllocPBackgroundSDBConnectionParent(const PersistenceType& aPersistenceType, const PrincipalInfo& aPrincipalInfo)`: only `IsValidPersistenceType(aPersistenceType)`, then `new Connection(aPersistenceType, aPrincipalInfo)`. `ipc/glue/BackgroundParentImpl.cpp` validates the principal, but not the type, and there is no check of the pref: `dom.simpleDB.enabled` is read only by the child (`SDBConnection::Create`).
- **Path:** compromised content process -> `PBackground::PBackgroundSDBConnection(PERSISTENCE_TYPE_PERSISTENT, https://evil.test)` -> `Open` -> `OpenOp::FinishOpen` (`mOriginMetadata = {..., persistenceType}`) -> `OpenOp::DatabaseWork` (`GetOriginDirectory` in the permanent repository) -> `FileRandomAccessStream(PERSISTENT)` -> `QuotaManager::GetQuotaObject` returns null for `PERSISTENCE_TYPE_PERSISTENT` -> `Write` requests without any limit, in a repository that eviction doesn't touch.
- **Refuting:** the only users of `@mozilla.org/dom/sdb-connection;1` in the tree are tests (`dom/simpledb/test`, `dom/quota/test`); no pref is read in the parent.
- **Upstream:** `origin/main` has the same code.
- **Minimal fix:** refuse the constructor in `BackgroundParentImpl` when `dom.simpleDB.enabled` isn't set, which removes the whole actor (and the earlier SimpleDB leads) from the attack surface. Otherwise, compare with `IDBFactory::GetPersistenceType`, as IndexedDB does.

## Finding 6: the window that "triggered" a frame load is still the child's claim when storage access is carried over

- **Rating:** CONFIRMED by reading (every link read; not run, because it needs a modified child).
- **Severity guess:** low: needs a compromised process, and the embedded site must already have storage access in that frame.
- **Original fix:** bug 2061799 (190161f9abcf): `AntiTrackingUtils::GetStoragePermissionStateInParent` no longer believes `triggeringStorageAccess` of the child, but reads `UsingStorageAccess` of the triggering window. That window is still found with an id from the child.
- **Variant:** `toolkit/components/antitracking/AntiTrackingUtils.cpp`, `GetStoragePermissionStateInParent`, the `TYPE_SUBDOCUMENT` branch: `loadInfo->GetTriggeringWindowId(&triggeringWindowId)`, `WindowGlobalParent::GetByInnerWindowId(triggeringWindowId)`, and both `crossSiteInitiated` and `triggeringWindowHasStorageAccess` come from that window. `loadInfo->TriggeringPrincipal()`, which is validated, isn't looked at.
- **Path:** page evil.test embeds bank.test, which got storage access with `requestStorageAccess()` -> the compromised process of evil.test sends `PWindowGlobal::LoadURI(bank.test's frame, loadState)` with `TriggeringWindowId` = inner window id of bank.test's own window (known to it from the synced `WindowContext`) -> the `nsDocShellLoadState` constructor copies the id unchecked (`mTriggeringWindowId = aLoadState.TriggeringWindowId();`) -> bank.test's docshell only sets an id if there is none -> `DocumentLoadListener` `loadInfo->SetTriggeringWindowId(aLoadState->TriggeringWindowId())` -> not cross-site, has storage access, `HasStoragePermission` -> the document that evil.test chose loads with unpartitioned cookies. An honest load by evil.test is `crossSiteInitiated` and gets partitioned cookies, which is the protection against CSRF and clickjacking that the storage access specification asks for.
- **Refuting:** `ValidateWithOriginalState` doesn't apply (no pending load state); searched all users of `TriggeringWindowId`: no other check. All web-reachable creators of frame loads (iframe `src`, links, forms, `window.open`, location, meta refresh) set the id, so plain web content can't do this.
- **Upstream:** `origin/main` has the same code.
- **Minimal fix:** also require that `loadInfo->TriggeringPrincipal()` isn't third-party to `channelResultPrincipal`; or in the load state constructor, drop a `TriggeringWindowId` whose window isn't owned by the sending process (when there is no original state).

## Weak leads

All are the same in upstream `origin/main` unless said otherwise.

- IndexedDB, nested event loop in a key path getter or in structured clone (variant of 2051424): `IDBObjectStore::AddOrPut`, `GetInternal` and the cursor methods don't check `IsActive()` again after they converted the value or key. A sync XHR in a getter lets the transaction complete; the call then returns a request that never gets an event, so the write is lost silently. Reproduced in the opt build for a value getter, a cursor and a key; no memory error found (the child actor lives as long as the transaction, the parent refuses the request).
- `ClientManagerService::RemoveSource`: a refused duplicate `ClientSource` removes the entry of the real client (ids are UUIDs, so they must be known) [CP].
- `ClientHandleParent::FoundSource`: `if (mSourcePromiseHolder.IsEmpty())` before `Reject` is inverted; unreachable today. `ClientHandleParent::RecvPClientHandleOpConstructor` ignores the `IPCResult` of `Init`.
- `RemoteWorkerData.clientInfo` of `PSharedWorker` isn't validated (sibling of 2045721); no effect found [CP].
- `cookieStore` change events on a window have no path filter (the page can't read the path-limited cookie by `document.cookie`, but another page of the same origin can).
- `ContentParent::RecvMaybeExitFullscreen` accepts any context of the group [CP].
- `nsDocShellLoadState::ValidateWithOriginalState` doesn't compare the principal to inherit, the partitioned principal, the policy container, post data, headers or load flags. No effect found [CP].
- `WindowGlobalParent::RecvUpdateChannels`: an invalid `ParentProcessChannelHandle` reaches a `MOZ_CRASH` in the parent [CP, denial of service only].
- `AntiTrackingUtils::GetStoragePermissionStateInParent`: `bc->GetParent()->...` with null when a child claims `TYPE_SUBDOCUMENT` for a top context [CP, null dereference only].
- `Pickle::AlignInt` (ipc/chromium/src/base/pickle.cc) now has `MOZ_RELEASE_ASSERT(bytes <= UINT32_MAX - 3)` (from the fix for 2049393). `ReadBytesInto` with a length of 0xFFFFFFFD or more that the child chose therefore crashes the parent; before, the message was refused [CP, denial of service only].
- `ParamTraits<BigBuffer>::Read` (ipc/glue/BigBuffer.cpp) and the `wr::ByteBuffer` one take a `size_t` from the wire, allocate that much, and pass it to `ReadBytesInto`, which takes 32 bits. Above 4 GB the rest of the buffer isn't filled; `malloc` gives fresh zero pages for such sizes, so no leak found [CP].
- `GetDirectoryListingTaskParent::IOWork`: `MOZ_CRASH("Unrecognized filter")` on a filter string from the child [CP, denial of service only].
- `ChannelWin::AcceptHandles` allocates `num_handles` elements, a number from the wire, with an infallible allocation [CP, denial of service only].
- `FileSystemSecurity::ContentProcessHasAccessTo` on Windows: a component such as `.. ` (trailing space) passes the text check. At most this would say whether a directory exists; not tested, no Windows here [CP].
- `BrowserParent::RecvInvokeDragSession`: the policy container and the source window contexts aren't validated; no effect found [CP].
- `WebRenderBridgeParent`: `SetTestSampleTime`, `LeaveTestMode`, `SetAsyncScrollOffset`, `SetAsyncZoom`, `GetAPZTestData` and `GetFrameUniformity` have no `xpc::IsInAutomation()` gate (sibling of 2060153). They reach only the sender's own layers, but the sample time belongs to the compositor of the whole window, so a process could stop or skew animations of the browser UI [CP].
- `ContentParent::RecvBlobURLDataRequest`: the triggering and loading principals are the child's claim (known upstream as 2089478; the child must know the URL's UUID) [CP].

## Bugs of the group

"read" = the diff and the changed functions in the tree; "siblings" = other messages, fields or callers of the same kind were read too. Except for findings 1, 2 and 4 and the IndexedDB lead, nothing was run.

| Bug | What | Result | Depth |
| --- | --- | --- | --- |
| 2025191 | principal validation for postMessage | complete, no variants found | read; siblings: every principal in PContent, PWindowGlobal, PBrowser, PBackground and the protocols that they manage |
| 2025732 | opaque response sizes in the Cache API | incomplete, see finding 4 | read; reproduced |
| 2045119 | unsealed shared memory | complete, no variants found | read; siblings on Linux and Android; `SharedMemoryPlatform_mach.cpp` not read |
| 2058835 | build fix for 2045119 | not security | read only the diff |
| 2045721 | type check of IPCClientInfo | weak lead: `RemoteWorkerData.clientInfo` | read; siblings: all uses of ClientInfo in PBackground, PFetch and PWindowGlobal |
| 2047853 | credentialless responses in the Cache API | complete, no variants found (with the fork's e4b0a0249908 and f53f30fe9f5a) | read; other fields of the cache request and response read |
| 2048699 | history traversal of any context | complete, no variants found | read; siblings: the history messages of PContent |
| 2049339 | received file descriptors | complete, no variants found | read; POSIX and Windows channels; `ipc_channel_mach.cc` not read |
| 2049393 | integer wraps in Pickle and BufferList | weak leads: new release assertion in `AlignInt`; 64-bit sizes in `BigBuffer` | read, with the fork's eb4243060198 and 39ac3f040f3f |
| 2050425 | Cookie Store without a cookie service actor | incomplete, see finding 3 | read; siblings: all messages of PCookieStore |
| 2050482 | cookie change events | incomplete, see finding 2 | read; reproduced |
| 2050536 | process of remote workers (restricted, no text) | complete, no variants found | read; siblings in `ProcessIsolation.cpp` |
| 2051424 | IndexedDB transaction becomes active again | weak lead: nested event loops | read; the nested loops were run for `put`, a cursor and a key, not for index creation |
| 2054416 | RemoteTypeOverride | complete, no variants found | read; siblings: other overrides in the load state |
| 2054657 | NUL in paths | weak lead: trailing space on Windows | read; siblings: directory listing, file creation, Necko file streams |
| 2054665 | file promise flavors in drag and drop | weak lead: unvalidated policy container | read; GTK and Windows code read, macOS and Android not |
| 2054667 | principal of PServiceWorkerRegistration | complete, no variants found | read; siblings: all constructors in `BackgroundParentImpl.cpp` |
| 2054670 | target of session store updates | variant: see finding 1 | read; siblings: other messages of PSessionStore, the restore path; reproduced |
| 2054674 | principal of PServiceWorker | complete, no variants found | as 2054667 |
| 2054677 | srcdoc data in history loads | complete; the fields that still aren't compared are a weak lead (policy container etc. already in secvar2) | read; every field of the load state |
| 2054785 | validation in `ProcessIsolation.cpp` | complete, no variants found | read |
| 2055161 | `chrome:` principal (restricted, no text) | complete, no variants found | read; precursors, expanded, blob, file, about, extension and partitioned principals gone through |
| 2055554 | origins that a process has loaded | complete, no variants found (the container is ignored: known, 2064204) | part 1 and the validation code read; the diffs of parts 2 and 3 not in full; all users of `AllowNotLoadedOrigin` looked at |
| 2055678 | early return for history state updates | complete, no variants found | read |
| 2055681 | ClearStoragesForOrigin | complete, no variants found | read; other parent-only actors of PBackground checked |
| 2055693 | `javascript:` in LoadHistoryEntry | complete, no variants found | read |
| 2057817 | browser id 0 | complete, no variants found | read; siblings: ids of contexts, windows and groups, duplicates included |
| 2058644 | pref branch root longer than the name | complete, no variants found | read, with the later change to the callback domains |
| 2058645 | type flip of a pref | complete, no variants found | read; siblings: `SetUserValue`, `SetDefaultValue`, `FromWrapper`, deletion |
| 2058894 | about:srcdoc in the parent | complete, no variants found | read; `view-source:` and process switches checked; test changes only as diffs |
| 2059185 | persistence type of IndexedDB | variant: see finding 5 | read; siblings: quota clients |
| 2059224 | checked and executed string for eval | complete, no variants found | read |
| 2059832 | forged endpoints | complete, no variants found | read |
| 2060153 | automation-only messages | weak lead: test messages of WebRenderBridge | read; all such messages of PBrowser and PContent |
| 2060498 | system principal for blob URLs | complete; `RecvBlobURLDataRequest` is known upstream (2089478) | read |
| 2060764 | PDocAccessible under PWindowGlobal | complete, no variants found (as in secaudit3) | constructor, BindChildDoc and SetEmbedderAccessible read, not the platform code |
| 2061799 | storage access claimed by the child | incomplete, see finding 6 | read; siblings: users of LoadInfoArgs in antitracking |
| 2062404 | raw pointer to the renderer | complete, no variants found | read; all callers of `PaintAndRequestComposite` in dom and layout/base checked |
