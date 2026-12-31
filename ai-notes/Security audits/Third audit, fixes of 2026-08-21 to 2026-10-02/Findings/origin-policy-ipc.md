# Origin, policy and IPC: variants of the fixes of 2026-08-21 to 2026-10-02

[CP] = needs a compromised content process. Line numbers are for `/home/at/tmp/secvar2-src`.

## 1. A load state that claims to come from session history skips the parent's checks when it is relayed to another process

CONFIRMED by reading (not run: needs a patched content process). [CP]. Moderate: forged URL, `history.state` and events in another site's document; no direct read of its data.

Original fixes: bug 2049792 (1fd5ada457b5, 9a3aa431e42d, 5886d3514b04: the parent believed the result principal URI etc. of a load state) and bug 2056965 (b07bdfc8364b, 37028e838f26: process-specific IDs of session history entries).

Variant: `nsDocShellLoadState::GetEffectiveTriggeringRemoteType()`, docshell/base/nsDocShellLoadState.cpp:1270:

    if (LoadIsFromSessionHistory() && LoadType() != LOAD_ERROR_PAGE) {
      return RemoteType::NotRemote();
    }

`LoadIsFromSessionHistory()` is `mLoadingSessionHistoryInfo->mLoadIsFromSessionHistory`, which the IPC constructor copies from the child. With NotRemote the constructor skips `ContentTriggeredURILoadIsAllowed`, the principal checks and the result/original URI checks. `DocumentLoadListener::ValidateHistoryLoad` makes up for that, but only for loads that arrive by PDocumentChannel.

Path: PWindowGlobal::LoadURI (or InternalLoad) for a context that the sender may navigate (popup, opener, frame) -> `WindowGlobalParent::RecvLoadURI` (javascript:, group and CanNavigate only) -> `BrowsingContext::LoadURI` (URI check skipped for NotRemote; `CheckFramebusting` returns early for history loads) -> `SendLoadURI` to the victim's process -> `nsDocShell::LoadURI` -> `LoadHistoryEntry` -> `InternalLoad` -> `IsSameDocumentNavigation` (`mActiveEntry->SharesDocumentWith(info)` compares shared state IDs, then `IsSamePrincipalForDocumentURI`) -> `HandleSameDocumentNavigation`: `SetDocumentURI(newURI)`, `mActiveEntry = mLoadingEntry->mInfo`, state object from the attacker's structured clone, popstate/hashchange. So the attacker chooses `location` path and query, `history.state` and the Navigation API key/state of a document of another site.

Links that limit it: the shared state ID must exist in the parent and equal the victim's. IDs are counters from `GenerateProcessSpecificId` (child id bits plus counter), so they can be guessed; a wrong guess is only a refused or ordinary load.

Two smaller things pass the same way without history info: `mNavigationAPIState` of a `#fragment` navigation is taken from the other site's process, and `LOAD_FLAGS_ALLOW_POPUPS` makes `nsDocShell::LoadURI` give the target window user activation.

Refutation tried: looked for an honest sender (setters of LoadingSessionHistoryInfo in a child: nsDocShell.cpp:1081, 1110 and 4018 all in its own docshell, DocumentChannelChild, ContentChild); none goes through PWindowGlobal::LoadURI/InternalLoad, so refusing is safe. Upstream has the same code.

Fix: in `WindowGlobalParent::RecvLoadURI`/`RecvInternalLoad` and `BrowserBridgeParent::RecvLoadURL`, IPC_FAIL if the load state has a LoadingSessionHistoryInfo; drop the NavigationAPIState unless the sender's document principal is same-origin with the target's.

## 2. A web process can load any extension page, in itself or in the extension process, which undoes 3f11768d8cd1

CONFIRMED: the loads were reproduced; the last step (storage) is by reading. [CP]. Moderate: the fork's fix "Validate extension principals from web processes in the parent" (known.md item 82) is incomplete. Upstream accepts every moz-extension principal anyway.

Original fix: bug 2069258 (64bcee60617c: nested schemes in `ContentTriggeredURILoadIsAllowed`).

Variant: `ContentTriggeredURILoadIsAllowed`, docshell/base/nsDocShellLoadState.cpp:116:

    return ValidatePrincipalCouldPotentiallyBeLoadedBy(
        principal, aEffectiveRemoteType,
        {ValidatePrincipalOptions::AllowNotLoadedOrigin});

For `moz-extension` that option makes `ValidatePrincipalCouldPotentiallyBeLoadedBy` (dom/ipc/ProcessIsolation.cpp) return true. The check of `mPrincipalToInherit` in the IPC constructor and `CheckAllowLoadByTriggeringRemoteType` pass the same option. The triggering principal may be the system principal (`AlwaysAllowSystem`), so CheckLoadURI, which knows `web_accessible_resources`, passes too.

Path: PDocumentChannel with a system triggering principal and a `moz-extension:` URI. In a subframe `IsolationOptionsForNavigation` returns Inherit, so the page loads in the web process with the extension's principal; `AboutToLoadDocumentForChild` puts the origin into the process's LoadedOriginSet, after which `ValidatePrincipal` accepts it for IndexedDB, Cache, OPFS, LocalStorage and blob URLs, i.e. also `storage.local`. At the top level the page loads in the extension process with the URL (query, fragment) the attacker chose.

Reproducer: `timeout 100 python3 -I /home/at/tmp/secaudit3/work/origin-policy-ipc/ext1.py`. With the page's own principal the frame stays put; with a system triggering principal the page `private.html`, which isn't web accessible, loads in the frame in the `webIsolated=http://127.0.0.1` process with the principal `moz-extension://...`, and in the `extension` process at the top level.

Fix: for loads triggered by a process that isn't the extension process, allow a `moz-extension:` URI or principal to inherit only if the extension's origin is in the process's LoadedOriginSet, or the path is web accessible for the origin that really triggers it (never judged by a system principal from a web process).

## 3. The check that fixed 2068406 makes the parent open a network path that the child names (Windows)

CONFIRMED by reading (Windows only, not run). [CP]. Moderate: it leaks the user's NTLM response (user name, domain, crackable hash) to a host of the attacker's choice, without any dialog or click. Known finding of the same class: "the parent opens a DLL path that a child names".

Original fix: bug 2068406 (3d39d95ab1c8, relaxed by f7b4bd0e24a8 for bug 2077390): the display directory from the child went to the OS dialog unchecked.

Variant: `FilePickerParent::RecvOpen`, dom/ipc/FilePickerParent.cpp:303:

    if (!aDisplayDirectory.IsEmpty()) {
      nsCOMPtr<nsIFile> localFile;
      if (NS_SUCCEEDED(
              NS_NewLocalFile(aDisplayDirectory, getter_AddRefs(localFile))) &&
          localFile &&
          nsBaseFilePicker::IsPotentiallyReadableDirectory(*localFile)) {

Path: a web process sends PFilePicker::Open with `aDisplayDirectory` = `\\host\share` -> `NS_NewLocalFile` (nsLocalFile::InitWithPath refuses UNC paths only if `network.file.disable_unc_paths` is set; default false, xpcom/io/FilePreferences.cpp:88) -> `IsPotentiallyReadableDirectory` (widget/nsBaseFilePicker.cpp:417) -> `nsLocalFile::IsDirectory` -> `GetFileAttributesW` in the unsandboxed parent, on the main thread. Windows connects to the host by SMB and logs on with the user's credentials. This is before `Open()` and thus before `MaybeBlockFilePicker`, needs no user activation, and works from a background tab, whose picker is then refused without a visible trace. It also blocks the parent's main thread while the host doesn't answer. Before the fix the path reached only the dialog, so this needed a visible dialog.

Refutation tried: `CreateFilePicker` needs only a browsing context that the sender owns; the content sandbox itself doesn't allow the child to make this connection (that is why it matters). The sibling actors which take a path are fine: PFileSystemRequest and GetFilesRequest ask `FileSystemSecurity` before any I/O, PFileCreator is only for the file process. Upstream has the same code.

Fix: don't touch a directory which the process wasn't given: accept `aDisplayDirectory` only if it is a local drive path (no `\\` prefix, no device namespace), or better, let the parent look up the last directory itself (content prefs, last picked file) instead of taking it from the child.

## 4. Nonces are not hidden in documents that inherit a CSP from a header (srcdoc, about:blank, blob:)

CONFIRMED (reproduced). Plain web content. Low: it weakens a mitigation (leak of a nonce through CSS selectors or other injected markup without script), no direct effect. Upstream has it too.

Original fix: bug 2066321 (14faf842ea3b). It corrected which elements are nonceable; comment 0 of the bug also says that an inherited srcdoc exposes the nonce attribute, and no commit of the period handles that part.

Variant: `Document::InitCSP`, dom/base/Document.cpp:4210:

    if (!cspHeaderValue.IsEmpty()) {
      mHasCSPDeliveredThroughHeader = true;

`cspHeaderValue` is only the document's own response header. A CSP that came with `inheritedCSP` doesn't set the flag. The three places that hide the nonce (`nsGenericHTMLElement.cpp:991`, `SVGElement.cpp:375`, `MathMLElement.cpp:766`) ask only `OwnerDoc()->GetHasCSPDeliveredThroughHeader()`. The HTML standard asks whether the CSP list of the document's policy container has a policy that a header delivered, and that list is cloned into these documents.

Reproducer: `timeout 100 python3 -I /home/at/tmp/secaudit3/work/origin-policy-ipc/nonce.py`. A page with the header `script-src 'nonce-abc'`; for a `<script nonce=abc>` each document reports `getAttribute("nonce")` and `matches("[nonce^=a]")`:

    http page    ""     false
    srcdoc       "abc"  true
    about:blank  "abc"  true
    blob:        "abc"  true

The inherited policy is enforced in all three (scripts with the nonce ran, scripts without it did not), so the nonce is one that matters, and it is the same as the parent's.

Refutation tried: a policy from `<meta>` isn't supposed to hide nonces, but this one comes from a header. The attacker needs injection of markup or CSS into such a child document, not script.

Fix: in `InitCSP`, also set `mHasCSPDeliveredThroughHeader` when the inherited CSP has a policy whose `getDeliveredViaMetaTagFlag()` is false. The flag is already kept when a CSP is copied, serialized or sent over IPC (`deliveredViaMetaTagFlag` in PBackgroundSharedTypes.ipdlh), so nothing else has to change. Policies that extensions or the browser add also have the flag false; that only hides more.

## Weak leads

- DocumentLoadListener.cpp:134/160: `LOAD_ERROR_PAGE` from the child with any URI gives sandbox flags 0 and no history entry; require an error page URI.
- BrowsingContext.cpp `LoadURI`: `LOAD_FLAGS_DISABLE_TRR`/`FORCE_TRR` from another process's load state changes the DefaultLoadFlags (DoH) of any context in the group.
- The parent believes `mTriggeringSandboxFlags`, `HasValidUserGestureActivation`, `ForceAllowDataURI`, `ReferrerInfo` and `LOAD_FLAGS_FROM_EXTERNAL` of a child's load state.
- docshell/base/nsDocShellLoadState.cpp: a forged system triggering principal passes by PDocumentChannel to `nsExternalHelperAppService::LoadURI`, although `ContentParent::RecvLoadURIExternal` refuses it: `ContentDispatchChooser._hasProtocolHandlerPermission` then starts the `mailto:` handler without user activation, and for other schemes shows the prompt without the site's name. [CP]
- `BrowserBridgeParent::InitWithProcess` and `ContentParent::CreateBrowser`: if `OpenPBrowserEndpoint` fails after `RegisterRemoteFrame`, nothing calls `UnregisterRemoteFrame`, while `mBrowserParentMap` holds raw pointers (2073703 fixed only `RecvConstructPopupBrowser`); I found no way to make it fail there.
- `BrowsingContext::CreateFromIPC`: the parent doesn't derive a popup's sandbox flags from its opener, so a compromised process can leave them out. [CP]
- `ContentParent::RecvCreateWindow` with no opener: `aParent` may be any browsing context and the OriginAttributes are only compared with the new context's own. [CP]
- `WebrtcTCPSocket::SetTabId`, dom/media/webrtc/transport/ipc/WebrtcTCPSocket.cpp:73: takes any tab ID from the child, so the proxy auth prompt can belong to another process's tab. [CP]
- `BackgroundChannelRegistrar::NotifyChannelLinked`/`DeleteChannelIfMatches`: on a process mismatch the entries are removed anyway, so a process that guesses a channel ID can stall another's request. [CP]
- `ContentParent::RecvSetClipboard` doesn't check that the requesting window belongs to the sender (the get messages do); only content analysis uses the window. [CP]
- dom/indexedDB: `ValueWrapper::Clone` in IDBObjectStore.cpp doesn't have the deferral that 2053649 gave `Key::SetFromJSVal`, and `BackgroundCursorChild` responses are never deferred; a getter with a nested event loop can make a request follow the commit, for which the parent kills the content process. I found no memory error.
- `IDBTransaction::DrainDeferredResponses` lowers the pending count without the commit logic of `OnRequestFinished`, so a transaction can hang.
- The fix of 2059196 (5f6d0d470030) was undone for one order of events by f5f116a9a08a (bug 2087199, upstream too): `nsDocShell::FirePageHideNotificationInternal` no longer aborts, so a `pushState` that a precommitHandler parks while a cross-document load is in flight commits in the pagehide handler, in the middle of the document's commit (reproduced: `work/origin-policy-ipc/commit.py`, controls `ctl2.py`). A plain `pushState` in pagehide is allowed and leaves the same history after `location.href`; the only difference I saw is that `location.replace` then adds an entry instead of replacing, probably because `CommitNavigateEvent` leaves `mLoadType` at LOAD_PUSHSTATE, which `AddState` restores. So it is a bug to fix, but gives a page nothing new. Child frames of the navigating document behave the same.
- Not security, seen on the way: after `location.replace` with a `pushState` before the response, `navigation.currentEntry` is null in the new document and the pushed entry, not the original one, is replaced (`ctl2.py`, case `early`).

## Bugs of the group

"Read" means the fix, the code around it and the siblings named in the task; bug comments of 2053240, 2056965 and 2075623 are restricted.

| Bug | What it was | Result |
| --- | --- | --- |
| 2049792 | result and original URI of a load state or history entry believed | variant: see 1 |
| 2050774 | precursor of null principals not checked; principal to inherit after redirects | complete, no variants found; read |
| 2051106 | pref callback list changed while notifying | complete, no variants found; read, with the fix 728750bed8d0 |
| 2053240 | initial values of synced fields came from the child | complete, no variants found; read. Weak lead on popup sandbox flags |
| 2053649 | raw pointers between IDB cursor, request and actor | complete, no variants found; read. Two weak leads |
| 2055028 | needless reload by a history message | complete, no variants found; read |
| 2055705 | dropped links loaded with a stronger principal | complete, no variants found; read |
| 2056965 | process-specific IDs not checked | variant: see 1 |
| 2058644 | trailing dot in a pref callback domain | complete, no variants found; read, with the fix d8fa47080dcd |
| 2058645 | pref update that flips the type | complete, no variants found; read, with the fix 36791c923c65 |
| 2058647 | trailing dot handled differently when a pref observer is added and removed (use after free) | complete, no variants found; read |
| 2059196 | parked navigate event commits during a javascript: commit | partly undone by f5f116a9a08a, but without security effect: see the weak leads; reproduced |
| 2059404 | layers table with raw BrowserParent pointers, deletion by the child | complete, no variants found; read |
| 2061387 | process not marked untrusted on a cross-process redirect | complete, no variants found; read |
| 2062903 | clipboard get with the system principal | complete, no variants found; read. Weak lead on RecvSetClipboard |
| 2063488 | service worker flags of a BrowsingContext set by the child | complete, no variants found; read |
| 2063780 | history message with nothing to do | complete, no variants found; read |
| 2066321 | nonceable check of link elements | variant: see 4 |
| 2066736 | parallel filter arrays of the file picker | complete, no variants found; read. The GTK error dialog and the colour picker only skimmed |
| 2068322 | BrowserParent, BrowserHost and bridge lifetimes | complete, no variants found; read |
| 2068346 | key path evaluated on an unwrapped object | complete, no variants found; read. The list of other UNWRAP_OBJECT users only skimmed |
| 2068361 | tooltip timer with a raw listener | complete, no variants found; read. The code is now in nsWebBrowser.cpp. Of the other raw-pointer timers I followed those of docshell/base and EventStateManager; layout/xul only skimmed |
| 2068406 | display directory of the file picker | variant: see 3 |
| 2068441 | print clone found by window name | complete, no variants found; read. Name lookups, canvas and print state objects; not every API that reaches a static document |
| 2069258 | nested URL in about:reader | variant: see 2 |
| 2070252 | content policy type of PFetch | complete in the tree; what remains is finding 1 of the earlier network report. PWebTransport only skimmed |
| 2072775 | window.close without the sandbox check | complete, no variants found; read |
| 2073703 | remote frame registration | complete, weak lead on InitWithProcess and CreateBrowser |
| 2073978 | permission entry pointer held over notifications | complete, no variants found; read |
| 2075623 | ID checks of SessionHistoryInfo backed out | complete, except for what 1 leaves open; read |
