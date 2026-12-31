# Second pass: IPC, storage, and what the parent process trusts

HEAD 8c8fbd5f298c. The input was a list of topics, not of commits, so an "original fix" is only named where there is one. Findings 1, 2, 7 and 8 need only web content and were reproduced (headless, throwaway profile, `~/tmp/ffperf/bin/b9/firefox`, BuildID 20261225131856). The others need a compromised content process and were found by reading only.

The fork builds with `MOZ_DIAGNOSTIC_ASSERT` off, so a check that is only an assertion stops nothing. The fork's own commits touch none of the code of these findings.

## 1. Local Network Access can be bypassed by any page, without a prompt

- **Rating:** CONFIRMED, reproduced with web content only, five ways. **Severity:** moderate to high. LNA is on by default (`network.lna.enabled`, `network.lna.blocking`); this makes it ineffective: a public page can send requests to services on localhost or the local network and read whatever CORS lets it read. From the code it also works if the user denied the permission, because the space is set before the permission is looked at. Paths 3 to 5 need a click for the popup (the test turns the popup blocker off). No fork commit touches these files, so upstream has it too. Different from finding 3 of origin-policy-ipc.md, which is about the permissions policy.
- **Where:** `nsHttpChannel::UpdateCurrentIpAddressSpace`, netwerk/protocol/http/nsHttpChannel.cpp:9380, and `GetParentIPAddressSpace`, netwerk/base/nsNetUtil.cpp:4374

```cpp
      bc->SetCurrentIPAddressSpace(docAddressSpace);   // nsHttpChannel.cpp:9402
...
  if (bc) {
    return bc->GetCurrentIPAddressSpace();             // nsNetUtil.cpp:4380
```

- **Cause:** the address space of a *document* is kept on its *BrowsingContext*. It is written when a document load gets its response, or is only waiting for the permission (`ProcessLNAActions` calls `UpdateCurrentIpAddressSpace()` before it asks), not when the new document is committed; and nothing writes it for documents that don't come from the network. `nsHttpTransaction::AllowedToConnectToIpAddressSpace` lets everything pass whose parent address space is Local or Unknown.
- **Paths**, each reproduced by `/tmp/secvar/work/2-ipc-storage/lna/run.sh MODE` against a server on 127.0.0.1, with the page's own server marked public by `network.lna.address_space.public.override`; the control, a direct `fetch` from the same page, stays blocked at the prompt:
  1. `iframe`: append an empty iframe, set its location to `http://127.0.0.1:PORT/`. LNA stops that load, but the frame's BrowsingContext is Local from then on, while its document is still the page's own about:blank. `frame.contentWindow.fetch('http://127.0.0.1:PORT/x')` succeeds, also after `frame.contentWindow.stop()`, which withdraws the first load. No click needed; a prompt may show for a moment.
  2. `nocontent`: the top page navigates itself to a local URL that answers 204 (top-level navigations are exempt from LNA). The page stays, its context is Local. A download or `stop()` at the right moment should do the same (not tried).
  3. `popup`: open a popup on the local URL, then set its location to `about:blank`. The new document has the page's origin and the Local address space.
  4. `inherit`, case blob-popup-noopener: `open(blobURL, '_blank', 'noopener')` makes a context without opener, so nothing is inherited and the space is Unknown.
  5. `sw`: a page opened in a new tab and answered by the site's service worker with a synthesized response: Unknown too.
- **Refutation tried:** srcdoc, blob:, data: and about:blank frames, popups with an opener, and blob: and data: workers inherit correctly and are blocked. The IPDL field is `ParentOnly`, so this isn't about a compromised child.
- **Fix:** let the check use the document, not the context. The policy container already carries the address space for workers (`Document::InitPolicyContainer`) and is inherited by about:blank, srcdoc, blob: and data: documents: have `GetParentIPAddressSpace` read it from the `WindowGlobalParent` of the load's inner window ID, set when the window global is created. For a document from a service worker, use the registration's address space, which is stored already. Smaller first step that closes 1 and 2: write the BrowsingContext field at commit instead of in `UpdateCurrentIpAddressSpace`. Then decide what Unknown means for web content: proxied documents are Unknown on purpose, so they need a value of their own before Unknown can count as Public.

## 2. `window.open()` from a sandboxed frame gives an unsandboxed window, from which everything escapes the sandbox

- **Rating:** CONFIRMED, reproduced with web content only. **Severity:** moderate to high. It works around the missing `allow-popups-to-escape-sandbox` and with it all other restrictions that depend on the document's sandbox flags (tested with `allow-forms`; modals and downloads read the same flags). Needs a frame with `allow-scripts allow-same-origin allow-popups` (a common combination for ads and widgets of another origin) or a page with the same `CSP: sandbox`, and one click for the popup.
- **Original fix that this undoes:** bug 1744352 (0ac9d7016c1c, 2022), "Ensure we set InitialSandboxFlags when opening or replacing toplevel BrowsingContexts". **Regressed by** bug 543435 (39a8a4171bb2, 2025-11-24), which creates the popup's initial about:blank document earlier (from the history of the code; no older build was tested).
- **Where:** `nsWindowWatcher::OpenWindowInternal`, toolkit/components/windowwatcher/nsWindowWatcher.cpp:1178

```cpp
  if (activeDocsSandboxFlags &
      SANDBOX_PROPAGATES_TO_AUXILIARY_BROWSING_CONTEXTS) {
    MOZ_ALWAYS_SUCCEEDS(targetBC->SetSandboxFlags(activeDocsSandboxFlags));
    MOZ_ALWAYS_SUCCEEDS(
        targetBC->SetInitialSandboxFlags(targetBC->GetSandboxFlags()));
```

- **Path:** by then `ContentChild::ProvideWindowCommon` has already called `SetInitialPrincipal`, so `nsDocShell::CreateAboutBlankDocumentViewer` (nsDocShell.cpp:6804) has read `GetInitialSandboxFlags()` as 0 and stored that in the document for good (`blankDoc->SetSandboxFlags(sandboxFlags)`). The document has the opener's principal, so the sandboxed page scripts it. Child frames take the flags of their owner document (`nsFrameLoader::ApplySandboxFlags`), and popups those of the opener document (`activeDocsSandboxFlags = parentDoc->GetSandboxFlags()`), so both get none.
- **Reproducer:** `/tmp/secvar/work/2-ipc-storage/inherit/run.sh sbx f` (cross-origin iframe) and `run.sh sbcspso x` (CSP sandbox); each document tries to submit a form, which the sandbox forbids. `HIT` for the blank popup, for a network page in an iframe in it, for popups that it opens (with and without `noopener`) and for a link clicked in it; no hit for the control, a popup that the sandboxed page opens directly on a network page. The pref `dom.disable_open_during_load` is false in the test, in place of the click.
- **Refutation tried:** without `allow-same-origin` the opener can't reach the popup's document (SecurityError), so nothing escapes. Navigating the blank popup itself to a page applies the flags correctly. The mochitests test_iframe_sandbox_popups*.html only look at popups with a loaded page.
- **Fix:** put the flags into `nsOpenWindowInfo`, and set `SandboxFlags` and `InitialSandboxFlags` on the new context before it is attached, in `ContentChild::ProvideWindowCommon` and in the parent-process path (`nsFrameLoader`); then remove them from `OpenWindowInternal`. That also makes the parent's `WindowGlobalInit.sandboxFlags` right. Add a test for a form and a second popup from the blank popup.

## 3. Any content process can open the storage of any installed extension

- **Rating:** CONFIRMED by reading. **Severity:** high for a compromised content process; it defeats Fission for the data of password managers, blockers, script managers.
- **Where:** `ValidatePrincipalCouldPotentiallyBeLoadedBy`, dom/ipc/ProcessIsolation.cpp:1714

```cpp
  // Web content can contain extension content frames and contain extension
  // content scripts, so any content process may send us an extension's
  // principal.
  if (originScheme == "moz-extension"_ns) {
    return true;
  }
```

- **Path:** `storage.local` lives in IndexedDB under `ExtensionStorageIDB.getStoragePrincipal` (the extension's base URI with userContextId `-1 >>> 0`). The parent puts that principal itself into `Services.ppmm.sharedData` (`Extension.setSharedData("storageIDBPrincipal", ...)`, Extension.sys.mjs and ExtensionStorageIDB.sys.mjs:885), which every content process maps, so the UUID isn't a secret. A compromised site process constructs `PBackgroundIDBFactory`, sends `OpenDatabaseRequestParams` with this principal; `Factory::AllocPBackgroundIDBFactoryRequestParent` (dom/indexedDB/ActorsParent.cpp:9396) calls only `BackgroundParent::ValidatePrincipalInfo`, which returns true. It can then read and write every object store. The Cache, OPFS, LocalStorage and SimpleDB parents depend on the same check.
- **Refutation tried:** looked for a check of the process type (`isExtension`, remote type) in the IndexedDB parent: none. The UUID is random per profile, but is in shared memory. It isn't limited to extensions with a content script on that site.
- **Fix:** it is partly by design: `child/ext-storage.js` opens the database directly in the web process for content scripts. The parent knows which extensions can run in a process, so: for a moz-extension principal in a process that isn't the extension process, require that the origin is in the process's `LoadedOriginSet`, and register it there when the parent loads an extension frame into that process or the extension has a content script for the process's site. Better, but more work: route content scripts' `storage.local` through the parent (as `storage.sync` already goes) and then refuse moz-extension storage principals outside of the extension process.

## 4. HTTP and WebSocket: the parent uses the child's principals, origin attributes and partition key as they are

- **Rating:** CONFIRMED by reading. **Severity:** high for a compromised content process: authenticated reads of any site, in any container. Finding 7 in origin-policy-ipc.md is one instance of this (a system `requestingPrincipal` skips one rejection); this entry is the general cause. It also answers the question left open in network-streams-cache.md: the parent does not validate the partition key.
- **Where:** `LoadInfoArgsToLoadInfo` (ipc/glue/BackgroundUtils.cpp:587) deserializes loading, triggering and inherit principals, `OriginAttributes`, `CookieJarSettings` (including `partitionKey`) and `httpsOnlyStatus` with no validation, although it receives the child's remote type. `HttpChannelParent::DoAsyncOpen` doesn't check either. `NeckoParent::GetValidatedOriginAttributes` (netwerk/ipc/NeckoParent.cpp:135) only copies:

```cpp
    aAttrs = aSerialized.mOriginAttributes;
```

- **Path, HTTP:** the child opens an HTTP channel to `https://victim/` with its choice of origin attributes and partition key, so the parent attaches the victim's cookies. Opaque Response Blocking is the only thing between the response and the child, and `HttpBaseChannel::ShouldBlockOpaqueResponse` (HttpBaseChannel.cpp:3473) decides from fields that the child sent: it returns false for a system loading principal, for `TYPE_INTERNAL_WORKER` and other internal types, for a security mode other than no-cors, for a tainting other than Opaque, and for `HTTPS_ONLY_BYPASS_ORB` in `httpsOnlyStatus`.
- **Path, WebSocket:** `WebSocketChannelParent::RecvAsyncOpen` (WebSocketChannelParent.cpp:55) builds the `Origin` header from the child's triggering principal and takes the origin attributes from the child's LoadInfo, so a compromised process opens an authenticated socket to any site with that site's own `Origin`.
- **Refutation tried:** looked for a check in `HttpChannelParent::DoAsyncOpen`, `NeckoParent::RecvPHttpChannelConstructor`, `CreateChannelLoadContext` and `CookieJarSettings::Deserialize`; none compares with the process's remote type. The document channel path (`DocumentLoadListener`) does validate.
- **Fix:** validate in one place, `LoadInfoArgsToLoadInfo`, for arguments that came from a child: loading, triggering and inherit principals through `ContentParent::ValidatePrincipal` (allowing null and expanded ones), origin attributes against the `BrowserParent` or the remote type, and drop flags that only the parent may set (`HTTPS_ONLY_BYPASS_ORB`, the tainting, the internal redirect state). Start by logging mismatches, because subresource loads from content scripts and from the system principal in content (favicon, `resource:` pages) are legitimate.

## 5. Session storage of any site, in any tab, can be read, written and cleared

- **Rating:** CONFIRMED by reading. **Severity:** moderate to high for a compromised content process: session storage often holds tokens. Upstream knows a part of it: the IPDL argument is marked `NoTaint` for bug 2043810. Pass 1 has weak leads on the origin key and on `ClearStorages`; new here are the read path and the unchecked top context ID.
- **Where:** dom/storage/StorageIPC.cpp: `AllocPBackgroundSessionStorageManagerParent` (1571) takes any `aTopContextId`; `SessionStorageManagerParent::AllocPBackgroundSessionStorageCacheParent` (1421) checks nothing:

```cpp
  return MakeAndAddRef<SessionStorageCacheParent>(aPrincipalInfo, aOriginKey,
                                                  this);
```

- **Path:** browsing context IDs are predictable (process ID and a counter) and those of other tabs are known to every process in the same group. The child constructs a manager for that ID and a cache for the victim's principal and origin key. `SessionStorageCacheParent::RecvLoad` (1345) answers with `manager->CopyDataToContentProcess(originAttrs, mOriginKey, *aData)`; `RecvCheckpoint` (1367) calls `UpdateData` with what the child sent; `RecvClearStorages` clears by pattern.
- **Refutation tried:** `BackgroundParentImpl` only forwards; no use of `BackgroundParent::ValidatePrincipalInfo` on this path.
- **Fix:** validate `aPrincipalInfo`; compute the origin key from it (`StoragePrincipalHelper` / `GenerateOriginKey2`) instead of taking it; accept the top context ID only if the process has a window in that tab. Limit `ClearStorages` to the chrome-initiated path.

## 6. Geolocation without permission

- **Rating:** CONFIRMED by reading. **Severity:** moderate: a compromised process gets the user's position with no prompt, no grant and no indicator, for as long as it lives.
- **Where:** `ContentParent::RecvAddGeolocationListener`, dom/ipc/ContentParent.cpp:4893

```cpp
  RecvRemoveGeolocationListener();
  mGeolocationWatchID = AddGeolocationListener(this, this, aHighAccuracy);
```

- **Path:** the static `AddGeolocationListener` (4881) uses `Geolocation::NonWindowSingleton()`, which has no owner, so `Geolocation::WatchPosition` with a system caller allows the request at once; updates go back through `SendGeolocationUpdate`. The permission was only ever checked in the child, by `nsGeolocationRequest`.
- **Refutation tried:** the message has no principal, window or tab argument, so the parent couldn't check. What remains is `geo.enabled` and the operating system's permission.
- **Fix:** send the window context with the message; accept it only if the process owns that window and its principal (or, for a delegated frame, the top principal) has the `geo` permission or a request that the parent saw accepted. `RecvSetGeolocationHigherAccuracy` is fine as it needs an existing listener.

## 7. A cross-origin isolated tab can switch COEP off by going to a blob: or about:blank document

- **Rating:** CONFIRMED, reproduced with web content only. **Severity:** low to moderate. The document stays `crossOriginIsolated`, with `SharedArrayBuffer`, but can load any cross-origin resource that has no CORP header, which is what COEP exists to prevent (Spectre). Resources with `Cross-Origin-Resource-Policy: same-origin` and Opaque Response Blocking still hold, and third-party cookies are partitioned by default, so the interesting targets are same-site subdomains and hosts on the user's network.
- **Where:** `Document::InitCOEP`, dom/base/Document.cpp:4576: only an HTTP channel sets `mEmbedderPolicy`; `WindowGlobalActor::ComputeInitialFields` (dom/ipc/WindowGlobalActor.cpp:46) inherits only from a parent window. So a top-level document that isn't from HTTP gets no policy, while `CrossOriginIsolated()` comes from the browsing context group and stays true.
- **Reproducer:** `inherit/run.sh coep x` and `run.sh coep y`: a page with `COOP: same-origin` and `COEP: require-corp` does `location = blobURL`; the blob: page reports `isolated,SAB` and runs a script of another origin without CORP. The same for `popup.location = otherBlobURL`, for the reload of a blob: popup, and for a popup navigated to `about:blank`. The first document of a popup and all frames inherit correctly. With `noopener` the new window isn't isolated, so that case is only a deviation from the specification.
- **Fix:** carry the embedder policy in the `PolicyContainer`, as the specification does, so that all local schemes inherit it with the CSP; or, smaller, copy the triggering document's policy in `InitCOEP` when `CSP_ShouldResponseInheritCSP(aChannel)`. As a backstop, a top-level document in an isolated group with no embedder policy should be treated as `require-corp`.

## 8. The Cache API skips the CORP check on three of its read paths (web content)

- **Rating:** CONFIRMED, reproduced. **Severity:** low to moderate: a cross-origin isolated page gets opaque, credentialed responses that COEP should keep out of its process, which is what COEP exists for (Spectre reads with `SharedArrayBuffer` timers). No direct read through the API.
- **Original change:** bug 1603168 (b3acd18a4ce0, 2020). No fork commit touches dom/cache.
- **Where:** `CacheOpParent::ProcessCrossOriginResourcePolicyHeader`, dom/cache/CacheOpParent.cpp:220
  1. `caches.match()` arrives as `TStorageMatchArgs`, which goes to `default: { return; }`.
  2. `cache.matchAll()` without a request: `maybeRequest()` is Nothing, so `principalInfo` stays Nothing and the function returns.
  3. Under `credentialless` the loop ends at the first response fetched without credentials, so the ones after it aren't checked:

```cpp
        if (credentials == RequestCredentials::Omit) {
          return;
        }
```

- **Reproduced** with `/tmp/secvar/work/2-ipc-storage/cache/run.sh PORT`: a non-isolated page of the origin stores two opaque responses (one with credentials) from another origin without CORP; an isolated page (`crossOriginIsolated` is true) reads them. `require-corp`: `cache.match` and `cache.matchAll(url)` fail as they should, `cache.matchAll()` returns both and `caches.match()` returns the credentialed one, while `fetch` of the same URL fails. `credentialless`: also `cache.matchAll(url, {ignoreSearch: true})` returns both. `response.clone()` then copies the body into the process.
- **Fix:** send the embedder policy and the principal with every match operation (or take them from the client info that the parent has), handle `TStorageMatchArgs`, and use `continue` instead of `return` in case 3. Side note: script sees `InvalidStateError` where the specification wants `TypeError`.

## 9. A sliced blob gives its receiver the whole file

- **Rating:** CONFIRMED by reading. **Severity:** low to moderate: crosses the site boundary under Fission, but only for files that one site shared in part.
- **Where:** `RemoteLazyInputStreamParent::RecvStreamNeeded` (dom/file/ipc/RemoteLazyInputStreamParent.cpp:52) and `RecvLengthNeeded` (80), `RecvClone` (37)

```cpp
    storage->GetStream(mID, aStart, aLength, getter_AddRefs(stream));
```

- **Path:** page A does `frameB.postMessage(file.slice(0, 100))`. `RemoteLazyInputStream::CloneWithRange` keeps the same actor and only sets `mStart` and `mLength`; `IPCWrite` sends a clone of that actor and the range as plain numbers. The parent actor that B's process gets knows only `mID`. A compromised B asks `RecvLengthNeeded` for the full length and `RecvStreamNeeded(0, UINT64_MAX)` for the whole file.
- **Refutation tried:** `RemoteLazyInputStreamStorage` stores no range for the ID, and `RecvClone` makes the new actor from `mID` alone.
- **Fix:** give the parent actor the range it may serve: `SendClone(endpoint, start, length)`, where the parent intersects the range with the actor's own; `RecvStreamNeeded` adds the start and clamps the length, `RecvLengthNeeded` clamps too.

## 10. Permission prompts can be shown in another site's name

- **Rating:** CONFIRMED by reading. **Severity:** low to moderate (one user click is needed, but the grant is persistent and for a site that the user trusts). The IPDL arguments are marked `NoTaint` for bug 1501072.
- **Where:** `ContentParent::AllocPContentPermissionRequestParent`, dom/ipc/ContentParent.cpp:5327: `aPrincipal`, `aTopLevelPrincipal`, `aIsHandlingUserInput`, `aMaybeUnsafePermissionDelegate` are passed on as sent; only the tab ID is tied to the process.
- **Path:** `PermissionUI.sys.mjs` `prompt()` looks up the claimed principal: with a stored ALLOW it accepts at once, with none it shows a prompt that names the claimed site, and stores the answer for it. So a compromised process gets a request accepted wherever another site already has the grant, and can get new grants under a trusted name.
- **Refutation tried:** `nsContentPermissionUtils::CreateContentPermissionRequestParent` and `ContentPermissionRequestParent` have no check; the browser element is that of the sending tab.
- **Fix:** send the window context instead of principals and take the principal, the top principal and the user activation from the `WindowGlobalParent`.

## 11. Storage access for any pair of sites, without a prompt

- **Rating:** CONFIRMED by reading. **Severity:** low (tracking protection and cookie partitioning only), but the grant outlives the compromised process. `NoTaint` for bug 2014105.
- **Where:** `ContentParent::RecvStorageAccessPermissionGrantedForOrigin` (dom/ipc/ContentParent.cpp:6633) and `RecvCompleteAllowAccessFor` (6674): any `aTrackingPrincipal`, any `aParentContext`, any `aTopLevelWindowId`, any `aAllowMode`.
- **Path:** `StorageAccessAPIHelper::SaveAccessForOriginOnParentProcess` refuses only system, null and expanded principals and then adds an ALLOW permission `3rdPartyStorage^<tracker>` for the principal of the window that the child named; with `eAllow` it is stored in the profile.
- **Fix:** validate `aTrackingPrincipal` with `ValidatePrincipal`; require that `aParentContext` and the top window belong to a tab in which this process has a window; let the parent decide the mode from the prompt that it showed.

## Weak leads

- Clipboard: `RecvGetClipboard`, `RecvGetClipboardDataIfSmallerThan` and `RecvGetClipboardDataSnapshotSync` check neither user activation nor focus in the parent, so a compromised background process reads the clipboard at any time; the snapshot-sync one also accepts a null window, which skips content analysis. `RecvEmptyClipboard` and `RecvClipboardHasType` are unchecked too. The asynchronous API's permission is enforced in the parent.
- Validation ignores origin attributes everywhere (`STRIP_ALL`, FIXME bug 2064204): a process for one site reaches that site's IndexedDB, cookies, LocalStorage, Cache and OPFS in other containers, partitions and private windows.
- `AllocPBackgroundLSObserverParent(aObserverId)`: the ID is a counter and isn't compared with the process that prepared the observer; a process could race for another one's observer and get that origin's storage events (tiny window; a wrong guess kills the process).
- Blob URL registration with a moz-extension principal passes from any process (same check as finding 3); the extension's CSP should stop scripts in a document loaded from it (not followed further).
- `ContentParent::RecvBlobURLDataRequest` doesn't validate its principals (bug 2089478); the URL is unguessable.
- `IPCBlobUtils::Deserialize`: a null `RemoteLazyInputStream` from a child is only MOZ_ASSERTed.
- `WebrtcTCPSocketParent::RecvAsyncOpen`: raw TCP or TLS to any host, including the local network; only the port is checked, and there is no Local Network Access check.
- HTTP methods from a child: only the token syntax is checked in the parent, so `CONNECT` and `TRACE` pass; a child's `Host` header is copied as well. I found no further effect of `CONNECT`: the transaction doesn't treat it as a tunnel unless the connection info says so (not traced to the end).
- `UDPSocketParent::RecvBind` and `DoConnect` use `localAddr` without a null check (parent crash).
- `DocumentLoadListener::Open` for object loads dereferences `mParentWindowContext` that may be null when the child names a dead window (near-null parent crash).
- `IdleSchedulerParent::RecvDoneGC` and `RecvPrioritizedOperationDone` only assert that there was a request (scheduling only).
- `NeckoParent::AllocPAltDataOutputStreamParent` with neither a channel nor a handle is only MOZ_ASSERTed.
- `RecvSetURITitle`, `RecvCopyFavicon`, `RecvStartVisitedQueries` for any URI: a process can retitle history entries and ask which URLs were visited.
- `RecvPExternalHelperAppConstructor`: the child's LoadInfo influences the download classification and the sandboxed-download check.
- `WebTransportParent` doesn't validate `aBrowsingContextID`; DNS requests and `SpeculativeConnect` take any origin attributes or principal (bug 2089486).
- IndexedDB `ContinuePrimaryKey` with a unique direction or unset keys: assertion or parent crash only.
- `RecvGetIconForExtension` (Android): `aIconSize * aIconSize * 4` can wrap in 32 bits; not followed up.
- `FileSystemWritableFileStreamParent::RecvClose` sent twice: `mClosed.Flip()` only asserts, so the entry is unlocked twice, and the second time may release the lock of another tab of the same origin.
- `TemporaryIPCBlobParent`: the child keeps a writable descriptor of the file behind the finished blob, so a compromised process can change the blob's contents after others got it.
- COOP and sandboxed popups: Firefox keeps the opener where the specification wants the load blocked or the opener cut; known upstream (the web platform test coop-sandbox-cuts-opener is marked as failing).
- `WindowGlobalParent::RecvUpdateCookieJarSettings`, `RecvUpdateSandboxFlags`, `RecvUpdateHttpsOnlyStatus`: the parent takes the child's word for its own window (part of finding 4).

## Depth, per topic

| Topic | Result | How deep |
|---|---|---|
| Principal validation itself (`ProcessIsolation.cpp`) | 3; ignores origin attributes (known, bug 2064204) | read |
| IndexedDB | 3 | factory, database, transaction and cursor message checks read; the database operations not |
| Cache API | 8 | parent actors read and tested; `Manager`, `Context` and `Action` only skimmed for raw pointers |
| OPFS | weak lead | manager, access handle and writable stream parents read; database code not |
| LocalStorage (LSNG), session storage | 5; weak lead | parents read; legacy LocalStorage only skimmed |
| SimpleDB, Quota | nothing found | SimpleDB read; Quota covered by pass 1, here only `RemoteQuotaObjectParent` |
| BroadcastChannel, MessagePort | nothing found | read |
| Service workers, SharedWorker, Clients | nothing found | relied on pass 1; only the client operations' raw `this` checked (disconnected in `ActorDestroy`) |
| HTTP channel, load info, partition key | 4 | read |
| WebSocket | 4 | parent read |
| WebTransport | weak lead | parent's creation read |
| DocumentLoadListener | weak lead | validation of the load state read |
| UDP, TCP, STUN, mDNS sockets, DNS | weak leads | parents read |
| Cookies | origin attributes only (known) | parent read |
| CONNECT, methods, header names | weak lead | read the parent's checks; the transaction only searched for uses of the method |
| Notifications, push | nothing found | push read; notifications covered by pass 1 |
| Clipboard | weak lead | GTK and shared code read, macOS in part, Windows and Android not |
| Permissions, storage access | 10, 11 | read |
| Geolocation | 6 | read |
| WebAuthn, WebIdentity | nothing found | parent handlers read, not the platform code |
| External protocols and helper apps, downloads | weak lead | read |
| File pickers, drag and drop, file handles | nothing found: a child can't name a path it wasn't given | GTK path read, Windows and macOS not |
| Blob URLs, IPCBlob, RemoteLazyInputStream | 9; weak leads | read |
| `nsPipe3.cpp` | nothing found | read whole; bug 2029767's release assertions cover a clone or a second read during a read |
| `EncryptingOutputStream`, `EncryptedBlock` | nothing found | read whole; `DecryptingInputStream` was covered by pass 1 |
| IPCStream serialization | weak lead on null and nested streams | read; nesting depth not tested |
| Fork's Windows pipe changes (`ipc_channel_win.cc`, `pickle.cc`) | nothing found | read the diff only, can't be run here |
| Actors with raw pointers in background tasks | nothing found | searched for raw `this` captures and declared non-owning pointers in the storage, client, worker and network parents; the hits I read are disconnected or pinned. Not exhaustive |
| Remaining `WindowGlobalParent` handlers | weak lead | read briefly |
| CSP inheritance | nothing found | tested 28 ways to create a local document (srcdoc, about:blank, blob:, data:, javascript:, object, embed, popups, reload, history), with controls |
| Sandbox inheritance | 2 | tested the same ways, with an iframe and with `CSP: sandbox` |
| COEP inheritance | 7 | tested the same ways |
| LNA inheritance | 1 | tested frames, popups, workers, service worker |
| Permissions policy inheritance | see pass 1 | not repeated |
| COOP and openers | nothing new | tested popups by URL, via blob: and about:blank, via a redirect, from frames, with three COOP values |
