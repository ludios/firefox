# platform-os-mobile

## 1. Maintenance service passes the caller's argv[0] to the updater, so both can read different arguments

- Rating: CONFIRMED (each link read in the code; the argv split was reproduced with the real `MakeCommandLine` code and an emulation of the documented CRT rules on Linux; not run on Windows).
- Severity guess: high. Local elevation: an unprivileged local user gets SYSTEM file operations on a directory that the service never validated.
- Original fix: bug 2094455, 0a2300d9ad71 (service and updater must not disagree on what the arguments mean).
- Variant: `toolkit/components/maintenanceservice/workmonitor.cpp`
  - `parseUpdaterArgs`: `updaterBin = Some(WrapNotNull(argv[0])); fullCommandLine = mozilla::MakeCommandLine(argc, argv);`
  - `ExecuteServiceCommand` passes `argv + serviceArgCount`, so argv[0] is the updater path that the client supplied (logged as "(ignored)"). Later only `args.updaterBin = WrapNotNull(secureUpdaterPath)` is replaced.
  - `StartUpdateProcess`: `CreateProcessW(args.updaterBin, args.fullCommandLine.get(), ...)` still uses the command line with the client's argv[0].
- Root cause: `internal::CopyArgImpl_` (toolkit/xre/CmdLineAndEnvUtils.h) escapes `"` as `\"` in every argument, argv[0] too. The CRT parses argv[0] by other rules: no backslash escapes, a quote only toggles quoting, and an unquoted blank ends it. An argv[0] that contains a quote thus ends early in the updater, and what follows becomes its argv[1] and up.
- Path: any member of BUILTIN\Users may start the service with arguments (serviceinstall.cpp grants SERVICE_START) -> `ExecuteServiceCommand` validates install dir, apply-to dir, registry key and certificates using its own argv -> `CreateProcessW` as SYSTEM -> updater `NS_main` reads the shifted arguments. updater.cpp has no Program Files check of its own when `sElevationType == ElevatedByMMS`, so it works as SYSTEM on another install dir: for a staged update `ensure_remove_recursive(gWorkingDirPath)` runs before the MAR is read; `PathContainsInvalidLinks` is only checked at the start.
- Refutation tried: the service DACL; every use of `args.updaterBin` and `args.fullCommandLine` (never rebuilt, never checked for quotes); the updater's own checks (`IsValidFullPath`, patch dir shape for secure output) don't bind the install dir. Limits: the MAR signature is still required for file contents, and the post-update launch still checks the binary's certificate.
- Fix: build the command line after `secureUpdaterPath` is known, with that path as argv[0] and the client's argv[1..]; or reject an argv[0] with a quote in it. Also make `CopyArgImpl_` double trailing backslashes before the closing quote.
- Reproducer: `/tmp/secvar/work/platform-os-mobile/argv/t.cpp`.

## 2. macOS root updater accepts stage and replace requests with any apply-to directory

- Rating: LIKELY (missing link: being first to talk to the helper in the window when it is installed).
- Severity guess: medium. Local elevation, needs a race with a real elevated update or a leftover helper.
- Original fix: bug 2094455, 0a2300d9ad71.
- Variant: `toolkit/mozapps/update/updater/updater.cpp`, `NS_main`: the check that the apply-to dir is the expected direct child of the install dir is under `#if defined(XP_WIN)`.
- Path: the privileged helper takes its arguments over XPC (`ObtainUpdaterArguments`, launchchild_osx.mm) and only authenticates that the peer is the signed updater. A local process can start that signed updater with its own arguments; for a non-writable install dir it calls `ServeElevatedUpdate`, which sends them to the helper. In the root process, wait-pid `-1` leads to `ensure_remove_recursive(gWorkingDirPath)` on any absolute path before the MAR is checked; `N/replace` leads to `ProcessReplaceRequest`, which moves `<applyTo>/Contents` over `<install>/Contents` with no signature check.
- Refutation tried: `IsValidFullPath` on macOS only wants a leading `/` and no `/../`. nsUpdateDriver.cpp never stages when elevation is needed, so no caller needs these modes in the elevated process.
- Fix: in the elevated macOS updater, refuse stage and replace, and require apply-to == install dir.

## 3. Bug 2097985's fix is backed out: an image copied from a private tab isn't marked sensitive (Android)

- Rating: CONFIRMED (landing status and the code at HEAD).
- Severity guess: low, privacy only. The copied image shows in the clipboard preview and can go to a keyboard's or vendor's clipboard history or sync.
- Original fix: bug 2097985, e55fa28a6393, reverted by bd840da4a601 on 2026-12-15 "for causing linting failures". Not relanded by origin/main 878c1c96d855. Its text sibling, bug 2091909 (4717c25508ed), is landed.
- State at HEAD:
  - `mobile/android/android-components/components/support/ktx/src/main/java/mozilla/components/support/ktx/android/content/Context.kt`, `Context.copyImage(filePath, onCopyConfirmation)`: `ClipData.newUri(contentResolver, "Copied media URI", contentUri)` and then `setPrimaryClip(clipData)`, without `EXTRA_IS_SENSITIVE`.
  - `CopyDownloadFeature.kt`, `copy(filePath, onCopyConfirmation)`: doesn't pass on `internetResource.private`.
- Path: long press on an image in a private tab -> "Copy image" -> `CopyDownloadFeature` -> `Context.copyImage`.
- Refutation tried: read every user of `setPrimaryClip` under mobile/android; no later step adds the flag to this clip.
- Fix: reland e55fa28a6393 with the lint problem fixed.

## 4. GTK drag source writes a promised file under a name that isn't sanitized

- Rating: CONFIRMED by reading, not run. Needs a compromised content process and a drag by the user into another application.
- Severity guess: low. The name is limited to one path component in a new 0700 directory, so the effect is a deceptive or launcher-like name (`x.desktop`, a dotfile, control or bidi characters), not a write elsewhere.
- Original fix: bug 2105082, 940c13dc3ca2 (sanitizes the name only for `XdndDirectSave0`).
- Variant: `widget/gtk/nsDragSessionSource.cpp`, `GetDownloadDetails` returns the raw `kFilePromiseDestFilename` string; `CreateTempFile` then does `tmpDir->Append(wideFileName);` (result ignored), writes the file and gives its URL to the drop target.
- Path: `BrowserParent::RecvInvokeDragSession` -> `RemoteDragStartData::AddInitialDnDDataTo` (only `IPCTransferableDataItemHasKnownFlavor`, and the file promise flavors are in `DataTransfer::kKnownFormats`) -> transferable -> `CreateTempFile`.
- Refutation tried: ordinary pages can't reach it (`DataTransfer::PrincipalMaySetData` refuses these flavors, and `DragDataProducer::GetImageData` sanitizes, but in the content process). `nsLocalFile::AppendNative` refuses `/` and `..`. Windows (`nsDataObj`) and macOS (`nsContentAreaDragDropDataProvider`) validate again in the parent; GTK is the one that doesn't.
- Fix: in `GetDownloadDetails`, run the name through the same `ValidateFileNameForSaving(..., VALIDATE_SANITIZE_ONLY)` as the XDS code, and check the result of `Append`.
- Functional bug in the same function: a temporary file is reused when an earlier URL merely ends with the new name, so `c.txt` gets the contents of an earlier `abc.txt`. Compare with the whole leaf name and the source URI.

## Bug 1889169 (sandbox grant for the MediaFoundation CDM store): two places still follow links

- Rating: WEAK (hardening). By part 6's own commit message, Windows lets a sandboxed process point a junction only at a folder that it can already write, so I see no gain today. But the same message says that the change "does not depend on that limit", and these two places do depend on it:
  - `security/sandbox/win/src/sandboxbroker/sandboxBroker.cpp`, `EnsureCapabilityAccessOnDir`: `CreateFileW(aDir.get(), WRITE_DAC | READ_CONTROL, ..., FILE_FLAG_BACKUP_SEMANTICS, nullptr)` has no `FILE_FLAG_OPEN_REPARSE_POINT`. `EnsureMFCDMDir` (`dom/media/gmp/GMPServiceParent.cpp`) accepts an existing directory and calls it on every request, without `IsLink`. If the CDM process had turned its own store into a junction, the parent would put an inheritable read/write/delete grant on the junction's target.
  - `dom/media/gmp/GMPServiceParent.cpp`, `ClearNodeIdAndPlugin(nsIFile*, DirectoryFilter&)`: the record directory is removed with `dirEntry->Remove(true)`, which follows junctions (`nsLocalFile::IsSymlink` on Windows always says false). Records are normally written only by the parent, but the outer loop also visits `mfcdm-throwaway`, where the CDM process can write, so it can put its own `id/<x>/origin` there. `RemoveUnreferencedMFCDMStorage` skips that directory; this loop doesn't.
- Fix: open with `FILE_FLAG_OPEN_REPARSE_POINT` and refuse a reparse point for the CDM grant; use `RemoveWithoutFollowingLinks` for the record too; skip `mfcdm-throwaway` in `ClearNodeIdAndPlugin` and don't accept it as a GMP name in `GetNodeId` (`IsMFCDMGMPName` is only a prefix check).
- Functional: the check for an existing grant ignores `AceFlags`, so an entry that isn't inheritable counts as done.

## Weak leads

- updatehelper.cpp `GetSecureOutputFileName`: a patch dir `X:\updates\0` directly under a drive root makes SYSTEM write `X:\.status` etc. outside UpdateLogs.
- CmdLineAndEnvUtils.h `CopyArgImpl_`: trailing backslashes aren't doubled before the closing quote.
- updater.cpp `DoUpdate` / archivereader.cpp `ExtractFile`: the manifest is written with `creat()` and read back by path, unlike patch files since bug 2086625.
- updater.cpp `backup_create/restore/discard` and `ProcessReplaceRequest`: truncated paths aren't detected.
- archivereader.cpp `ExtractFile`: fclose() failure is ignored; updater.cpp `ensure_copy` restarts from the buffer start after a short write.
- updater.cpp callback path prefix check has no separator (`...\Firefox` matches `...\Firefox2`).
- macOS elevated updater goes on with an empty MAR channel ID.
- memory/build/Chunk.cpp `ChunkCache::Recycle` leaks the range if `pages_commit` fails.
- mozglue/misc/NativeNt.h `GetImportDescriptor`, `EnumImportChunks`, `GetIATThunksForModule`: only the first byte or entry is bounds-checked; strings and arrays are walked to their terminator without a limit (only modules already mapped in our own process).
- widget/gtk/nsDragServiceWayland.cpp `GetURIs`, `GetURIsFromPortal`: a buffer without a terminator is wrapped in `nsDependentCString`; assertion and 1-byte over-read in debug builds only, behind `widget.wayland.native-data-session` (off).
- widget/gtk/nsDragSessionSource.cpp `CanExportAsURLTarget`: the scheme list has no `file`, and the comparison is case-sensitive.
- widget/gtk/nsDragService.cpp `UTF8ToNewString`: casts a uint32 length to int32 (dropped text of 1 GiB or more).
- mobile/android focus-android `BrowserFragment.onUrlLongClicked` and feature/pwa `SiteControlsBuilder`: copy the URL without the sensitive flag.
- ContextMenuCandidate.kt `SessionState.isUrlSchemeAllowed`: no filter for tabs and newlines, unlike `GeckoEngineSession.loadUrl` since bug 2088346 (which still blocks the load).

## Bugs in the group

"Read" means the diff and the surrounding code at HEAD. Nothing was run on Windows, macOS or Android.

| Bug | What it was | Result |
|---|---|---|
| 2029705 | updater manifest path lengths | complete; read; weak leads (backup paths) |
| 2033297 | tests for download display URLs | not security in itself; read the tests and `toDownloadDisplayUrl`; no variants found |
| 2058209 | PE header RVAs and sizes in NativeNt.h | complete; read; weak lead |
| 2068426 | GTK drag source session ends early | complete, no variants found; read |
| 2086244 | Terms of Use date | not security; read only the file list |
| 2086625 | updater file modes | complete for patch files; read; weak lead (manifest) |
| 2087039 | removal of the remote action allowlist | not a fix; read only the diff; no leftover references |
| 2087089 | macOS updater argument copy order | complete; read; see 2 for the same process |
| 2088346 | Android URL validation in loadUrl and reader view | complete; read; weak lead |
| 2088533 | JIT code table read without the lock (not in the group file) | complete, no variants found; read |
| 2088538 | profiler chunk manager lifetime | complete, no variants found; read |
| 2091909 | private flag for text copies (Android) | complete; read; weak lead; image counterpart: see 3 |
| 2094455 | updater and service checks for staged updates | variants: see 1 and 2 |
| 2096473 | SIGTRAP not reissued in Breakpad | complete, no variants found; read |
| 2096537 | chunk guard pages in mozjemalloc | complete, no variants found; read, also against the fork's commits in memory/build |
| 2097985 | private flag for image copies (Android) | backed out: see 3 |
| 2098103 | URL position in OriginView | complete, no variants found; read |
| 2100428 | search partner codes | not security; read only the file list |
| 2102157 | update log copied to uninstall.update | complete, no variants found; read |
| 2103291 | browser-first hosts for non-http(s) URLs | complete, no variants found; read |
| 2105082 | file name in XdndDirectSave0 | complete for XDS; variant: see 4 |
| 2106813 | system cairo off the main thread | complete, no variants found; read |
| 2107002 | chunk bookkeeping in AllocRun's failure path | complete; read; weak lead (`ChunkCache::Recycle`) |
| 1889169 | per-site CDM stores (not in the group file) | hardening: see its section; read parts 1, 2, 6 and 7, only the messages of 3 to 5 |

Fork commits: 677c325cee37, e17e69eee438, c16b67963415, 6f130090a28b and 52e16a6611bb in memory/build don't break what 2096537 and 2107002 restore. 52e16a6611bb lowers protection on purpose (PHC off, poison limited to 256 bytes). 6c48f8239b8a and 1d0c0508c771 touch the profiler, but not the fixed code.
