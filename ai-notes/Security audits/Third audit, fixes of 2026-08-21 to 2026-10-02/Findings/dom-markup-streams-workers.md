# dom-markup-streams-workers

Paths and lines are for /home/at/tmp/secvar2-src. Scratch files are in /home/at/tmp/secaudit3/work/dom-markup-streams-workers/.

## Premise corrections

- 2068336, second part (4b049ce79f7a "Add Promise::MaybeSafeResolve", backed out by 8dd3c462c8cf): it did reland, under another number: bug 2071285, 9779d0c58876 (2026-09-13). It is in origin/main and in the tree. Every resolution with an object in dom/streams uses `MaybeSafeResolve`.

## 1. OPFS: moving a directory ignores the locks of the sync access handles inside it; quota can be exceeded and exclusive access is lost

- Rating: **CONFIRMED** (reproduced in the test browser, which has the fix of 2058651; www/c/opfs.html and opfs-w.js in the scratch directory).
- Severity guess: low to moderate. Any page can store more than its group limit, and the global counter for temporary storage is lowered by the same amount, so the limit for all sites together doesn't hold either (disk filling). No other origin's data is reached, no memory error.
- Original fix: 2058651 (6514c102f911). It stopped the *temporary* files of writable streams from following a moved directory. The *main* file, which a sync access handle writes to directly, still follows, and its lock doesn't.
- Where: dom/fs/parent/datamodel/FileSystemDatabaseManagerVersion001.cpp, `PrepareMoveEntry` and `PrepareRenameEntry` (used by version 002 too):

        // At this point, entry exists
        if (aIsFile) {
          QM_TRY_UNWRAP(const bool isLocked, aDataManager->IsLocked(entryId));

  For a directory nothing looks at the source. `RehashDirectory` then gives every descendant a new EntryId, but `FileSystemDataManager::mExclusiveLocks` is keyed by the old one.
- Path (worker of any secure page): `a/f`: `h.truncate(40 MB); h.close()` (Usages row = 40 MB) -> open again, `h.truncate(0)` (quota object: usage goes down by 40 MB, the row stays until unlock) -> `a.move('b')` with the handle open -> `b.removeEntry('f')`: `RemoveFile` -> `IsLocked(new id)` is false -> `FindFilesWithoutDeprecatedLocksUnderEntry` reads 40 MB from Usages -> `DecreaseCachedQuotaUsage(40 MB)` -> `OriginInfo::LockedDecreaseUsage` subtracts it a second time from client, origin, group and global usage (all signed, may go negative; only `QM_ASSERT_NOT_NEGATIVE`). Repeat as often as wanted.
- Result with a group limit of 100 MB: a file of 150 MB is refused before; after four rounds it is accepted, and `estimate()` says 30 MB of 100 MB. The same page also got a second `createSyncAccessHandle()` for the file while the first was open.
- Closing the first handle after the move has the same effect without a removal in between: `UnlockExclusive(old id)` -> `GetFileId` fails -> returns before `UpdateUsage`/`EndUsageTracking`, so the stale size stays in Usages and is subtracted at a later removal.
- Refutation tried: `ClearDestinationIfNotLocked` only looks at the destination; `EnsureUsageIsKnown` does nothing while `mFilesOfUnknownUsage` is 0; `LockedUpdateUsages` compares signed values, so a negative usage doesn't make the check fail.
- Upstream: same code in origin/main. known.md 124 is a different bug (second `Close` of a writable).
- Fix: for a directory, refuse with NS_ERROR_DOM_NO_MODIFICATION_ALLOWED_ERR if any descendant is locked exclusively (`IsAnyDescendantLocked` on the source; it also counts shared locks, and moving a directory with open writables is meant to work, so check `mExclusiveLocks` only). Independently, `GetKnownUsage` could be compared with the live quota object before it is subtracted.

## 2. The in-memory script cache doesn't distinguish module types (content process crash)
- Rating: CONFIRMED (reproduced; content process dies with SIGSEGV on a write to address 0, i.e. a release assertion).
- Severity guess: low. Safe, deliberate crash of the tab's own process; any page (or a stray `import(..., {with: {type: "json"}})` of a script URL) triggers it. Upstream enables the cache on Nightly only (`dom.script_loader.experimental.navigation_cache` = `@IS_NIGHTLY_BUILD@`); this fork builds with NIGHTLY_BUILD defined, so it is on.
- Original fix: 2056134 (60fdbe2fa9cf … 5d7fa88ccd6c), which added the encoding that was missing from the key; the module type is another request property that is missing.
- Where: `ScriptHashKey::ScriptHashKey`/`KeyEquals` (dom/script/SharedScriptCache.cpp) have `mKind` (`eModule` for JavaScript, JSON, CSS and text modules alike) but not `ModuleLoadRequest::mModuleType`, though the module map key (`ModuleMapKey`, js/loader/ModuleLoaderBase.h) has both. `ModuleLoader::CreateRequest` calls `ScriptLoader::TryUseCache` for every type; only JavaScript entries are ever inserted (`CalculateCacheFlag`), but the lookup isn't limited in the same way.
- Path: `<script type=module src=a.js>` over https with a cacheable response -> `TryCacheRequest` inserts a stencil (`ConvertToCachedStencil` resets `mScriptData`) -> `import('./a.js', {with: {type: 'json'}})` (or `css`) -> `TryUseCache` finds it -> `StartFetch` -> `OnFetchComplete` -> `CompileFetchedModule` -> `CompileJsonModule` (only `MOZ_ASSERT(IsFetchedAsTextSource())`) -> `LoadedScript::GetScriptSource` -> `ScriptTextLength` -> `mScriptData->is<>()` on `Nothing` -> `MOZ_RELEASE_ASSERT(isSome())`.
- Reproducer: work/dom-markup-streams-workers/www/c/json.html served over https (http isn't cached and gives the expected TypeError for the MIME type). The dirty-entry path (`CacheEntryRevived` in `OnStreamComplete`) has the same gap; a MIME type check comes before use there, except for text modules.
- Refuting: other data types can't reach it with a non-empty `mScriptData`, because `ConvertToCachedStencil` always resets it, so it is never memory corruption.
- Upstream: same key in origin/main.
- Fix: in `ScriptLoader::TryUseCache`, treat a module request whose `mModuleType` isn't `JavaScriptOrWasm` like `!mCache` (nothing of that kind is ever stored). That also avoids evicting the JavaScript entry on an SRI mismatch.

## 3. Navigation API: `then` lookup while the method tracker is half finished (content process crash)

- Rating: **CONFIRMED** (reproduced: www/c/nav.html?finnav, ?finpush and ?cnav; the crash address resolves to `Maybe::operator*` in `Navigation::CleanUp`).
- Severity guess: low. A release assertion in the page's own process; I found no way to get further (below).
- Original fix: 2068336/2071285, which made dom/streams use `MaybeSafeResolve` because `Object.prototype.then` runs script inside `MaybeResolve(object)`. dom/navigation does the same thing with its own state half updated.
- Where: dom/navigation/Navigation.cpp:

        mFinishedPromise->MaybeResolve(mCommittedToEntry);   // ResolveFinishedPromise, step 2
        CleanUp();                                           // step 3
        ...
        Maybe<nsID> key = aNavigationAPIMethodTracker->mKey; // Navigation::CleanUp
        MOZ_DIAGNOSTIC_ASSERT(key);
        navigation->mUpcomingTraverseAPIMethodTrackers.Remove(*key);

  Also `NotifyAboutCommittedToEntry`: `mCommittedPromise->MaybeResolve(aNHE)` in the middle of `UpdateEntriesForSameDocumentNavigation`.
- Path: the page has a `navigate` listener that calls `intercept()`, and a getter for `Object.prototype.then` (or on `NavigationHistoryEntry.prototype`). `navigation.navigate('#a')` -> commit -> success steps -> `ResolveFinishedPromise` -> getter -> `navigation.navigate('#z')` or `history.pushState()` -> `mOngoingAPIMethodTracker` is replaced or cleared -> back in `CleanUp`, the old tracker isn't the ongoing one and has no key (only traversals have one) -> `*key` on Nothing.
- Refuting worse: `NotifyAboutCommittedToEntry` can free its own tracker and promise (`mOngoingAPIMethodTracker` is the only strong reference on some paths), but neither it nor `Promise::MaybeSomething` touches a member after the call; `RejectFinishedPromise` runs no script; the caller of `ResolveFinishedPromise` holds the tracker.
- Upstream: same code in origin/main (there it is a diagnostic assertion on Nightly, the same release assertion elsewhere).
- Fix: in `Navigation::CleanUp`, return if there is no key; or let `ResolveFinishedPromise` clean up first and resolve last.

## 4. nsHtml5TreeOperation::CanInsert lets an element be inserted into itself

**CONFIRMED** (reproduced: content process dies of stack exhaustion; test page www/self.html in the scratch directory). Severity: low, a page can only crash its own process.

- Original fixes: 2058611 / 2063871 / 2062652 / 2068342 (an insertion that would make a cycle is aborted).
- parser/html/nsHtml5TreeOperation.cpp:292, also used by `PrepareForInsertion` in dom/xml/nsXMLContentSink.cpp:885:

        if (!aNode->HasChildren() && !aNode->GetShadowRoot() && !aNode->IsTemplateElement()) {
          return true;
        }

  An element without children can still be the parent itself. `AppendChildrenToNewParent` has a comment that says so and doesn't use CanInsert; the paths for created elements do.
- Path: `<x-foo><x-foo>`; the constructor of the second one returns the element of the first, which its `connectedCallback` has removed. `DoCustomElementCreate` accepts it (no parent, no children, no attributes, same name and document). `PrepareForInsertion(first, first)` -> `CanInsert` true -> `first->AppendChildTo(first)` -> `Element::BindToTree` recurses over its children without end.
- Refuted anything worse: the recursion has no exit before the guard page.
- Upstream: same code.
- Fix: `if (aNode == aParent) { return false; }` first in CanInsert.

## Weak leads

- ReadableByteStreamControllerEnqueue (dom/streams/ReadableByteStreamController.cpp, steps 8.5 to 9.3.2.2): the page's `pull()` runs synchronously inside `ProcessReadRequestsUsingQueue`, between the invalidation of the BYOB request and `ShiftPendingPullInto`. It can release the lock, take a BYOB reader and save a new `controller.byobRequest`; the descriptor is then popped with that request still live. Result: `MOZ_RELEASE_ASSERT(!PendingPullIntos().isEmpty())` in respond(), or MOZ_CRASH/null dereference in `ReadableStreamGetNumReadRequests` when the stream has no default reader any more. Read, not run. Content process crash only; upstream has it too. Fix: recheck `ReadableStreamHasDefaultReader` after step 9.1 and invalidate the request in `ShiftPendingPullInto`.
- ElementInternals::Unlink (dom/html/ElementInternals.cpp:432) runs twice when the cycle collector unlinks the internals before the element (its own unlink, then CustomElementData::Unlink). In between, `nsGenericHTMLFormElement::UnbindFromTree` -> `UpdateFieldSet` can put the element back into its fieldset when an ancestor of the fieldset is unlinked; the second Unlink then calls `mFieldSet->RemoveElement(mTarget)` with a null mTarget: null dereference in the cycle collector (HTMLFieldSetElement::RemoveElement -> FromNode(null)). Same for `ClearForm()`, which does nothing when mTarget is null; there I found no order that leaves the form with a dangling pointer. Read, not run; upstream too. Fix: `SetFieldSet`/`SetForm` ignore a non-null value when mTarget is null, or don't unlink mTarget in ElementInternals before the element.
- ContentList::InvalidateNamedItemsCacheForDeletion (dom/base/ContentList.cpp) still trusts the element's current id/name (the root cause of 2072433); the fix only makes SVG classes conservative. I went through every match function (MatchSelectedOptions, MatchOption, MatchListedElements, MatchLinks, MatchAnchors, IsCell, DocAllResultMatch) and found no other silent change that reaches it. HTMLSelectElement::OnSelectionChanged skips UpdateSelectedOptions while `mDefaultSelectionSet` is false, but every deselection also goes through OnOptionSelected. One line closes the class: always call InvalidateNamedItemsCache() when an element leaves mElements.
- FileSystemDataManager::DeprecateSharedLocks (dom/fs/parent/datamodel/FileSystemDataManager.cpp), called for every FileIds row under the destination of a directory move, also counts the *main* file, which has no shared lock. With one open writable the main file is marked as deprecated and the temporary file isn't: the temporary file is deleted under the open stream, and closing that stream may release a lock that a new writable at the same path took. Own origin only. Fix: skip the main file id. Read, not run.
- SchemaVersion002::ClearInvalidMainFiles (dom/fs/parent/datamodel/SchemaVersion002.cpp) is the one remaining reader of the nullable `MainFiles.fileId`. `ClearInvalidFileIds`, just before it, sets it to NULL (ON DELETE SET NULL). Before 2058651 that produced a garbage name; now `EncodeHash` fails, so the repair fails each time and OPFS stays unusable for that origin. Only profiles damaged by Firefox 116 in 2023 and not opened since. Not security. Fix: `DELETE FROM MainFiles WHERE fileId IS NULL` first.
- PrepareMoveEntry deletes the destination before it checks for a cycle (there is an XXX comment): `a/b.move(root, 'a')` deletes `a` with `b` in it, then fails, and leaves an Entries row without a File, so that no file called `a` can be created there any more. Data loss by an own mistake, not security.
- `ScriptLoader::MaybeCreateSecCheckLoadInfo` calls a static import without an element "not parser-inserted", the network path uses the inherited `ParserMetadata`; with `'strict-dynamic'` a cached static import of a parser-inserted module can pass where the network path would be blocked. Only the module that is already trusted chooses the import. Fix: use `aFetchOptions->mParserMetadata`.
- `HTMLElement::UpdateFormOwner(bool, Element*)` dereferences a null `GetCustomElementData()` if an id observer fires for a form-associated custom element that the cycle collector has already unlinked. Not verified; null dereference.
- TransformStream: `controller->Algorithms()` may be null after `SetAlgorithms(nullptr)` if a `transform()` started earlier is re-entered. Not verified; null dereference.
- `Navigator::OnXRPermissionRequestCancel`/`NotifyVRDisplaysUpdated` iterate over `mVRGetDisplaysPromises` while resolving with an array (`then` lookup); a cleared array gives a bounds check crash. `dom.vr.enabled` is false.
- Simplification: `txMozillaXMLOutput::mNonAddedNode` (dom/xslt/xslt/txMozillaXMLOutput.cpp and .h) is never set, so its handling is dead code.

## Weak leads: client, service worker, remote worker IPC (all need a compromised content process)
- `ServiceWorkerParent::RecvPostMessage(aData, aSource)` (dom/serviceworkers/ServiceWorkerParent.cpp) forwards `PostMessageSource` (a ClientInfoAndState or an IPCServiceWorkerDescriptor) without validating the principal in it, so `event.source`/`event.origin` in the worker can be forged; only workers of an origin that is loaded in that process can be reached, so I found no cross-origin harm.
- `ClientPostMessageArgs.serviceWorker` is validated only against the origins loaded in the process, not against the principal of the handle's client.
- `ClientFocusArgs.callerType` is believed from content (could say `System`); same-origin targets only.
- `SharedWorkerManager::LockNotified`/`WebTransportNotified` (dom/workers/sharedworkers/SharedWorkerManager.cpp): `mLockCount += aCreated ? 1 : -1` underflows on an unmatched `false` (only MOZ_ASSERT); effect limited to bfcache/lock notifications of that shared worker.
- Read completely, no missing check found: ClientManagerService, ClientSource/Handle/HandleOp/Manager/ManagerOp/NavigateOp parents, ClientOpenWindowUtils, ServiceWorkerContainer/Registration/Manager/Worker parents, SharedWorkerParent/Service/Manager (principals validated on the main thread), RemoteWorkerManager/Controller/Parent/ServiceParent/NonLifeCycle, FetchEventOpProxyParent, RemoteWorkerDebuggerManagerParent (already hardened in the tree).

## Notes: worker script loading (2068407, 2067172, 2015213)
- 2068407: read ScriptLoader.cpp (worker), CacheLoadHandler, NetworkLoadHandler, WorkerLoadContext and WorkerModuleLoader in the tree. Every main-thread access to the request is behind `ExecutionScheduled()`; `ScriptExecutorRunnable::mLoadedRequests` is a Span into `ScriptLoaderRunnable::mLoadingRequests`, kept alive only by the `mRunnable` references of the handles not yet released; the last `ReleaseRequest()` frees the array while the loop is in its last iteration and nothing reads it afterwards (safe, but fragile).
- 2067172: every other caller of DispatchEventOnlyToChrome and FireScriptAvailable read; all pass strong references.

## Notes: script cache, other request properties (2056134, 2061795, read in the tree)
- CSP, nonce, Integrity-Policy, mixed content: rechecked on every hit through `MaybeCreateSecCheckLoadInfo` + `CheckContentPolicy`; imports pass an empty nonce, so a nonce-only policy misses the cache and goes to the network (safe side). The LoadInfo says "not parser-inserted" for static imports of a parser-inserted module, unlike `StartLoadInternal` (see weak lead below).
- SRI rechecked; COEP and encoding in the key; CORP rechecked; only https, not redirected; partitioned principal in the key covers origin and partition, so `mutedErrors` in the stencil fits; alternative data in the disk cache is bound to the origin of the producer, so it fits there too.

## Notes: javascript: URLs, origins after redirects, blob sizes
- 2063005: the tree already fails closed for a content subframe without a container policy (`InheritUnknownPolicy`), copies the policy for XSLT results and for about:blank documents; CSP (incl. sandbox), integrity policy, connection allowlist, COEP and address space come with the policy container. Complete.
- 2059205: `EventSourceImpl` copies the origin per message, set in OnStartRequest from the final URI. WebSocket doesn't follow redirects; worker location, module base URL and Response.url use the final URI (read at the places where they are set). Complete.
- 2059211: read FileBlobImpl, BlobImpl::GetSendInfo, FileReader, FileReaderSync, WebSocket, RTCDataChannel, form submission, nsHttpTransaction::Init (tree: Content-Length always written by the transaction, body capped, no body for length 0). `FileReaderSync::ReadAsText` computes `blobSize - sniffBuf.Length()` without a check; it would wrap if a stream gave more than the declared size, which the cap in `FileBlobImpl::CreateInputStream` now prevents (weak: add a check). Complete.

## Notes: OPFS (2058651)

Read: database managers 001 and 002, both schemas, data manager, file manager, hash source, manager, access handle and writable stream parents. Every nullable column: `MainFiles.fileId` (checked in GetFileId002; see the weak lead for the migration), `FileIds.handle` (checked in GetEntryId; the joins drop NULL), `Files.type` (checked), `Entries.parent` (only used in joins), `sum(usage)` over nothing (gives 0). Usages columns are NOT NULL. After a move, a temporary file whose entry came back has `FileIds.handle` NULL while MainFiles points to it: removal then doesn't find it, but `RemoveOrphanedFiles` cleans it up.

## Notes: other promises resolved with an object (2068336)

I listed every `MaybeResolve` with a value in dom/ that is followed by more code (97 places) and read those that touch members afterwards: Navigation (finding 3), Navigator VR, WebTransport cleanup, WebAudioDecodeJob, MIDIPort/MIDIAccess (known: null dereference, previous audit), MediaKeys::OnCDMCreated, FetchChild, WebTaskScheduler, CustomElementRegistry::Define, WebIdentityHandler, the filesystem tasks. Nothing else that goes wrong.

## Notes: constructors that hand out `this` (2074198)

A script listed every constructor in dom/ whose initializers or body pass `this` to something that takes a reference (42 lines). The classes that script can create are cycle-collected, where a count of 0 only queues the object; `GraphRunner`, `MediaPipelineReceiveVideo` and the observers keep the reference that they take. No variant.

## Notes: Sanitizer (2069273, 2054929)

The commits only add use counters and make the global a window; read, no change of behaviour. As a check of the sanitizing parser itself I ran random markup (about 170,000 inputs; table, template, svg, math, select, shadow root attributes; `setHTML` on 16 kinds of context and `Document.parseHTML`, three kinds of configuration) and looked for script, iframe, object, embed, frame, svg use, `on*`, javascript: URLs and animated href in the result, including template contents and shadow roots: none.

## Table

| Bug | What it was | Result |
|---|---|---|
| 2015213 | debug-only assertion about worker principals | not security (read only the diff and the caller) |
| 2054929 | use counters for Sanitizer entry points | not security (read only the diff) |
| 2056134 | script cache key lacked the encoding | variant: see 2 |
| 2058651 | null file id used as OPFS file name; writable followed a moved directory | variant: see 1; weak leads |
| 2059205 | EventSource origin after a redirect | complete, no variants found (read the setters of the other APIs) |
| 2059211 | body longer than the declared size | complete, no variants found (weak: FileReaderSync) |
| 2061777 | parent-only client ops accepted from content | complete, no variants found (all parents read) |
| 2061795 | cached imported modules skipped the CSP | variant: see 2 (key); CSP itself complete |
| 2062740 | clients.openWindow argument checks | complete, no variants found (all parents read) |
| 2063005 | javascript: URL lost the permissions policy | complete, no variants found (read) |
| 2063871 | insertion after script ran in the HTML parser | variant: see 4 |
| 2065919 | pipeTo wrote after shutdown | complete, no variants found (read) |
| 2067172 | raw pointers in chrome-only event dispatch | complete, no variants found (all callers read) |
| 2068240 | image's raw form pointer | complete, no variants found (read) |
| 2068336 | stream state changed by a `then` getter | relanded as 2071285; streams complete except the weak lead about pull(); outside streams: see 3 |
| 2068340 | XML sink didn't say "from parser" | complete, no variants found (read) |
| 2068341 | container timing records outlive the root | not examined beyond the diff and the bug, because the pref is off |
| 2068342 | XML sink inserted after script ran | complete; shares CanInsert, see 4 |
| 2068351 | stale form pointer | complete, no variants found (read) |
| 2068407 | worker script loader race | complete, no variants found (read) |
| 2068433 | view buffer of another compartment | complete, no variants found (dom/streams, fetch readers, RTC frames, WebTransport, encoder streams read) |
| 2068440 | fieldset kept removed controls | complete, no variants found (read) |
| 2069273 | Sanitizer telemetry | not security (read the diff, fuzzed the feature) |
| 2069588 | unwrapped BYOB request | complete, no variants found (as 2068433) |
| 2071064 | form controls kept their form after unlink | complete, no variants found (weak: ElementInternals) |
| 2072432 | XSLT output inserted after script ran | complete, no variants found (read) |
| 2072433 | list cache missed animated SVG classes | complete, no variants found (all match functions read) |
| 2073692 | pretty printer used a freed document | complete, no variants found (read) |
| 2074193 | options collection script blockers | complete, no variants found (selectedcontent only skimmed, pref off) |
| 2074198 | EditContext constructor | complete, no variants found (all constructors in dom/ listed by script) |
| 2075998 | dequeued stream value not rooted | complete, no variants found (read) |

## Not examined

- Container timing and `<selectedcontent>` beyond the diffs (prefs off).
- The weak lead about `pull()` in byte streams wasn't run, only read.
- dom/quota beyond the functions that OPFS calls; sendBeacon and IndexedDB files only through BlobImpl.
