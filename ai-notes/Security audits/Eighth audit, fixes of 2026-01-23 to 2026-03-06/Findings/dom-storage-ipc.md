# dom-storage-ipc: findings

Tree: /home/at/tmp/secaudit8-src (3f28fee8843e). "Upstream" is origin/main at 266a68711712 (2027-01-01) in /home/at/code/firefox/firefox, read with `git show`; "official" is the system's Firefox 162.0.2.

Reproducers are in /home/at/tmp/secaudit8/work/dom-storage-ipc/ (port 30880 for pages, 30889 for Marionette). (`drag-leak.py`, for finding 3, has its own ports and an Xvfb.) They don't patch anything: they put marker strings into the honest page and look for them in the memory of the *other* site's content process through /proc/PID/mem. A busy loop in the page only keeps the received message in memory long enough. Each run takes about 25 seconds. `hist-leak-sys.py` is the same as `hist-leak.py` with the official build; the other scripts take `sys` as an argument for that.

## Findings

### 1. Going back to another site's page sends that page's whole history entry to the process of the page that is left [CP]

- **Rating:** CONFIRMED, reproduced with the fork's build and with the official 162.0.2. All platforms.
- **Severity guess:** moderate to high. A compromised process gets what Fission should keep from it, without any user action: for each page that the tab showed before, the URL with its query, `history.state`, the title, `window.name`, what the user typed into the form fields, the `srcdoc` source, referrer, navigation API state and a stream with the POST body. Not passwords in form fields (they aren't saved), but a password in the POST body of a login whose answer is in the history.
- **Original fix:** the kind "data meant for a tab's new page goes to the process of its previous page" (0482b08ea089, 94c9fdb2e243), and for the function bug 2010310 (cb3eea4a9769, `RecvLoadURI`/`RecvInternalLoad`).
- **Variant:** docshell/shistory/nsSHistory.cpp:1676 `nsSHistory::LoadURIOrBFCache`: `bc->LoadURI(loadState, false);`. `BrowsingContext::LoadURI` (docshell/base/BrowsingContext.cpp, near line 2545) then does `(void)cp->SendLoadURI(this, mozilla::WrapNotNull(aLoadState), aSetNavigating);` with `cp = Canonical()->GetContentParent()`, the process of the *current* page. The load state has the target's `LoadingSessionHistoryInfo` (`nsDocShellLoadState::SetSHEntry`, line 991, copies `aSHEntry->Info()`), and `nsDocShellLoadState::Serialize` (line 1714) and `ParamTraits<SessionHistoryInfo>::Write` (SessionHistoryEntry.cpp:1559) write all of it: `mURI`, `mTitle`, `mName`, `postData`, `mStateData`, `mSrcdocData`, `mLayoutHistoryState`, `mNavigationAPIState`.
- **Path:** the user opens bank.test in a tab and then goes to evil.test. evil.test's process sends `HistoryGo(-1)` (`ContentParent::RecvHistoryGo` allows it, as `history.back()` does) -> `nsSHistory::GotoIndex` -> `LoadURIs` -> `LoadURIOrBFCache` -> `SendLoadURI` to evil.test's process. The process only has to read the message. It can then drop the load, and `HistoryGo` again for the next entry. The one thing in the way is the bfcache: if the entry still has its page, `MaybeLoadBFCache` swaps it in and nothing is sent. evil.test gets around that with five `history.pushState()` calls (the bfcache keeps the pages within three steps), with a popup in its group (`Toplevels().Length() == 1` fails), or if the page can't be in the bfcache anyway.
- **Reproducer:** `python3 hist-leak.py back` and `python3 hist-leak.py back nopopup`: `history.state`, URL and title of bank.test are in evil.test's process after `history.go(-6)`, none of them before. `python3 hist-leak2.py 7`: also the text typed into a `<textarea>` (the form page is followed by another page of bank.test). The POST body (`hist-leak2.py 6`) isn't in the message itself: `SerializeIPCStream` with `aAllowLazy` wraps it in a `RemoteLazyInputStream`, which the receiver can read; read, not shown.
- **Second way, without going back:** `ContentParent::RecvNotifyOnHistoryReload` (dom/ipc/ContentParent.cpp:7764) only checks `IsOwnedByProcess(ChildID())` and answers with a load state for `mActiveEntry` (`CanonicalBrowsingContext::NotifyOnHistoryReload`, CanonicalBrowsingContext.cpp:1651). After a process switch that is still the *previous* document's entry until the new process sends `HistoryCommit`. The fork's comment above `GetActiveEntryLoadedBy` (ContentParent.cpp:7834, from 6712a4f37e32) says just that, but this function doesn't use it. So a compromised process that a link from bank.test leads to gets bank.test's entry if it asks before it commits. `python3 reload-leak.py` shows it: a frame script that runs as soon as the new process has the tab calls `docShell.reload()`; the markers are there, and not without that call. `RecvAdoptChildSHEntry` (7960) has the same gap by way of `GetParent()->GetActiveSessionHistoryEntry()` in `GetChildSHEntry`, for the entries of the previous page's frames, if that page itself came from a traversal or reload (read only).
- **Earlier audits:** the fifth's `Findings/dom-core.md` lists these functions, and those of finding 5, as "Checked well enough". That was about the sender, not about who gets the answer.
- **Tried to refute:** looked for a comparison of the entry with the current document between `GotoIndex` and `Serialize`: `MaybeCheckUnloadingIsCanceled` has one, but only for the `navigate` event; `TraversalViewTransitionTarget` and `DocumentLoadListener::MaybeBeginOutboundViewTransition` do check the origin before they send a `SessionHistoryInfo` to the old page, so this is meant to be secret. `CreateValidatedPreviousEntry` exists for the same reason.
- **Upstream:** the same code in `LoadURIOrBFCache`, `RecvNotifyOnHistoryReload` and `RecvAdoptChildSHEntry`.
- **Minimal fix:** (a) in `RecvNotifyOnHistoryReload` use `mActiveEntry` only if `GetActiveEntryLoadedBy(ChildID(), …)` returns it, and in `RecvAdoptChildSHEntry` check the parent's active entry in the same way. (b) For a traversal to an entry of another site than the current document's: send the old process a copy of the load state whose info has no state data, navigation API state, layout state, title, name, srcdoc data and post data. The parent doesn't need them back: `DocumentLoadListener` finds the entry by load ID, and `ContentParent::TakePendingLoadStateForId` keeps the original load state; the post data and the srcdoc data have to be taken from there. The URL stays visible to the old process unless the parent starts the load itself (see 4).

### 2. `postMessage()` with a target origin: only the receiving process checks the origin [CP]

- **Rating:** CONFIRMED, reproduced (delivery to the wrong process); every link read. All platforms.
- **Severity guess:** moderate. The target origin is the web's only protection for such messages. Sites that hand out tokens rely on it: a sign-in page posts an authorization code to `window.opener` or `parent` with the client's origin as the target. A compromised process opens or frames such a page with a client ID of another site and reads the code.
- **Original fix:** same kind as 1.
- **Variant:** dom/ipc/ContentParent.cpp:7652, `ContentParent::RecvWindowPostMessage`: `RefPtr<ContentParent> cp = context->GetContentParent();` … `(void)cp->SendWindowPostMessage(context, aMessage, data);`. The function validates the sender thoroughly, but never looks at `aData.targetOrigin()` / `targetOriginURI()`. The comparison is in the receiver: `ContentChild::RecvWindowPostMessage` -> `GetPrincipalForPostMessage` and `PostMessageEvent::Run`.
- **Path:** page A calls `w.postMessage(secret, "https://partner.test")`, where `w` currently shows a page of a compromised process -> `RecvWindowPostMessage` -> the structured clone data goes to that process.
- **Reproducer:** `python3 send-leak.py message` (fork's build; with `sys` at the end the official 162.0.2, same result): bank.test posts to its evil.test frame with the target `http://partner.test:30880`; the text is in evil.test's process.
- **Tried to refute:** earlier audits list this function as checked; that was about the sender. Nothing between `RecvWindowPostMessage` and the send compares origins.
- **Upstream:** same code.
- **Minimal fix:** before the send, unless the target origin is `*`: build the expected principal as `GetPrincipalForPostMessage` does (caller principal for `/`, otherwise `CreateContentPrincipal(targetOriginURI, subjectPrincipal's origin attributes)`; leave a system subject principal alone), and drop the message if `cp->ValidatePrincipal(expected)` fails, i.e. if the target's process may not have that origin. Comparing with the process instead of with `GetCurrentWindowGlobal()->DocumentPrincipal()` avoids races with a navigation within that process.

### 3. Something that is only dragged across a page goes to the page's process whole, and a dragged folder is opened to that process [CP]

- **Rating:** CONFIRMED, reproduced with a real X11 drag from another program, in the fork's build and in the official 162.0.2; every link read. Linux run; Windows and macOS share the code (Android too, but there the data only comes with the drop).
- **Severity guess:** moderate. It needs a drag by the user, but no drop: a file, folder or text that is dragged from one window to another and crosses a page (or an ad frame of another site in it) on the way. For a folder, the process may read everything below it until it exits.
- **Original fix:** same kind as 1 (data given to the process of a page that it isn't meant for).
- **Variant:** dom/ipc/BrowserParent.cpp:4131, `BrowserParent::MaybeInvokeDragSession`. `EventStateManager` calls it for each drag event that it sends to a remote page, and the first one is a `dragover`:
  - `if (dragService->MaybeAddBrowser(this)) { if (session) { // We need to send transferable data to child process.` … `GetIPCTransferableData(session, ipcTransferables);` … `SendInvokeChildDragSession(...)`; the event's type isn't looked at. `GetIPCTransferableData` does `transfer->FillAllExternalData()` and takes all items.
  - dom/base/nsContentUtils.cpp:10671, `TransferableToIPCTransferableData`: strings are copied; a file becomes an `IPCBlob`, whose stream the process can read; for a folder: `fss->GrantAccessToContentProcess(aParent->ChildID(), path);` (:10798). `FileSystemSecurity::Forget` is only called when the process is gone.
- **Path:** the user drags a folder from the file manager over the window -> `dragover` at the page -> `GrantAccessToContentProcess` -> a compromised process sends `ContentParent::RecvGetFilesRequest` (or a `PFileSystemRequest`) for the path, recursively; `ContentProcessHasAccessTo` says yes; it gets a blob for each file. The path itself is in the message too.
- **Reproducer:** `timeout 100 python3 drag-leak.py ext` (a folder), `ext text` (a text), without `ext` the session for tests that `EventUtils.synthesizeDragOver` uses, with both; add `sys` for the official build. It starts an Xvfb on :83 (GTK has no drag service when headless), uses ports 30881 and 30882, and drags from a small GTK window (`dragsource.py`; paths of PyGObject and GTK in the Nix store are fixed in the script and in `dragsource.typelibs`) across evil.test's page with the button held, then back out. Nothing is dropped. Results:
  - the page itself sees what it should: `dragover`, `getData("text/plain")` is empty, `files.length` is 0, no `drop`;
  - its process has the text (found in its memory after the `dragover`, not before), or for the folder the path as a `file:` URL;
  - `new Directory(path).getFiles(true)` from that process returns `b.txt` in a subfolder with its content while the button is still held. Controls: before any drag, and after a drag of a text only, the same call makes the parent end the process ("This path is not allowed").
- **Tried to refute:** the rules about when a page may see the data are all in the page's process: `DataTransferItem::Data` (dom/events/DataTransferItem.cpp:549; principals, `IsCrossDomainSubFrameDrop`) and `BrowserChild::ConvertToDataTransfer`. In the parent, nothing between the event and the send depends on the message being `eDrop`. `eDragEnter` isn't sent to other processes, `eDragOver` is (`WidgetEvent::CanBeSentToRemoteProcess`).
- **Upstream:** same code at 266a68711712.
- **Minimal fix:** before the drop send only the flavors: `TransferableToIPCTransferableData` already has that form ("Empty element, transfer only the flavor"). Send the data right before `eDrop`, which Android already does: let `nsBaseDragSession::MustUpdateDataTransfer` return `aMessage == eDrop` on all platforms, so that `SendUpdateDragSession` carries it. At the least, move the grant for folders there. Three things to look after: `dataTransfer.items[i].type` of a file must still be right during `dragover` (so the MIME type has to go along without the blob); the process of the page where the drag started has the data anyway; extension pages may read the data early (see the comment in `ConvertToDataTransfer`).

### 4. Loads that somebody else starts are sent to the process of the page that the tab or window shows [CP]

- **Rating:** CONFIRMED, reproduced for a typed address and for a GET form; POST body by reading.
- **Severity guess:** low to moderate. The process of the current page learns where the user goes next from the address bar or a bookmark, with the query. And a page that submits a form into a named window or frame (`target="w"`) gives the whole request, for example the form's fields, to the process of the page that the window shows at the moment, although the request is meant for another site.
- **Original fix:** bug 2010310 (cb3eea4a9769) touched these paths; the comment there says: "FIXME: We should really initiate the load in the parent before bouncing back down to the child."
- **Variant:** docshell/base/BrowsingContext.cpp `BrowsingContext::LoadURI` (`cp->SendLoadURI`) and `InternalLoad` (`cp->SendInternalLoad`), for loads from `CanonicalBrowsingContext::LoadURI`/`FixupAndLoadURIString` and from `WindowGlobalParent::RecvLoadURI`/`RecvInternalLoad`.
- **Reproducer:** `python3 send-leak.py typed`, `python3 send-leak.py form`.
- **Upstream:** same, and evidently known as a design limit. Listed so that it can be put into "Known holes that are left".
- **Fix:** no small one. Since `AttemptSpeculativeLoadInParent` already starts many of these loads in the parent, the message could carry a placeholder URL without query, headers and post data when the load was started there and the target isn't same-origin with the current document.

### 5. A page that was left can still navigate the tab [CP]

- **Rating:** CONFIRMED by reading (needs a patched process).
- **Severity guess:** low: the address bar is right afterwards. But the process can wait for the moment when the user trusts the tab.
- **Original fix:** bug 2010310 (cb3eea4a9769), `CanNavigate` in `RecvLoadURI`/`RecvInternalLoad`.
- **Variant:** dom/ipc/WindowGlobalParent.cpp:425 `RecvLoadURI`, :465 `RecvInternalLoad`. Neither asks whether the sender is still the current window global, and `nsContentUtils::CanNavigate` (dom/base/nsContentUtils.cpp:2756) returns true at once for `if (aTarget == aSource || aTarget == aSource->Top())`.
- **Path:** the tab goes from evil.test to bank.test within one browsing context group. `BrowserParent::Destroy` only sends `Destroy` and waits for the answer; a compromised process doesn't answer. Its `PWindowGlobal` stays, the group is still subscribed (`Unsubscribe` only when the process ends), and `LoadURI(target = the tab)` passes. The process lives as long as it has another tab, or until the kill timer.
- **Upstream:** same.
- **Minimal fix:** `if (!IsCurrentGlobal()) return IPC_OK();` in both, as in `RecvShare` and `RecvReloadWithHttpsOnlyException`. (`IPC_OK`, since an honest message can be on its way while the parent switches.)

## Weak leads

Crash only means that a compromised process can end the browser.

1. [CP] `WindowGlobalParent::RecvLoadURI`/`RecvInternalLoad`: sandbox flags of the sender's document (`allow-top-navigation`) are only looked at as far as `EnsureSourceSandboxAllowsNavigation` goes, and `CanNavigate` always allows the top window.
2. [CP] The tab's icon after a navigation: `LinkHandlerParent` (browser/actors) takes `Link:SetIcon` from the process of the page that was left and doesn't ask whether its window is current. The seventh audit's `Fixes/act.md` left this: only image data or trusted addresses are possible.
3. [CP, one click] `InputPickerParentCommon.showPicker` (toolkit/actors) asks `canOpenModalPicker` but not whether its window is current, so the page that was left can open the eyedropper over the new page.
4. [CP, crash only] `ContentParent::RecvUpdateRemotePrintSettings` (ContentParent.cpp:4240) and `BrowserBridgeParent::RecvUpdateRemotePrintSettings` (BrowserBridgeParent.cpp:209) pass `aPrintData` on with a `remotePrintJob()`, which `RecvCloneDocumentTreeInto` (:4213) refuses; sending it to another process hits the `MOZ_RELEASE_ASSERT` in `ParamTraits<IProtocol*>::Write`.
5. [CP, crash only] `StructuredCloneBlob::Holder::ReadStructuredCloneInternal`: after the fix of 2016358 a bad `blobOffset`/`blobCount` ends the parent in `Span::Subspan`; the check that fails gracefully is only compiled for fuzzing.
6. [CP, crash only] IndexedDB `VersionChangeTransaction::RecvCreateObjectStore`/`RecvCreateIndex` don't check `aMetadata.keyPath()`: type `String` without a string -> `KeyPath::SerializeToString` reads `mStrings[0]`, and the bounds check of the array ends the parent. An array key path with `autoIncrement` is accepted too (`IsAllowedForObjectStore` is only asked in the child); no harm found.
7. [CP, crash only] `WindowGlobalParent::RecvUpdateChannels` (WindowGlobalParent.cpp:905): `MOZ_CRASH_UNSAFE_PRINTF` for a handle that isn't valid.
8. [CP] `ContentParent::RecvReportFrameTimingData` (ContentParent.cpp:4988) passes timing data and load info of the sender's choice to the process of any window.
9. [CP] `WindowGlobalParent::RecvAddCertException` (WindowGlobalParent.cpp:1819) neither checks `IsCurrentGlobal()` nor that the user did anything. It only works for a window with a failed channel; which process can have one is finding 1 of `origin-policy-ipc.md` of the fifth audit.
10. [CP] `BrowserParent::RecvEnableDisableCommands` (BrowserParent.cpp:2619), `ContentParent::RecvRequestGeolocationPermissionFromUser` (:8362): take any browsing context; UI only.
11. [CP] `RecvRecordUserActivationForBTP`, `RecvRecordUserInteractionForPermissions`: any frame can claim a user's action for the top page.

## Ordinary bugs

1. `StructuredCloneBlob` inside another one: the inner holder's `mOriginChildID` isn't set, so a `BrowsingContext` in it can't be read.
2. `FetchInstance::Fetch` (dom/fetch/FetchService.cpp) counts a keepalive request up, but not down again when `FetchDriver::Fetch` fails.
3. `FetchService::GetResponseEndPromiseHolder` only asserts that the entry exists; it doesn't if the response was resolved at once.
4. `ClientHandleParent::FoundSource`: the check of `mSourcePromiseHolder.IsEmpty()` is the wrong way round (not reachable now).
5. `nsWatcherWindowEnumerator::WindowRemoved` starts again with the first window when the last one is removed during an enumeration.
6. `RecvHistoryGo`/`RecvNavigationTraverse` don't call their resolver for a browsing context that is gone.
7. Text typed into a form is lost when the user goes straight from that page to another site and back, if the page isn't in the bfcache (official 162.0.2 too; within one site it's kept). Cause not looked for.

## Bugs of the group

| Bug | What it was | Result |
| --- | --- | --- |
| 2003766 (7b2a8b4bb6f2) | several Content-Type headers, and those of a cached response | complete, no variants found (`nsHttpResponseHead.cpp` read) |
| 2005113 (df2ddc9eaa83) | `FetchBodyBase::mReadableStream` after cloning a body | not examined again: finding 5G3 of the fifth audit, fork commit f69bcc40c686 |
| 2008365 (3b3d89cbc239) | Android: `RecvGetIconForExtension` sent uninitialised heap | complete, no variants found (went through a list of `SetLength`/`AppendElements(n)` calls in the directories with actors; not every one followed) |
| 2008535 (14b47aebc2e2) | `ManagedEndpoint` wasn't checked | complete, no variants found |
| 2010097 (18e4a847d6c9) | child ID of the sender in `StructuredCloneData` | complete; ordinary bug 1 |
| 2010310 (cb3eea4a9769) | `CanNavigate` for `RecvLoadURI`/`RecvInternalLoad` | variant: see 5, and 1 and 4 for the other direction |
| 2012984 (22deadcb9a40) | the child's ClientInfo for the CSP of keepalive fetches | complete, no variants found; ordinary bugs 2 and 3 |
| 2013799 (0ca36c953db3) | null feature in `RecvPURLClassifierLocalByNameConstructor` | complete, no variants found |
| 2014101 (c5dea6eca108) | IndexedDB: offsets of auto-increment keys | complete, no variants found (`Key.cpp`, `VerifyRequestParams`, cursors, `CreateIndexOp`, key paths read); weak lead 6 |
| 2014550 (2f7d1425dbb5) | `FileInfoEntry::mSavepointDelta` | complete, no variants found |
| 2014560 (052b1231ea0a) | weak references in `nsWindowWatcher` | complete, no variants found; ordinary bug 5 |
| 2014595 (fee1a79e0a8d) | metadata of a version change copied at the wrong time | complete, no variants found |
| 2015171 (bd03b18a2f93) | null `WindowGlobalParent` | complete, no variants found |
| 2015197 (7f5b0dd017f3) | about:logo was linkable | complete, no variants found (only `srcdoc` has the flag now, in both redirectors) |
| 2015467 (7d64b59da468) | padding size of opaque cache entries | read only the diff: finding 6M1 of the sixth audit, fork commit 090f534788ce |
| 2016358 (01237783a03f) | `StructuredCloneBlob`: blob offset and count from IPC | complete; weak lead 5. The fork's own structured clone changes (ad3a18de2f83, f4124ef6d06b, eb4243060198, f36b8271d34f) read: no bug found |
| 2017513 (66bf37cfc55a) | raw `PBackgroundParent` | complete, no variants found (raw `mBackgroundParent` of the IndexedDB operations not followed) |
| 2018196 (6e2da3f6fae3) | `RemoteWorkerController` observer cast | complete, no variants found |
| 2018379 (786ed0bb9446, 17b2e8b47ee5) | `ErrorResult` from IPC | complete as far as read |
| 2019112 (4fe219b19630, 3da33505e5fa) | use after free in `ContentPermissionRequestParent` | complete, no variants found |

Findings 1 to 3 come from the kind "data meant for a tab's new page" of "Found while fixing", not from a single bug of the group.

## Not done

- JS actors only searched for the pattern "answers the process of the previous page", and not read by another group or by the seventh audit's fixers (`Fixes/act.md`) either: ContentSearch, ReportBrokenSite, PageExtractor, PdfJs, LinkPreview, aiwindow, Conduits.
- Which fields of `RemoteWorkerData` a child can choose; writing of the origin private file system (only `FileSystemManagerParent.cpp` read, up to `GetFileProperties`); preparing of LocalStorage datastores.
- No runs with the ASan or debug builds: no finding here is about memory.
