# platform-os-mobile

39 commits, 29 bugs. Everything below is for `/home/at/tmp/secvar2-src`. Except for finding 2, nothing was run: "code read" means that every link was read in the code. All bugs in the group end with a landing; none is backed out now (2057112 was reverted by a80e787cc241 and relanded in four parts the same day).

## 1. The parent loads and parses a DLL from a path that a child process supplies (Windows)

- **Rating**: CONFIRMED, every link read in the code; not run (Windows only).
- **Severity guess**: moderate to high. It needs a compromised child (content, RDD, utility or GMP), but then an unsandboxed process maps a file of the child's choice with `LoadLibraryExW` and parses its PE headers, debug directory and version resource. A UNC path makes the parent connect to a server with the user's credentials.
- **Original fix**: bug 2057112 (719e3ed6024b, 80b0d6fe5830, 359cec75d456, 34afc58d1565). A child asked the parent about the trust of modules by path. It now sends file handles, and the parent checks each one (disk file, not remote, not below the medium integrity label).
- **Variant**: the other message about the same modules, the reply to `GetUntrustedModulesData()` (PContent, PRDD, PUtilityProcess, PGMP), still carries paths, which nothing checks.
  - `toolkit/xre/dllservices/UntrustedModulesData.h`, `ParamTraits<mozilla::ModuleRecord>::Read` (306-322): `NS_NewLocalFile(resolvedDosName, getter_AddRefs(aResult->mResolvedDosName))`
  - `toolkit/components/telemetry/other/UntrustedModulesDataSerializer.cpp`, `SerializeModule` (171): `SharedLibraryInfo info = SharedLibraryInfo::GetInfoFromPath(path.get());`
  - `mozglue/baseprofiler/core/shared-libraries-win32.cc`, `AddSharedLibraryFromModuleInfo` (114): `::LoadLibraryExW(aModulePath, NULL, LOAD_LIBRARY_AS_IMAGE_RESOURCE)`
- **Path**: the child's reply → `MultiGetUntrustedModulesData::OnCompletion` → `UntrustedModulesBackupService::Backup` → `Serialize` → `UntrustedModulesDataSerializer::Add` → `AddSingleData` → `SerializeModule` → `GetInfoFromPath` → `LoadLibraryExW`, on the parent's main thread. The triggers are the timer `telemetry_untrustedmodules_ping` (24 hours by default; `TelemetryControllerParent` starts it whenever the platform is Windows, whether or not uploading is enabled) and opening about:third-party, which also offers to reveal the child's file.
- **Second instance, already while the message is deserialized**: `ReadEvent` (511) calls `aResult->SanitizeRequestedDllName()` → `WinUtils::PreparePathForTelemetry` → `MakeLongPath` → `GetLongPathNameW(path from the child)`: another access to a path of the child's choice, without waiting for the serializer.
- **Tried to refute**: the only filter is `IsModuleUnsafeToLoad`, by leaf name. `network.file.disable_unc_paths` is false by default (`xpcom/io/FilePreferences.cpp:88`), so `NS_NewLocalFile` accepts `\\host\share\x.dll`. The flag means that no code of the DLL runs; the effects are the file/network access and the parsing. `GetInfoFromPath` has no other caller.
- **Upstream**: has it too (same lines in `origin/main`).
- **Fix**: don't take `mResolvedDosName` from a child. Either look the module up by NT path in the records that the parent made itself when it validated the handles, or compute the debug ID where the parent creates the `ModuleRecord` and send no path at all. Skip the step that lengthens the name for names from children.

### 1b. Null dereference in the parent from the same message (low)

CONFIRMED, code read. `ReadEvent` deliberately allows an event whose module isn't in the map (`mModule` null), but `UntrustedModulesData::MergeModules` (`UntrustedModulesData.cpp:345`) does `mModules.WithEntryHandle(item->mEvent.mModule->mResolvedNtName, …)`. Two replies with the same process type and pid (both supplied by the child) reach it through `UntrustedModulesBackupData::Add` → `Merge`; the first reply stays in the staging area because its serialization fails. Only a crash. Upstream too. Fix: skip events without a module, or fail the deserialization.

## 2. MPRIS and the GNOME search provider: D-Bus objects stay registered with a raw `this` when closed before the name is acquired (Linux)

- **Rating**: CONFIRMED for the stale registration, reproduced for MPRIS from a web page's script. LIKELY for the use after free: the missing link is that a call is dispatched between the destruction of the handler and the exit of the process; not seen in 5 shutdowns of an optimized build with two clients that call all the time.
- **Severity guess**: low to moderate. The consequence is a use after free in the parent, but it needs a lost race during playback, a D-Bus client that calls at shutdown (media applets do), and a short window.
- **Original fix**: bug 2081558, fca9042d3a5c. `nsDBusRemoteServer` unregistered its object through a connection that it only had while it owned the bus name, so the object could stay registered with a dangling pointer. It now keeps the connection until `Shutdown()`.
- **Variant**: `widget/gtk/MPRISServiceHandler.cpp`. `OwnName()` registers both objects at once in `OnBusAcquired`, with `this` as user data, but `mConnection` (a raw `GDBusConnection*`) is only set in `OnNameAcquired`, when the bus daemon has answered. `Close()` calls `OnNameLost(mConnection, GetServiceName())`, which returns at `if (!aConnection) { return; }` without unregistering anything; `g_bus_unown_name` then cancels the pending answer.
- **Path**: controlled media starts (`MediaControlKeyManager::StartMonitoringControlKeys` → `Open`) and stops before the answer arrives (`StopMonitoringControlKeys` → `Close`). The next `Open()` fails with "An object is already exported" and sets `mRootRegistrationId = 0`, so no later `Close()` can unregister the objects either. At xpcom-shutdown `MediaControlKeyManager::Shutdown` drops the only reference. The session bus connection is GLib's shared one and lives on, with `HandleMethodCall` and `HandleGetProperty` still pointing at the freed handler. A `Close()` at shutdown that falls into the window does the same directly.
- **Reproduced**: `/tmp/secvar2/work/platform-os-mobile/mpris/` (`t1.py natural.py`: private dbus-daemon, headless browser). The page starts and stops an element with 0–12 ms in between; after at most 72 tries the object `/org/mpris/MediaPlayer2` still answers although nothing plays and no MPRIS name is owned, and the log shows "Failed at root registration: An object is already exported" from then on. With the daemon paused during one start/stop (`stopd.py`) it happens every time. After a normal stop the objects are gone. (The element is muted and fullscreen only because this machine's test environment has no audio output.)
- **Siblings with the same code**:
  - `browser/components/shell/nsGNOMEShellSearchProvider.cpp`: `Shutdown()` calls `OnNameLost(mConnection)`, and `mConnection` is set only in `OnNameAcquired`. Behind `browser.gnome-search-provider.enabled`, off by default. Code read.
  - `widget/gtk/DBusService.cpp`, `StopFreedesktopListener`: `if (mConnection) { OnNameLost(mConnection); }`. Only in the small `--dbus-service` process, which exits; harmless in practice.
- **Upstream**: has all three.
- **Fix**: as in fca9042d3a5c: keep a `RefPtr<GDBusConnection>` from the moment the objects are registered, and in `Close()` unregister both IDs through it and set both to 0, whatever the state of the name.

## 3. Profiler: the parent's symbolication opens library paths that a child process supplies

- **Rating**: CONFIRMED by reading for "the parent opens the path"; one link is outside of the tree (profiler.firefox.com asks for the symbols of the libraries that the profile's frames use, which is its normal behaviour).
- **Severity guess**: low. It needs a compromised child and a user who records a profile. On Windows a UNC path gives the same connection with the user's credentials as finding 1.
- **Original fix**: this is the pattern of bug 2057112 (a path from a child, used by the parent), in the message that bug 2081249 is about.
- **Variant**: `ProfileGenerationAdditionalInformation::mSharedLibraries`, read in `tools/profiler/core/ProfileAdditionalInformation.cpp` (`ParamTraits<…>::Read`) without a check. The other field of the same struct is already treated as untrusted: a `RetrievableFile` source must pass `IsSourceFileWithinGreDir`.
- **Path**: child's profile → `nsProfiler::GatheredOOPProfile` → `mProfileGenerationAdditionalInformation->Append` → `getProfileDataAsGzippedArrayBuffer` → `additionalInformation.sharedLibraries` → `captureProfile` in `devtools/client/performance-new/shared/background.sys.mjs` → `createLocalSymbolicationService(sharedLibraries, objdirs)` → `symbolication.worker.js`, `getCandidatePathsForDebugFile` (`candidatePaths.push(debugPath)`, `candidatePaths.push(path)`) → `readFile` → `IOUtils.stat(path)` and `IOUtils.openFileForSyncReading(path)`. The comment in `LocalSymbolicationService` says that these paths "come from a trusted source and not from the profiler UI", which doesn't hold for a compromised child.
- **Tried to refute**: `DeduplicateEntries` only compares names and IDs. `IOUtils` has no restriction on paths. The parsing itself is in wasm, so memory safety isn't at stake, and the result goes to the profiler tab, not to the child.
- **Upstream**: has it too.
- **Fix**: in `GatheredOOPProfile` (and where the exit profiles are appended), drop libraries from a child whose path is not an absolute local path; or keep only those that the parent also knows, or that are in the GRE directory or a system directory.

## 4. Android: downloads from the context menu keep bidi control characters in the file name

- **Rating**: CONFIRMED, code read; not run.
- **Severity guess**: low (spoofed file type in the notification and the downloads list; the user has to open the file, and Android still asks before it installs an APK).
- **Original fix**: bug 1822968, 98bdeb951abe. The name of a download now goes through Gecko's `GetValidFileName`, but only in `onExternalResponse`.
- **Variant**: `ContextMenuCandidate.createDownloadLinkCandidate`, `createSaveImageCandidate` and `createSaveVideoAudioCandidate` in `mobile/android/android-components/components/feature/contextmenu/…/ContextMenuCandidate.kt` make a `DownloadState` without `fileName` and with `skipConfirmation = true`.
- **Path**: `AbstractFetchDownloadService.kt:1053` → `DownloadState.withResponse(headers, …)` (`feature/downloads/…/ext/DownloadState.kt`) → `guessFileName(contentDisposition = headers[CONTENT_DISPOSITION], …)` with the raw header, then `newFileName?.decodeIfNeeded()?.sanitizeFileName()`. `sanitizeFileName` (`support/ktx/…/String.kt:286`) replaces only `[\x00-\x13*"?<>:|\\]`, so `file%E2%80%AEfdp.apk` is saved as an .apk and shown as if it ended in "apk.pdf". The confirmation dialog, where the user could look at the name, is skipped. `TemporaryDownloadFeature` (share, copy, open) and `AddonPopupBaseFragment.kt:244` take the same way.
- **Tried to refute**: there is no filter for bidi characters in support/ktx, support/utils, feature/downloads or Fenix's downloads code. For `onExternalResponse` itself the second decoding is harmless, since Gecko replaces `%` by `_`.
- **Upstream**: has it too.
- **Fix**: in `sanitizeFileName`, replace all control and format characters (`[\p{Cc}\p{Cf}]`, which also closes the gap from 0x14 to 0x1F), after the last decoding.

## 5. `eTouchPointerCancel` passes the new IPC check and leaves `MultiTouchInput::mType` uninitialized

- **Rating**: CONFIRMED, code read; not run.
- **Severity guess**: low. It needs a compromised content process and a tab in the responsive design pane (or automation).
- **Original fix**: bug 2011842 (test 10df05cbd9ec). `IsValidMessageForIPC` rejects events whose message doesn't belong to their class.
- **Variant**: `widget/WidgetEventImpl.cpp`, `IsValidMessageForIPC` accepts `eTouchPointerCancel` for `eTouchEventClass`, and the new gtest lists it as valid. But `MultiTouchInput::MultiTouchInput(const WidgetTouchEvent&)` (`widget/InputData.cpp:106`) has cases only for start, move, end and cancel; the default is `MOZ_ASSERT_UNREACHABLE("Did not assign a type to a MultiTouchInput")`, and the member has no initializer (`InputData.h:259`, `MultiTouchType mType;`).
- **Path**: content → `BrowserParent::RecvDispatchTouchEvent` (allowed in automation or when `Top()->GetInRDMPane()`) → `nsIWidget::DispatchInputEvent` → `APZBridge::ReceiveInputEvent(WidgetInputEvent&)` (`gfx/layers/apz/src/APZBridge.cpp`, `MultiTouchInput touchInput(touchEvent);`) → APZ switches on an uninitialized enum. With a GPU process, `EnumSerializer::Write` has a release assertion for legal values, so the parent can crash there.
- **Tried to refute**: `APZBridge` doesn't look at the message before it constructs the input. The RDM flag is set only by the parent, which limits who can reach this.
- **Upstream**: has it too.
- **Fix**: give `mType` an initializer (`MULTITOUCH_CANCEL`) and map `eTouchPointerCancel` to it, or reject `eTouchPointerCancel` in `RecvDispatchTouchEvent`.

## Weak leads

- `netwerk/base/LNAPermissionRequest.cpp`, branch for shared/service workers: `TestPermissionFromPrincipal` (site) where nsHttpChannel uses the exact check (2076948's mistake). Dead code today, since requests without a browsing context are cancelled earlier outside of automation.
- `WebIdentityParent.cpp` (`credential-allow-silent-access^…`) and `NavigatorLogin.cpp`: site instead of origin check; FedCM is off by default. `GeckoViewPushController.sys.mjs` checks `desktop-notification` by site, desktop by exact host.
- `PopupAndRedirectBlockingParent.unblockRedirect` and `GeckoViewPromptParent.unblockRedirect` load a URL chosen by the child without the `triggeringRemoteType` that 2075440 added elsewhere; the principal is still checked.
- `modules/libmar/src/mar_read.c`, `get_open_mar_file_info`: compares the pointer `mar_position` instead of `*mar_position` with `offsetToContent`, which leaves `numAdditionalBlocks` unset; harmless after the signature check. `mar_insert_offset`: `offset + length - 1` can wrap, which only weakens the check for overlaps.
- libwebrtc `WindowCapturerX11::GetWindowProcessID` / `GetWindowState` read the property's data without `size() > 0`.
- `nsGNOMEShellSearchProvider.cpp`, `SurfaceToPackedRGBA`: ignores the stride and null data, and decodes favicons in the parent (off by default).
- `AndroidWidgetUtils::GetDataSourceSurfaceForAndroidBitmap`: the size of `aRect` isn't clamped to the source; all callers pass equal sizes.
- More images from the web decoded in the parent: `WindowsPreviewPerTab.sys.mjs` (pref off), `PermissionUI` `#resolveLogoUrl` (experiment only), `SearchUtils` rescaling of OpenSearch icons.
- `UntrustedModulesProcessor`: after the handle is validated, `ModuleEvaluator` opens the file again by path; no gain known.
- Crash helper: `ProcessReader::copy_null_terminated_string` has no maximum length, and `find_section` in the macOS reader doesn't end for a load command with `cmdsize == 0`; a hostile crashed process can only exhaust or hang the helper.
- GeckoView `Autofill.java`, `fillViewStructure`: with no focused node, all frames are still given to the autofill service.
- `ProfileBufferGlobalController` trusts the byte counts of children; only affects which profile chunks are discarded.

## Every bug

| Bug | What it was | Result |
|---|---|---|
| 2057112 | child gave the parent module paths to evaluate | variant: see 1 (and 3) |
| 2081558 | D-Bus remote object stayed registered after its owner died | complete itself; variant: see 2 |
| 2081249 | empty profile shmem; unbounded wait in CanvasTranslator | complete; other field of the message: see 3 |
| 1822968 | file names of Android downloads weren't validated | variant: see 4 |
| 2011842 | touch event with a message of another class over IPC | variant: see 5 |
| 2085197 | libmar returned an item for a name that isn't in the archive | complete, no variants found (mar_read.c, mar_verify.c, archivereader.cpp read); weak leads |
| 2029706 | format of X11 window properties wasn't checked | complete, no variants found (all XGetWindowProperty / gdk_property_get / selection readers in widget/gtk read); weak lead in libwebrtc |
| 2053597 | size of the drag image or offscreen canvas differed from its snapshot | complete, no variants found (conversions in widget/gtk, cocoa, windows, android read); weak lead |
| 2058648 | emoji picker outlived its window | complete, no variants found |
| 2080109 | print dialog destroyed while `gtk_dialog_run` spins | complete, no variants found: the file picker destroys its chooser before the nested dialog and holds itself; the clipboard and drag loops use only locals and strong references |
| 1821458 | uninitialized members in the macOS RAPL counters | complete, no variants found |
| 2088977 | crash helper: required annotations could be overridden or missing | complete, no variants found (crash_generation.rs, phc.rs and the Linux, Windows and macOS process readers read); weak leads |
| 1753276 | dictionaries were installed without a signature | complete, no variants found (install, staged, distribution, sideload, change of type on update, daily verification read) |
| 1767455 | web-accessible resources as workers | tests only; the fix is bb1bf7421703; complete, no variants found (module, shared and service workers, pushState read) |
| 2076948 | open-protocol-handler permission checked by site | complete; only weak leads |
| 2075440 | PdfEmbedFallback load without the remote type | complete; only weak leads |
| 2077353 | favicon decoded in the parent by the broken site reporter | complete; only weak leads |
| 1847625 | auth prompt over an error page showed the wrong site | complete, no variants found |
| 2074651 | site policies compared URLs that weren't normalized | complete, no variants found |
| 2091711 | host names not normalized in the content classifier | complete, no variants found |
| 1991276 | autofill gave nodes of frames that don't have the focus | complete; weak lead |
| 1726898 | refcount decrement and its acquire for TSan | complete, no variants found (StringBuffer, servo_arc, refptr.rs, nsDynamicAtom, SharedArrayRawBuffer, rule tree, FrameAllocator looked at) |
| 2086630 | OpenH264 symbol archive contained binaries | not security (packaging); read only the diff |
| 2091445 | wrong ICU collation data | regenerated data; the unsafe code that trusts it was looked at in the first audit too; no variants found |
| 2033297 | messages in Fenix's download list | no variants found; read only the diff |
| 2074123 | recording notification was missing for custom tabs | no variants found; read only the diff |
| 2073253, 2081319, 2086244 | search telemetry ping, search tests, date of the terms of use | not security |
