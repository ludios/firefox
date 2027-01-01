# dom-devices-services (seventh audit)

State: done. 37 bugs examined, no findings. Nothing in any repository was changed.

Method: reading only. For every bug the fix was compared with the frozen tree, then the sibling code was read. No browser, JS shell or test was run, so "complete" means "no hole found by reading", not "tested". In the git log, the last action for every bug in the group is a landing, so none of the fixes is backed out.

## Findings

None.

## Weak leads

None of these is a demonstrated security bug. [CP] = needs a compromised content process.

Security-adjacent:

- [CP] `WebrtcTCPSocket::OpenWithHttpProxy`: `loadInfoArgs` comes from the content process and is only validated as far as its `originAttributes()`. It is converted as if it came from the parent (`RemoteType::NotRemote()`); a comment there says that nothing uses it for security checks. No effect found.
- [CP] `ContentParent::AllocPClipboardWriteRequestParent` and `RecvSetClipboard` accept the WindowContext of any process as the window that writes. In `nsBaseClipboard.cpp` that window only feeds enterprise content analysis (whether a copy is checked, and the same-page exemption), so a compromised process could dodge or misattribute that check for its own copies. The data principal is validated separately. No effect without a content analysis agent.
- [CP, Windows/macOS] The broker re-serializes relayed messages; a message of `kMaximumMessageSize` whose footer changes size might hit the MOZ_CRASH in `NodeChannel::SendMessage`. Not verified; a crash of the parent at most.
- [CP] `GeolocationService::UpdateAccuracy` (toolkit/components/geolocation) dereferences `mProvider` without a null check. Null dereference only.
- [CP] `SharedWorkerManager::LockNotified` and `WebTransportNotified`: the counters can underflow (the check is a debug assertion). Only wrong bfcache state.
- [CP] `CookieStoreSubscriptionService::Observe` returns at the first subscription that fails instead of continuing, so one stored subscription for a scope without a registration stops later subscriptions of the same base domain from being notified. Lost events only.
- [Windows] `WindowsGamepadService::WriteOutputReport` leaves a pending OVERLAPPED on the stack if `CancelIo` fails. No way found to make it fail.

Ordinary bugs:

- [Windows] `WindowsGamepadService` keeps one `mHidHandle` for all gamepads, so a light colour report goes to the last HID device that was opened.
- `LinuxGamepadService::AddDevice` leaks the GIOChannel and its fd on early returns.
- `NodeController::OnAcceptInvite`: an invite whose real name is already a peer is dropped without closing `mToMerge`.
- `ModelContext::GetTools` constructs `mReadOnlyHint` from a `Maybe<bool>`, so a tool that says `false`, which is `Some(false)`, reads as true (pref off).
- `gboolean supported;` in `nsGIOService.cpp` and `index` in `camera_portal.cc` are uninitialised if a D-Bus reply has an unexpected type. The daemons are trusted.

Examined and dropped:

- `ContentParent::RecvGetIconForExtension` (Android): `aIconSize * aIconSize * 4` can wrap, but the allocation and the copy use the same wrapped value, and the copy only happens if the Java array has exactly that length. Already in the first audit.
- `WorkerCSPEventListener::OnCSPViolationEvent` would dispatch an event while it holds its mutex if called on the worker thread, but its only caller, `CSPReportSenderRunnable`, runs on the main thread.
- `nsUDPSocket::TryAttach` continues to `AttachSocket` after it queued a retry. At the socket limit that call fails, and the retry then returns early because `mCondition` is a failure, so the socket isn't attached twice.

## Not examined, or only skimmed

- Hand-written `ParamTraits` were not all read for bug 2025946; the script for the generated ones mostly gave noise from wrong class matches, so it is weak evidence.
- `WindowsGamepad.cpp`: a few KB in the middle; the button maps of `GamepadRemapping.cpp` were skimmed.
- The parent side of `PAPZCTreeManager`; message handlers of `HandlerService`, `RemoteSpellcheckEngine`, `HeapSnapshotTempFileHelper` and `PHal`; `TCPSocket.cpp` (the chrome-only child side).
- Windows, macOS and Android code was read, not built or run.

## Table

| bug | what it was | verdict |
|---|---|---|
| 2017857 | prefs of TCP/UDP sockets only enforced in the child | complete, no variants found (UDPSocketParent, TCPSocketParent, TCPServerSocketParent, NeckoParent, PBackground read) |
| 2022041 | messages to a closed nsUDPSocket | complete, no variants found |
| 2022088 | SharedWorker created with service worker data | complete, no variants found (all PBackground constructors read) |
| 2022162 | HID report length not checked | complete, no variants found (all four platforms read) |
| 2022294 | FetchParent::RecvFetchOp twice | complete, no variants found |
| 2022576 | PRemoteWorkerController creatable by content | complete, no variants found (every PBackground, PContent and PBackgroundStarter constructor listed and read) |
| 2024240 | LinuxGamepadService lifetime while dispatching | complete, no variants found |
| 2024242 | VsyncParent released off main thread | complete, no variants found |
| 2024432 | Geolocation service array while iterating | complete, no variants found |
| 2024439 | InternalResponse read by two threads | complete, no variants found |
| 2024451 | ModelContext non-object inputSchema | complete, no variants found |
| 2024454 | Tensor data/shape checks | complete, no variants found |
| 2024468 | UDPSocket released in CloseWithReason | complete, no variants found (`UDPSocket.cpp` and `UDPSocketChild.cpp` read; chrome-only API behind a pref) |
| 2025183 | principal not checked in FetchParent | complete, no variants found |
| 2025354 | mWindowProxy not updated in incremental GC | complete, no variants found |
| 2025379 | InternalHeaders read by two threads | complete, no variants found |
| 2025399 | GamepadPlatformService without lock | complete, no variants found |
| 2025400 | CocoaGamepad without lock | complete, no variants found |
| 2025405 | GamepadServiceTest freed in JS re-entry | complete, no variants found |
| 2025406 | raw Geolocation pointer | complete, no variants found |
| 2025941 | InferenceSession double release | complete, no variants found |
| 2025946 | PerformanceTimingData field not initialised/sent | complete, no variants found (field lists of `DEFINE_IPC_SERIALIZER_WITH_FIELDS` compared with the classes by a rough script; hand-written `ParamTraits` not all read) |
| 2025948 | TCP socket actor assertion | complete, no variants found |
| 2025950 | ManualDealloc actors of WebRTC | complete, no variants found (`UDPSocketChild` and the IPC part of `nr_socket_prsock.cpp` read too) |
| 2025951 | nsUDPOutputStream copied the PRFileDesc | complete, no variants found (every class with a `PRFileDesc*` member listed; `nsServerSocket` and the `nsUDPSocket` attach/detach path read) |
| 2026279 | portal location, unexpected reply | complete, no variants found |
| 2026280 | mOwner released while it runs | complete, no variants found (`RemoteWorkerManager`, `RemoteWorkerController`, `RemoteWorkerParent`, `SharedWorkerManager` read, with repeated and out-of-order messages in mind) |
| 2027238 | memory report callbacks re-entered | complete, no variants found |
| 2027330 | BrowsingContext pointer in an async lambda | complete, no variants found (all `storePermission` lambdas, `TemporaryAccessGrantObserver`; `RecvTestCookiePermissionDecided` is already in the older reports) |
| 2027694 | DomainMatchingMode cast | complete, no new variants (integer IPDL parameters that stand for enums listed; the `AnimationHelper` ones are already in secaudit3 layout-style.md) |
| 2027812 | CrashGuardType cast | complete, no new variants (same search as 2027694) |
| 2027995 | SendHandleTap released the BrowserParent | complete, no variants found |
| 2028268 | VR process launch re-entrancy | complete, no variants found (VR, GPU, RDD and Utility process hosts read) |
| 2028525 | CookieStoreNotifier freed while dispatching | complete, no variants found (store, notifier, watcher, child, parent and subscription service read together with the fork's changes) |
| 2028527 | PermissionStatusSink worker pointer race | complete, no variants found (`PermissionStatus`, `MidiPermissionStatus`, `PerformanceStorageWorker`, `WorkerCSPEventListener` read) |
| 2028623 | SendHandleTap runs script | complete, no variants found |
| 2030326 | OnAcceptInvite with the broker's name | complete, no variants found |
