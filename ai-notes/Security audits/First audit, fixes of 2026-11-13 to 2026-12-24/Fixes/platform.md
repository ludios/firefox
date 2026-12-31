# Fixes for platform-os-mobile

Branch `sec` in ~/tmp/ffperf-wk/sec-platform, on top of 8c8fbd5f298c, HEAD 5ed595fc12f8.

## Findings

1. Service passes the client's argv[0]: **fixed**, 8b71a2fc5f33 (argv[0] now comes from the service) and d7f18fd387ec (trailing backslashes). Shown under Wine with Microsoft's C runtime: a quote in argv[0] shifts all arguments; with the service's own path as argv[0] they arrive unchanged. The unchanged updater.exe also removed the apply-to directory of a staging request with no MAR file at all.
2. macOS root updater accepts stage and replace: **fixed**, d1c61d1cb1a5. The finding is wrong in one point: nsUpdateDriver did ask for a replacement with elevation when an update was already staged and the installation isn't writable any more. It asks for the MAR file to be applied now. Not compiled for macOS.
3. Bug 2097985 backed out (Android): **relanded**, 691a105d9dcc (cherry-pick of e55fa28a6393) and c8abcfd8462e (no `@RequiresApi(TIRAMISU)`). That the lint error was NewApi is a guess: the backout only says "linting failures". Not compiled.
4. GTK promised file name: **fixed**, cf3ebbf6731b, with the reuse of a temporary file by the end of its URL.

Bug 1889169, two places that follow links: **fixed**, 75ad9add2498 (clearing) and 5ed595fc12f8 (grant). Hardening; no gain for an attacker known.
- `mfcdm-throwaway` as a GMP name in GetNodeId: **left** to the media agent.
- Existing grant without inheritance flags counts as done: **dropped**. Nothing writes such an entry, and a stricter check could set the grant of the installation directory again at each start.

## Weak leads

- CopyArgImpl_ trailing backslashes: **fixed**, d7f18fd387ec.
- Callback path without a separator: **fixed**, eb0a97175166.
- fclose in ArchiveReader::ExtractFile, ensure_copy after a short write: **fixed**, dc9f48310d67, with the same mistake in PatchFile::ApplyPatchTo (flush ignored).
- GetSecureOutputFileName at a drive root: **fixed**, 4d9b75e3e68d.
- CanExportAsURLTarget: **fixed**, f9a92d04f351 (file: only if the principal of the data may load it; scheme found like the URL parser does).
- Sensitive flag in Focus and the PWA controls: **fixed**, 56df11ee776c.
- ChunkCache::Recycle after a failed commit: **left**. When mmap(MAP_FIXED) fails, older kernels have already unmapped the range, so another thread may own it. Unmapping or recording it again could destroy that mapping; the leak is address space only and the safe result.
- int32 length in UTF8ToNewString: **dropped**. An nsString can't hold that much text anyway, and the result is an empty string.
- Manifest written with creat() and read back by path; truncated backup paths; empty MAR channel ID on macOS (deliberate upstream); walks in NativeNt.h; debug-only over-read in nsDragServiceWayland.cpp; isUrlSchemeAllowed in ContextMenuCandidate.kt: **left**, not in the task's list of leads to fix, and no gain for an attacker known.

NSIS `precomplete` (finding 6 of frontend-extensions.md) belongs to the front-end agent.

## Checks

Build: `rbuild sec-platform ipc` of the final source, "exit 0", no compiler warnings.

gtests on that build, filter `CmdLineAndEnvUtils.*:*CDMStorage*:*GMP*:GtkDragDrop*:Jemalloc.*:AssembleCommandLine*:TestMFCDM*`: 68 tests, 0 failures, with the new CmdLineAndEnvUtils.MakeCommandLine (log on aclank: ~/tmp/ffperf-wk/sec-platform.t2.log). With no failure, there was nothing to compare with the unchanged build.

Files that this build didn't compile, compiled separately with clang-cl for Windows, without errors: updater.cpp, archivereader.cpp, updatehelper.cpp, workmonitor.cpp (updater.exe and maintenanceservice.exe link), sandboxBroker.cpp, GMPServiceParent.cpp with MOZ_WMF_CDM, TestMFCDMStorage.cpp, nsUpdateDriver.cpp, nsAppRunner.cpp, the launcher process. The Linux updater was compiled and linked too, with --enable-updater in an objdir of its own. Never compiled: the code under XP_MACOSX, Kotlin and Java.

Linux updater-xpcshell run by hand, built from the old and the new updater.cpp and archivereader.cpp:
- complete, partial and zucchini MAR of the test suite, applied in place, staged, and staged then replaced: same files from both.
- the same, in place and staged, with 0 to 89 free 4 KiB pages in the file system of the installation. Old: success with truncated or empty files in 15 of 540 runs. New: in none.
- callback in `app2` for the installation directory `app`: old goes on, new fails with 78. Under Wine with updater.exe: the same.

Which of the three changes in dc9f48310d67 repaired which runs wasn't separated. A short write of fwrite that then goes on (the ensure_copy change) can't happen on a disk that stays full, so that part is checked by reading only.

Windows gtests MFCDMStorageTest under Wine, in a private build with stand-ins for the capability SID functions that Wine lacks:
- ClearingASiteKeepsWhatLinksInItsRecordPointTo, ClearingIgnoresRecordsInTheThrowawayStorage: fail with the old GMPServiceParent.cpp, pass with the new one.
- TheTargetOfAStoreThatIsALinkGetsNoGrant: fails if the grant follows links as before, passes with the fix. Under Wine only its check that the request fails means something, because Wine doesn't store the grant.
- 4 of the 29 tests fail with and without the fixes, 3 for that reason and 1 because an AppContainer profile can't be created.

TestXREMakeCommandLineWin.exe under Wine: the old header fails the new checks 29 and 30, the new one passes all 31. GetSecureOutputFileName under Wine: `X:\updates\0` gave `X:\.status`, now it is refused.

Not run: the new xpcshell test invalidArgCallbackFileNextToInstallDirFailure.js (it needs a browser built with --enable-updater), the Kotlin test for the PWA controls, GTK drags (nothing headless reaches them, so no test for cf3ebbf6731b and f9a92d04f351), and anything on real Windows, macOS or Android.

## Doubts

- The elevated macOS updater still takes any installation and patch directory over XPC. By reading only: with a public signed MAR file it would, as root, follow that directory's `precomplete` and remove files, possibly through symlinked directories, change owner and permissions there, and write its log and status in the patch directory.
- sec-media changes GMPServiceParent.cpp too; at 17:20 both merged without a conflict, and no other agent's branch touched the same files.

## Review round

Commits, on branch `rev` in ~/tmp/ffperf-wk/sec-platform, on top of prime at 52d2dca9e088:
- 0e4f1ddd211b GTK drags: `text/x-moz-url-data` is checked like `text/x-moz-url`; every URL format that goes to another program has only the first URL (the one that was checked) and, where the format has one, its title. The inverted check for `_NETSCAPE_URL` went with it. Closes gaps of b3d59c9179e0 and f9a92d04f351.
- bad6f1e7fe14 GMP storage: `ReadSalt` accepts only what `IsValidGMPNodeIdSalt()` accepts, so "." is no longer the whole storage directory; `GetNodeId` replaces any malformed salt, for every plugin; `WriteToFile` truncates.
- 118f5fa079ff GMP storage: the origin files are written before the salt, and again if a record with a salt lost them.
- 06e64b2f97d3 Updater: no second, possibly unrelated errno if the status file can't be closed.
- c7c33c31e452 Updater: `WriteSecureIDFile` checks fclose. Its two callers already handle FALSE.
- 75923a8b917c GTK: `ReleaseTextures` drops the GL context also if there's no texture.

What an honest user could notice: only the first URL of a drag item with several URLs reaches another program (`text/uri-list` was always like that). A site whose salt file is damaged gets a new node ID, so it loses its DRM licenses; before, with a salt that was too long, it had no DRM at all, and with "." it shared the directory of all sites. Since b3d59c9179e0: about:, chrome: and similar links can't be dragged to another Firefox process.

Wayland: true that `IsExternalDrop()` is always true there (GTK 3.24 calls `drag_motion` on the source's context only for drags it doesn't let the compositor manage, and nothing else sets its destination window). No drop into our own windows breaks: they take the data from the drag session and never ask GTK. Tried in sway with the build of prime: a `file:` item of a page dropped on the page, a multi-URL item dropped on the page, a link on the tab bar, the address icon of about:license on the tab bar. All four arrived complete, with no call of `SourceDataGet` in the log. So the code stays.

Real, but left:
- `SetGroupOwnershipAndPermissions` follows a symlink at the bundle's own path, and the elevated macOS updater takes any directory: see Doubts. Needs a design and a Mac.
- `UpdateLog::Finish` doesn't close its temporary file if the log can't be created: the process ends soon after.
- `application/x-moz-custom-clipdata` still has the page's `text/uri-list` unchecked. It's our own container format, and other programs don't take it for a URL. (Not from the reviews, seen in the test.)

Wrong, or not worth a change:
- Unelevated macOS branch after a failed update: it runs with the user's own rights on a bundle that already belongs to the admin group, and only repeats what the elevated update set. Skipping it could leave rolled-back files without group access.
- `IsLink` on Windows returns false if FindFirstFileW fails: needs a folder that can be deleted from but not listed, and failing the other way would keep data that should be cleared.
- Wording of commit messages.

Tests:
- Build of 75923a8b917c: "exit 0", no compiler warnings. The final 75923a8b917c differs from it only in TestCDMStorage.cpp, which `mach build` doesn't compile and the gtests do.
- gtests `*CDMStorage*:*GMP*:GtkDragDrop*:TestMFCDM*:*DMABuf*` on the final source: 48 tests, 0 failures, no "Processing error" (log on aclank: ~/tmp/ffperf-wk/sec-platform.r1.log).
- The same `*CDMStorage*` tests with the GMPServiceParent.cpp of 52d2dca9e088: CDMStorageForgetThisBaseDomain fails, because the salt "." makes forgetting one site remove the storage of all, and CDMStorageGetNodeIdWithCollidingHashes fails for ".", for a salt that is too long and for lost origins (sec-platform.r2.log).
- Drags from a page to another GTK program on X11 (Xvfb, openbox, xdotool), prime and new build. Prime: the other program got `file:///etc/passwd` as `text/x-moz-url-data`, and as a second URL of `text/x-moz-url` and `_NETSCAPE_URL`. New: it gets none of them, and every format of a plain link is the same as before.
- Drags within the browser on Wayland (sway in Xvfb): all four as described above, the same with both builds.
- clang-cl for Windows: GMPServiceParent.cpp and GMPUtils.cpp with MOZ_WMF_CDM compile; updatehelper.cpp passes a syntax check. That of updater.cpp ended with one error, a macro my command line lacks, in a line the commit doesn't touch. That was done before the split into commits, with the same source.
- Not run: the full or failing disk for the two updater commits, a failed texture for 75923a8b917c, anything on real Windows or macOS.
