# dom-core: variants of 18 fixed bugs

All file and line references are for `/home/at/tmp/secaudit4-src` (`prime` 15afc8cb2a25). Everything here comes from reading code: no browser or JS shell test was run, and nothing was run on Windows, macOS or Android. "CONFIRMED" below means "every link read", never "reproduced".

## 1. Windows: the gamepad light request uses the gamepad service from a second thread while the monitor thread fills, edits or deletes it

- **Rating**: CONFIRMED by reading (Windows). The macOS part at the end is LIKELY.
- **Severity guess**: moderate to high (use after free in the parent process, but it is a race). Trigger [CP]; Windows. The page API behind it needs `dom.gamepad.extensions.lightindicator` (default false), but the parent doesn't check that pref, so [WEB] only for users who turned it on.
- **Original fixes**: bug 2048795, 3cca723ad8cf, made the pointer to the `GamepadPlatformService` singleton safe with a StaticMutex. Bug 2025400, b0b8b000bcb7, added `mGamepadsMutex` to `dom/gamepad/cocoa/CocoaGamepad.cpp` for the same light request. Neither touched the Windows service.
- **Variant**: `dom/gamepad/windows/WindowsGamepad.cpp`. `gService` (line 103) is a plain global that is created, used and deleted on the "Gamepad" monitor thread, except here (line 1251), which runs on the PBackground thread:

		void SetGamepadLightIndicatorColor(...) {
		  MOZ_ASSERT(gService);
		  if (!gService) {
		    return;
		  }
		  gService->SetLightIndicatorColor(aGamepadHandle, aLightColorIndex, aRed, aGreen, aBlue);

  `WindowsGamepadService::SetLightIndicatorColor` (line 1020) searches `mGamepads` (nsTArray), takes a pointer to an element, does `RefPtr<GamepadRemapper> remapper = gamepad->remapper` (line 1033) and virtual calls on it, then `WriteOutputReport`, which uses `mHidHandle`. No lock anywhere.
- **What the monitor thread does at the same time**:
	- `StartWindowsGamepadServiceRunnable` (line 1166): `gService = new WindowsGamepadService(); gService->Startup();` publishes the pointer first, and then `ScanForDevices` appends to `mGamepads` (lines 501, 818), which reallocates the buffer.
	- `ScanForDevices` on hotplug: `mGamepads.RemoveElementAt(i)` (line 538).
	- `StopWindowsGamepadServiceRunnable` (line 1209): `gService->Shutdown(); delete gService; gService = nullptr;` clears the array, frees the object and only then clears the pointer.
- **Path without plugging anything**: a child process opens PGamepadEventChannel A on PBackground and later deletes it. `GamepadEventChannelParent::ActorDestroy` -> `GamepadPlatformService::RemoveChannelParent` (no channel left) -> `StopGamepadMonitoring` (line 1238) dispatches the stop runnable and calls `gMonitorThread->Shutdown()`, which spins the event loop of the PBackground thread. In that nested loop PBackground handles the child's next messages: the constructor of channel B (`StartGamepadMonitoring` returns early because `gMonitorThread` is still set) and B's `LightIndicatorColor` messages -> `RecvLightIndicatorColor` (`dom/gamepad/ipc/GamepadEventChannelParent.cpp` line 89) -> `gService->SetLightIndicatorColor`, while the monitor thread is in `Clear()` / `delete gService`. The same race exists at startup (open a channel and send `LightIndicatorColor` right away with a gamepad connected).
- **Refutation tried**: looked for a lock, a pref check in the parent, a dispatch to the monitor thread, and an "is shutting down" check in `RecvLightIndicatorColor` or `AddChannelParent`; there is none. `MOZ_ASSERT(gService)` is debug only. Missing link: how wide the window is in practice (nothing was run on Windows). With no gamepad connected the array is empty and only the short window around `delete gService` is left.
- **Upstream**: origin/main has the same code. The only difference in this file is the fork's idle polling, 5fcb24c05064, which is fine.
- **Fix**: in `SetGamepadLightIndicatorColor` dispatch a runnable to `gMonitorThread` with copies of the arguments, and look at `gService` only there. (A mutex as in 2025400 would also need to cover `gService` itself.)
- **Related functional bug**: a channel that is opened during the nested loop never gets monitoring, because `StartGamepadMonitoring` returned early and nothing calls it again.
- **macOS, LIKELY**: `dom/gamepad/cocoa/CocoaGamepad.cpp`. `DarwinGamepadServiceShutdownRunnable::Run` (line 277) does `IOHIDManagerClose(manager, 0); CFRelease(manager);` and then `gService->mMonitorThread->Shutdown()` (line 289, also a nested event loop on PBackground) before `delete gService`, without emptying `mGamepads`. A `LightIndicatorColor` message in that loop finds the entry and calls `IOHIDDeviceSetReport(device, ...)` (line 670) with a device that the service never retained. The device pointer is also used after `mGamepadsMutex` was dropped (line 666), so unplugging the gamepad at that moment is a second way. Unverified link: whether Apple's framework has freed the IOHIDDevice at that point. Needs a gamepad that has a light (DualShock 4, DualSense). Fix: empty `mGamepads` under the lock before `CFRelease(manager)`, and `CFRetain` the device while holding the lock.

## 2. Web Serial: a port that is granted just before the permission is revoked, or before the page goes away, stays usable

- **Rating**: CONFIRMED by reading.
- **Severity guess**: low (the user did grant the port, but revoking doesn't take effect). [CP] after a user grant; a normal page can also get there, with luck in the timing. All desktop platforms with Web Serial.
- **Original fixes**: neighbours of 2042781 (d2cabb016fad) and 2043241 (a52c881ebb3b), both about work on the serial IO thread that the owner no longer knows about.
- **Variant**: `dom/webserial/SerialManagerParent.cpp`, `SerialManagerParent::CreateAndBindPortActor` (line 274). The main thread dispatches "SerialPortParent::Bind" to the IO thread, and only that runnable registers the actor:

		auto actor = MakeRefPtr<SerialPortParent>(portId, browserId, proxy);
		if (!endpoint.Bind(actor)) { ... }
		proxy->AddPortActor(actor);

  `SerialDeviceChangeProxy::RevokeAllPorts` (line 60) runs on the main thread and takes what is in `mPortActors` at that moment (`actors.SwapElements(mPortActors)`).
- **Path**: chooser accepted -> `CreateAndBindPortActor` dispatches the bind -> before the IO thread gets to it, "serial-permission-revoked" (`Observe`, line 107) or `SerialManagerParent::ActorDestroy` (line 546) calls `RevokeAllPorts`, which doesn't see the new port -> the bind runs and the port works; nothing closes it later. A page that already has another port can keep the IO thread busy, which widens the window: a write can take up to 5 s, and a drain on a port with hardware flow control has no timeout.
- **Refutation tried**: looked for a second check of the permission in `SerialPortParent` (open, write) and for a "revoked" flag in the proxy; there is none. PSerialPort is a top-level protocol with its own endpoint, so it doesn't die with PSerialManager.
- **Upstream**: the same (no difference in this file).
- **Fix**: create the actor and call `AddPortActor` on the main thread before dispatching the bind, so that the later "close" runnable is behind it in the IO queue. `RevokeAllPorts` closes only actors with `CanSend()`, which holds once the bind has run.

## 3. 32-bit builds: accessible ids of a child process are cut to 32 bits, so a child can name the document as its own descendant

- **Rating**: CONFIRMED by reading.
- **Severity guess**: low (crash of the parent process; no use after free found, because RemoteAccessible is refcounted since bug 2056456). [CP]; only 32-bit builds (Android armv7, Windows x86, Linux x86) with accessibility active.
- **Original fixes**: the family of 2045392, 2046416 and 2052562 (tree shape checks in `DocAccessibleParent`).
- **Variant**: `accessible/ipc/DocAccessibleParent.h` line 233, and the same cut in `ProxyEntry::KeyToPointer`/`KeyEquals`/`HashKey` (lines 386 to 392):

		RemoteAccessible* GetAccessible(uintptr_t aID) {
		  if (!aID) return this;

  Ids in the protocol are uint64_t. `DocAccessibleParent::CreateAcc` (`DocAccessibleParent.cpp` line 284) rejects only `aAccData.ID() == 0`.
- **Path**: a split show event for a top-level document that has no children yet.
	1. First chunk: accessible X with `ParentID` 0x200000000. That becomes 0, so the parent is the document. `mPendingShowParent` holds the 64-bit value, so the release assert in `AttachChild` (line 363) that compares it with the child's id doesn't fire.
	2. Next entry: id 0x100000000, parent X. `CreateAcc` passes the zero check, `GetAccessible` returns the document, which counts as a move (no parent, no children), and `AttachChild` makes the document a child of X.
	3. Last chunk: X is attached to the document. The tree is now document -> X -> document.
	4. Walking up or down doesn't end, or a hide of X runs `RemoteAccessible::Shutdown` on the document (its `MOZ_DIAGNOSTIC_ASSERT(!IsDoc())`, line 96, is off in this fork) and later uses of the document hit null pointers.
- **Refutation tried**: a non-top-level document has a parent and is refused; a document with children hits the release assert in `CreateAcc`; 64-bit builds aren't affected.
- **Upstream**: the same (no difference in this file).
- **Fix**: make the parameter of `GetAccessible` and the keys of `ProxyEntry` uint64_t (for example nsUint64HashKey semantics).

## Weak leads

Accessibility, all [CP], all at most a crash of the parent process:

- Windows: an event for an accessible that is still pending in a split show (it has no wrapper yet) -> `MsaaAccessible::GetChildIDFor` (`accessible/windows/msaa/MsaaAccessible.cpp` line 137) `&MsaaAccessible::GetFrom(aAccessible)->mID` with a null wrapper.
- Android: `SessionAccessibility::SendTextSelectionChangedEvent` (line 774) uses `AsHyperTextBase()` without a null check; consequence of the known caret event for an accessible that isn't a HyperText (H2).
- `RemoteAccessible::ApplyMatrix` with a null `UniquePtr<Matrix4x4>`; same as the known null `nsRect`.
- macOS: a child gives the role TABLE to an accessible without the generic type eTable -> `AsTable()` is null in the table wrapper.
- Android: `sCachedTables` and the statics of nsTextEquivUtils are used by the UI thread under the monitor and by the main thread for local accessibles; whether the main thread always holds the monitor was not verified.

Devices:

- `Serial::ForgetPort` (`dom/webserial/Serial.cpp` line 762) iterates over `mPorts` while `MarkForgotten` can run script (a `then` getter on Object.prototype) that forgets another port -> bounds check crash in the content process only.
- `SerialPlatformService::GetInstance` reads the holder's pointer on the IO thread while the main thread clears it at shutdown (narrow).
- `PosixSerialPlatformService::Shutdown` waits for the IO thread, where a drain can block without end -> hang at shutdown; came with the fix of 2042781.
- `PosixSerialPlatformService::InitializeMacOS`: error paths leave the IOKit notification port with a `this` that may go away.
- MIDI, [CP]: two `Close` or two `Open` messages in a row change `open_count` of a port that is shared with other processes (`dom/midi/midir_impl/src/lib.rs` line 199), and `Send` on an input port reaches `panic!("Sending on an input port!")` -> parent crash.
- `MIDIPlatformService::OwnerThread()` is null after ClearOnShutdown -> null dereference on PBackground late in shutdown.

Focus and context messages:

- `IMEStateManager::OnFocusMovedBetweenBrowsers` (`dom/events/IMEStateManager.cpp` line 144): the fix of 2045732 holds only `blur`; `aFocus` is a raw pointer that is used (`aFocus->Manager()`, line 212) after `NotifyIME(REQUEST_TO_COMMIT_COMPOSITION)` (line 204), and the callers in BrowserParent pass raw pointers. Needs the actor to be destroyed inside the native IME call, which I could not show.
- `ContentParent::RecvTestCookiePermissionDecided` (`dom/ipc/ContentParent.cpp` line 6879), [CP]: neither the context nor the principal is checked against the sender, so a child can ask for the cookie permission of any site.
- `BrowserParent::RecvEnableDisableCommands` (`dom/ipc/BrowserParent.cpp` line 2619), [CP]: takes any context, so a child can set which edit commands the browser UI enables for another process's window.

## Messages that act on a BrowsingContext (asked for with 2048699)

Checked well enough in this tree: HistoryGo, NavigationTraverse, HistoryReload, HistoryCommit, NotifyOnHistoryReload, AdoptChildSHEntry, SessionHistoryEntryStoreWindowNameInContiguousEntries, SynchronizeLayoutHistoryState, SessionHistoryEntryTitle / ScrollRestoration / ScrollPosition / CacheKey / Wireframe, SynchronizeNavigationAPIState, RemoveFromBFCache, ConsumeHistoryActivation, SetActiveSessionHistoryEntry, ReplaceActiveSessionHistoryEntry, RemoveDynEntriesFromActiveSessionHistoryEntry, RemoveFromSessionHistory, DiscardBrowsingContext, SetContainerPermissionsPolicy, SetReferrerPolicyForEmbedderFrame, CreateBrowsingContext, AllowAccessForOpener, WindowPostMessage, CloneDocumentTreeInto, InsertNewFocusActionId, PDocumentChannel, PFilePicker, PColorPicker, web progress, PSessionStore, WindowGlobalParent LoadURI / InternalLoad, PWebSocketEventListener, HWInferenceParent::RecvInstallModel, RemoteWorkerDebuggerManagerParent.

No ownership check, judged harmless or low:

- Focus: WindowFocus, WindowBlur, RaiseWindow, AdjustWindowFocus, ClearFocus, SetFocusedElement, FinalizeFocusOuter, BlurToParent, MaybeExitFullscreen, WindowClose, SetFocusedBrowsingContext, SetActiveBrowsingContext, UnsetActiveBrowsingContext. A child can disturb focus, but can't move keyboard input to another tab: `BrowserParent::UpdateFocus` requires the focused context to be inside the tab that has the top-level focus. Partly reported by earlier audits.
- Media: NotifyMedia*, picture-in-picture, position state, media session, AddOrRemovePageAwakeRequest, UpdateRemotePrintSettings. Reported earlier.
- AbortOtherOrientationPendingPromises, UpdateAncestorOriginsList (recomputed from the parent's data), RecordPageLoadEvent and ExpectPageUseCounters (telemetry), RequestGeolocationPermissionFromUser (can show the system prompt for another context).
- TestCookiePermissionDecided and EnableDisableCommands: see the weak leads.

Not judged: the requesting window of the clipboard messages and the parent of CreateWindow (earlier audits covered them); the context id of CreateWebTransportParent is not checked against the sender; `WebTransportSessionProxy.cpp` line 290 stores it in the load info of the connection, and I didn't follow who reads it there (devtools, extensions, prompts).

## All bugs of the group

| Bug | Phrase | Result |
|---|---|---|
| 2042781 | PosixSerialPlatformService race and use after free | complete; neighbour: see 2 |
| 2043139 | WebIDL getters optimized too much | complete, no variants found (590 members listed by script, the C++ of all that aren't trivial read) |
| 2043241 | SerialPort closing streams, forced or graceful | complete; neighbour: see 2 |
| 2045392 | attaching children to an OuterDoc | complete; related: see 3 |
| 2045398 | namespace of the id attribute | complete, no variants found |
| 2045402 | CrossShadowBoundaryRange | complete, no variants found |
| 2045616 | CharacterDataBuffer after OOM | complete, no variants found |
| 2045618 | ids of idle timeouts | complete, no variants found (timeouts, idle callbacks, rAF, video frame callbacks, workers, postTask) |
| 2045732 | IMEStateManager's pending browser switch | complete; weak lead about `aFocus` |
| 2046416 | hide during a split show | complete; related: see 3 |
| 2047716 | validity of cached values | complete, no variants found |
| 2047957 | cached line start offsets | complete, no variants found |
| 2048699 | history traversal over IPC | complete (landed and backed out twice; the final landing is cd138927aae9 and is in the tree); no variant above a weak lead |
| 2048795 | GamepadPlatformService singleton | the singleton is fixed; variant: see 1 |
| 2049404 | nsINode caches and main thread checks | complete, no variants found (all Gecko_* functions that Stylo calls read) |
| 2050572 | IMEContentObserver and design mode | complete, no variants found |
| 2050627 | accessible type of a RemoteAccessible (UIA) | complete, no variants found; related weak lead for macOS tables |
| 2052562 | moves into a detached subtree | complete; related: see 3 |

Not examined closely: `dom/events/TextComposition.cpp` and `dom/events/ContentEventHandler.cpp` (only the parts reached from the IME code), and the fork commit 2539491ff294 (WebIDL Codegen).

Scratch: `/home/at/tmp/secaudit5/work/dom-core/listpure.py` lists the WebIDL members whose JIT info is weaker than "alias everything" (its output is `pure.tsv`). There are no reproducers.
