# Third audit, group platform-os-mobile

All of this is from reading code in `/home/at/tmp/secvar2-src`. Nothing was built, run or reproduced: most of it needs Windows, macOS or Android. "CONFIRMED (read)" means that every link of the path was read in the code; it doesn't mean that it was seen happening. "CP" = compromised content process.

## Findings

### 1. Android: a web page's process can put any address in the address bar, through reader view's message port

CONFIRMED (read). Severity: moderate; needs a CP. The address bar is the one thing that a CP must not control, and the lock icon stays as it was for the real page.

Original fixes: bug 2058790 (00f9400e9e42, desktop reader mode URL handling, site isolation) and bug 2065646 / 2074406 (unwrapping of about:reader URLs), which only touch desktop. Known item 40 is the desktop counterpart (`AboutReaderParent`).

Variant: `ActiveReaderViewContentMessageHandler.onPortMessage`, mobile/android/android-components/components/feature/readerview/src/main/java/mozilla/components/feature/readerview/ReaderViewFeature.kt:297:

    if (message is JSONObject) {
        val baseUrl = message.getString(BASE_URL_RESPONSE_MESSAGE_KEY)
        store.dispatch(ReaderAction.UpdateReaderBaseUrlAction(sessionId, baseUrl))
        ...
        val activeUrl = message.getString(ACTIVE_URL_RESPONSE_MESSAGE_KEY)
        store.dispatch(ReaderAction.UpdateReaderActiveUrlAction(sessionId, activeUrl))

The handler never asks who sent the message. `port.senderUrl()` is right there, and `FxaWebChannelFeature` and `EnterpriseSsoCallbackFeature` use it.

Path:
1. The content script of `readerview@mozac.org` matches `<all_urls>`, so the process of evil.example legitimately has a context of that extension. The CP opens a native port with the name `mozacReaderviewActive` instead of `mozacReaderview`. `ProxyMessenger.openNative` (toolkit/components/extensions/ExtensionParent.sys.mjs:264) passes any name on; `GeckoViewConnection` accepts content senders because of `nativeMessagingFromContent`; `WebExtensionController.getDelegate` looks up the delegate by that name, and `connectReaderViewContentScript` registered one for every tab.
2. The CP posts `{baseUrl: "https://evil.example/", activeUrl: "https://bank.example/", readerable: true}`.
3. `ReaderViewMiddleware` (same directory): `UpdateReaderActiveUrlAction` passes `isAllowedArticleUrl` (http or https). `postProcess` finds that the tab's URL starts with `readerState.baseUrl`, which the CP just chose, and dispatches `UpdateUrlAction(tab.id, url)`. `preProcess` replaces that by `UpdateUrlAction(sessionId, activeUrl)`; for the nested action `isReaderUrl` is false, so it goes through, and `content.url` becomes `https://bank.example/`.
4. `BrowserToolbarMiddleware.updateCurrentPageOrigin` (Fenix) shows `content.url`. Sharing, copying and bookmarking use it too. `content.securityInfo` isn't touched, so the lock is that of evil.example. It stays until the next navigation.

Refuted: that a parent check stops it. `Hub.recvConduitOpened`/`fillInAddress` fill in the true `url` of the sender (from `documentURI`), but nobody compares it here. A page without a CP can't reach the port.

Upstream: origin/main has the same handler (checked).

Fix: in `ActiveReaderViewContentMessageHandler.onPortMessage`, return unless `port.senderUrl()` starts with the extension's own base URL (`getMetadata().baseUrl`, already kept in `readerBaseUrl`); store that base URL and not the one in the message.

### 2. Windows: a file picker request makes the parent connect to a server named by the content process

CONFIRMED (read). Severity: low to moderate; needs a CP. The parent logs on to `\\host\share` with the user's Windows credentials (NTLM). The group origin-policy-ipc found the same one; it is one bug.

Original fix: bug 2068406 (3d39d95ab1c8), which added the check in the parent.

Variant: `FilePickerParent::RecvOpen`, dom/ipc/FilePickerParent.cpp:304:

    if (!aDisplayDirectory.IsEmpty()) {
      nsCOMPtr<nsIFile> localFile;
      if (NS_SUCCEEDED(NS_NewLocalFile(aDisplayDirectory, getter_AddRefs(localFile))) &&
          localFile && nsBaseFilePicker::IsPotentiallyReadableDirectory(*localFile)) {

Path: `PFilePicker::Open` with `aDisplayDirectory` = `\\host\share` -> `IsDirectory`/`IsReadable` (widget/nsBaseFilePicker.cpp:417) -> `nsLocalFile::ResolveAndStat` -> `GetFileInfo` in the unsandboxed parent, on the main thread, before `Open()` and its `MaybeBlockFilePicker`. No click is needed. `network.file.disable_unc_paths` is false by default. `SetDisplayDirectory` repeats the check.

Upstream: same code.

Fix: refuse UNC and device paths that come from the child, or do the check only after `MaybeBlockFilePicker` has let the picker through (this alone still leaves the connection after a click).

### 3. Windows: the elevated updater creates `EnterprisePolicies.flag` in the user-writable patch directory

CONFIRMED (read); the junction swap was not tried. Severity: low to moderate. An administrator process truncates and then deletes a file which an unprivileged user chose. It matters where the administrator's password is typed at a standard user's desktop; for a split-token administrator, UAC isn't a security boundary.

Original fix: bug 2037979 (ba9ef43e140e, updater invocation scenarios); the design that is broken is that of CVE-2019-17009: elevated invocations write only to the secure directory.

Variant: `NS_main`, toolkit/mozapps/update/updater/updater.cpp:4350 and 4428:

    if (sElevationType != ElevationType::ElevatedByMMS &&
        (argc > kCallbackIndex || sStagedUpdate || sReplaceRequest)) {
      ...
      if (isEnterprise) {
        LOG(("Enterprise policies detected"));
        EnterprisePoliciesFlagFile::Add(gPatchDirPath);

`Add` (common/EnterprisePoliciesFlagFile.cpp:28) is `CreateFileW(<patch dir>\EnterprisePolicies.flag, GENERIC_WRITE, ..., CREATE_ALWAYS, FILE_FLAG_DELETE_ON_CLOSE, ...)`.

Path: the block is meant for the first, unprivileged invocation, but the second one, started with the `runas` verb (`ElevatedWithoutMMS`), enters it too. The user replaces the patch directory by a junction to an object manager directory with a symbolic link named `EnterprisePolicies.flag`. `PathContainsInvalidLinks` (common/updatecommon.cpp:302) accepts any target that starts with `\??\`, so also `\??\GLOBALROOT\...`, and it runs earlier than the write anyway.

Conditions: enterprise policies are present (registry or `distribution/policies.json`), and someone approves the genuine UAC prompt. The first invocation holds the real flag file open, so the directory has to be exchanged and not only the file.

Upstream: same code.

Fix: call `Add` only if `gInvocation == UpdaterInvocation::First`.

### 4. The OHTTP `microsurvey` ping carries an identifier that is also sent with the client ID

CONFIRMED (read). Severity: privacy, low to moderate. Only installations whose attribution data has a `dltoken` (stub installer and attributed builds).

Original fixes: bugs 2073656 (dfcfebc69d9a) and 2074273 (b4c7167b179f, 270f33501017): OHTTP pings without client metadata.

Variant: `AboutWelcomeTelemetry.parseAndSubmitPing`, browser/components/aboutwelcome/modules/AboutWelcomeTelemetry.sys.mjs:148:

    if (ping.write_in_microsurvey) {
      ping.impression_id = lazy.impressionId;
      // Remove potentially identifying information
      delete ping.client_id;
      delete ping.browser_session_id;

`ping.attribution` stays, and `submitGleanPingForPing` sets each of its keys in `Glean.microsurveyAttribution`, including `dltoken` (browser/components/asrouter/metrics.yaml:1339: "identifying the particular installer used to install this Firefox") and `msclkid`. The same `dltoken` is in the main ping (TelemetryEnvironment.sys.mjs:1413), in `glean.attribution.ext` and in the `messaging-system` ping, next to the client ID. pings.yaml promises for `microsurvey`: "OHTTP, and no client_id".

Effect: free-text answers and the Smart Window chat that is sent with feedback (`microsurvey.smart_window.chat`) can be joined to a client. `impression_id` is also a value that persists for the life of the profile, so all answers of one profile can be linked.

Refutation tried: all pings with `ohttp` in every pings.yaml have `include_info_sections: false` and `include_client_id: false`; this is the only one that carries an identifier in its metrics. The metric looks like a deliberate copy of the whole attribution block, so it may have passed data review; the promise in the description is still not kept.

Upstream: same code.

Fix: for write-in pings, delete `ping.attribution` (or at least `dltoken` and `msclkid`) and use a random `impression_id`; remove the two metrics from metrics.yaml.

### 5. One malformed message from any child process ends the crash helper for the session

CONFIRMED (read). Severity: low; needs a CP. Crash reporting is off until restart, for all processes, without a sign of it.

Original fix: bug 2068421 (0c426ca946b2), which made reception on Windows more robust.

Variant: `IPCQueue::wait_for_events`, toolkit/crashreporter/crash_helper_common/src/ipc_queue/windows.rs:200 (`let header = Header::decode(buffer)?;`), also 124 and 216; unix.rs:66 (`let header = connector.recv_header()?;`); mach.rs:96 and 104. An error of one child's connection is returned as an error of the queue; `main_loop` (crash_helper_server/src/lib.rs:186) logs "The crashhelper encountered an error, exiting" and returns. Nobody starts it again.

Also: `header.size` from the child has no limit. It sizes a `Vec` (abort when memory runs out), and in ipc_connector/windows.rs:316 `MAX_HANDLES_PER_MESSAGE * HANDLE_SIZE + expected_size` wraps in a release build, after which `extract_buffer_and_handle` panics on a short buffer.

Upstream: same code.

Fix: treat an error on a child's connector like a disconnection of that connector, and only errors of the queue or the parent's connector as fatal; refuse a `header.size` above a fixed maximum.

### 6. Android: any installed app can put a forged crash into Fenix and Focus

CONFIRMED (read). Severity: low.

Original fix: bug 2053320 (b216958be2dc, b32d33cd05db), extras of the exported activity that change the browser's state.

Variant: Fenix `HomeActivity.handleNewIntent` (HomeActivity.kt:1126) runs `CrashReporterIntentProcessor` on every intent; `Crash.isCrashIntent` (components/lib/crash/.../Crash.kt:428) only looks for the extra `mozilla.components.lib.crash.CRASH`; `Crash.fromIntent` (line 419) takes `minidumpPath` and `extrasPath` from it. Focus does the same in `MainActivity.onNewIntent` (MainActivity.kt:262).

Effects:
- Fenix keeps the crash (`AppAction.AddNonFatalCrash`) and sends it with the next real tab crash that the user reports. `MozillaSocorroService.report` -> `NativeCrashTools.analyzeMinidump` uses both paths without a check, and `minidump-analyzer/src/lib.rs` `analyze()` rewrites the file at `extrasPath` if it is JSON and the minidump can be read: a private JSON file of the app is changed. Upload and deletion are limited to names that look like `<UUID>.dmp`/`.extra`.
- Focus shows its crash page over the current tab.
- `intent.getBundleExtra(INTENT_CRASH)!!`: a string in that extra ends the app with a null pointer exception.
- `UncaughtExceptionCrash.fromBundle` calls `ObjectInputStream.readObject()` on bytes of the sender.

Limits: the sender needs a minidump that Firefox can read, which is hard on Android 11 and later, and the user has to tap.

Upstream: same code in Fenix and Focus.

Fix: don't take crashes from an exported activity (own non-exported entry, or a token that only our `PendingIntent` has); in any case require both paths to be in the app's crash directory, and replace `!!` by a null check.

### 7. Colour picker: the initial colour from the child isn't validated (macOS)

LIKELY. Severity: low; a CP crashes the parent.

Original fix: bug 2049352 (9218e63542cc), same files.

Variant: `nsColorPicker::GetNSColorFromHexString`, widget/cocoa/nsColorPicker.mm:126: `[str substringWithRange:NSMakeRange(1, 2)]` (then 3 and 5) throws `NSRangeException` if the string has fewer than 7 characters. `OpenNative` calls it with `mInitialColor` from `PColorPicker`. GTK uses `HTMLInputElement::ParseSimpleColor`; Windows tolerates anything. In widget/gtk/nsColorPicker.cpp, `OpenNative` also uses `mParentWidget`, which `InitNative` may leave null.

The missing link: what the exception does. There is no `NS_OBJC_BEGIN_TRY` block in `OpenNative`, `nsBaseColorPicker::Open` or `ColorPickerParent::RecvOpen`, so it goes through the C++ frames of the IPC code up to AppKit; a crash is expected, but wasn't seen.

Upstream: same code.

Fix: validate the colour once in the parent (`ColorPickerParent` or `nsBaseColorPicker::Init`); fail if there is no widget.

### 8. Windows: the maintenance service accepts network paths

CONFIRMED (read). Severity: low (hardening). Any interactive user can make the machine account authenticate to a server of his choice.

Variant: `ExecuteServiceCommand`, toolkit/components/maintenanceservice/workmonitor.cpp:770: `IsValidFullPath` allows UNC paths (updatecommon.cpp:579 mentions them), and only the updater binary is checked with `IsLocalFile` (line 466). So `\\host\share\updates\0` is a valid patch directory, and the updater opens `update.status` and `update.mar` there as SYSTEM. `IsProgramFilesPath` calls `GetLongPathNameW` on a network install directory before it is refused.

Upstream: same code.

Fix: require `IsLocalFile` for the patch, install and working directories, before anything touches them.

## Weak leads

Android
- `IconMessageHandler`: a CP names any page URL and icon URL, so the app fetches the icon and caches it as that of another site; `BaseSearchTelemetry` and `IconMessageHandler` throw `IllegalStateException` for a message that isn't an object.
- `CodecProxy.init()` that fails after `setCallbacks` leaves `CallbacksForwarder` active while `RemoteDataDecoder`/`AndroidDataEncoder::ProcessShutdown` dispose the native object: use after free only if the media process dies during `start()`.
- IME binder: a CP can send an invalid `notifyIME` type (exception on the IC thread, app crash), and any `KeyEvent` through `onDefaultKeyEvent` (reaches media keys).
- `WebNotificationIntentProcessor` takes a `WebNotification` parcel from any app and fires `notificationclick` for that origin.
- `ConceptFetchHttpUploader` has no check like desktop's `should_ohttp_upload`, so old pending pings with info sections still go out over OHTTP after the update.
- `AndroidVsync`: lock order between `NotifyVsync` and `~AndroidVsync`, and a snapshot of raw observers (shutdown only).
- Focus: the download snackbar can cut the end of a name.

Windows
- Secure output files of the updater are named only by the directory above `updates\0`: another user with the same directory name overwrites them.
- `EnterprisePoliciesFlagFile::Exists` looks at a path in the patch directory as SYSTEM.
- `CompositorWidgetChild::RecvUpdateCompositorWnd` calls `SetParent` with any window handle from the GPU process; check the owner with `GetWindowThreadProcessId`.
- Remote backbuffer: more than 8 dirty rects from the GPU process hit a release assertion in the parent; `ResetEvent` by the GPU process can make `~Provider` wait forever.
- `nsDataObjCollection::GetText/GetFile/GetFileDescriptors` never check `tymed` or the size of the HGLOBAL.
- `nsDragSession` uses a raw `mDataObject` across COM calls to another process.
- `GetFileDescriptor_IStreamA` can cut the extension of a long name (`strncpy`).
- `GetDataFromDataObject`: the unreachable "manual way" treats raw bytes as `nsIInputStream*`; delete it.
- The media engine CDM utility process still has no clipboard limits in its job object (effect of LPAC not verified).
- VR shared memory and mutex have fixed global names and default access control.

GTK, Wayland, macOS
- Portal file picker: a portal that answers and then fails the method call reaches the error callback with a null `mPortalProxy`; a second dialog opens without a callback.
- `WaylandMonitor::ImageDescriptionReady` overwrites its object if the compositor sends `ready` twice; `RetrievalContextWayland` has no reference to the primary selection device.
- DMABuf descriptors: `MOZ_RELEASE_ASSERT(mBufferPlaneCount <= BUFFER_SURFACE_PLANES)` and `FenceWaitFd` with `LOCAL_EGL_FOREVER` on data from a child (crash or hang of the importer).
- Clipboard on GTK and macOS uses target names from another app's web custom format map without a check like `IsWebCustomFormatSlotName`.
- `-[ChildView draggingSession:endedAtPoint:operation:]` has no death grip, `doDragAction` takes it late; lengths above 2 GB of pasteboard data are converted to int.

Crash reporter, geckodriver
- third_party/rust/process-backend remote backend: `buf[0..bytes.len()]` can panic on a short read; the WER message allocates `exception_records_n` entries unchecked.
- geckodriver: no limit for the unpacked size of a profile zip.

## Bugs of the group

| Bug | What | Result |
| --- | --- | --- |
| 1949431 | Publish Fenix to the Huawei store | not security |
| 2037801 | geckodriver zip extraction | complete, no variants found (weak lead) |
| 2037979 | Updater invocation scenarios | complete; variants: see 3, 8. The fork's 8 commits in these directories: no mistake found |
| 2047339 | Android IME parent | complete, no variants found (weak lead); IProcessManager and ISurfaceAllocator read, ICrashHelper and the IMediaDrmBridge remote side not in detail |
| 2049352 | Picker callbacks cleared first | complete; variant: see 7 |
| 2050542 | Remote backbuffer | complete, no variants found (weak leads) |
| 2053320 | Nimbus tooling in an exported activity | complete; variant: see 6 |
| 2054384 | Long names in download notifications | complete, no variants found (weak lead) |
| 2054645 | DMABuf import only with hardware GL | complete, no variants found (weak lead) |
| 2054710 | Portal file spec length | complete, no variants found |
| 2057112 | Untrusted modules by section handle | complete; open problems are those of the second audit |
| 2057113 | Clipboard re-entrancy on Windows | complete, no variants found |
| 2058017 | UILIMIT_HANDLES backport | complete, no variants found (weak lead) |
| 2058664 | One owner for WaylandMonitor | complete, no variants found (weak leads) |
| 2058785 | GeckoHlsPlayer callbacks | complete, no variants found (weak lead: CodecProxy) |
| 2061235 | STGMEDIUM clean-up | complete, no variants found (weak leads) |
| 2061295 | nsDataObj reference in callbacks | complete, no variants found |
| 2062188 | Taskgraph index template | not security |
| 2066770 | Window name stays UTF-16 | complete, no variants found: name and features are the same string in `OpenInternal`, `WindowExists`, `OpenWindowInternal`, `PerformRetargeting` and over IPC. WebExtension and GeckoView window names not read |
| 2068421 | Crash helper overlapped I/O | complete for memory safety; variant: see 5 |
| 2069399 | GTK print dialog dropdowns | complete, no variants found; Windows print dialog read, macOS only the start |
| 2069626 | Crash reporter WM_DESTROY | complete, no variants found |
| 2072116 | raptor profiling | not security |
| 2072569 | Code coverage task | not security |
| 2073145 | Search config | not security |
| 2073234 | Exception message in crash pings | complete, no variants found |
| 2073656 | OHTTP ping metadata | complete; variant: see 4 |
| 2074262 | raptor network throttling | not security |
| 2074273 | OHTTP ping metadata, lint | complete; variant: see 4 |
| 2074543 | Partner code for a search widget | not security |
| 2074955 | Content Analysis in pickers | complete, no variants found; image flavours aren't analysed by design |

No public bug file existed for 2054645, 2057112, 2073234, 2073656, 2074273 and 2074955; for these only the commits were read.

The reader-mode URL helpers of the task belong to bugs of other groups (2058790, 2065646, 2074406, 2069258). Compared: `ReaderMode.getOriginalUrl`, `GetAboutReaderURL` (C++), `WebsiteFilter.shouldLoad`, `AboutReader`; whatever the C++ side accepts beyond the JS side is refused by `AboutReader` before it loads anything. The Android side gave finding 1.
