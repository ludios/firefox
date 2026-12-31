# plat2: Windows modules, D-Bus, profiler, Android, touch

Working copy `~/tmp/ffperf-wk/sec-plat2`, branch `sec`, base 3e6740940888. Hashes are of that copy. All of `findings/platform-os-mobile.md`.

## Commits

1. f140a1f65e76 Don't open the DLL paths that a child process sends to telemetry (1 and 1b, Windows)
2. 711ef84b6b3a MPRIS: Unregister the objects if closed before the name is acquired (2)
3. 17413e34f7a2 GNOME search provider: Unregister the object if shut down early (2)
4. e2cbf8bbd7d1 Profiler: Don't open network paths that a child process names (3)
5. 8520a60eea21 Treat eTouchPointerCancel like eTouchCancel for APZ (5)
6. bcfe2952ca6e Android: Replace all control and format characters in file names (4)
7. 7ca62498aa83 GeckoView: Deliver a push only if its own origin may notify (weak lead)

## Files that the Linux build doesn't compile

- Windows, all compiled on aclank with clang-cl (script `~/tmp/ffperf-wk/sec-plat2.win.sh` there, copy of the Windows objdir `sec-plat2-winobj`, IPDL and WebIDL headers regenerated), but not linked or run:
  - `toolkit/xre/dllservices/UntrustedModulesData.{h,cpp}`, `UntrustedModulesProcessor.{h,cpp}`, `WinDllServices.{h,cpp}`, `tests/gtest/TestUntrustedModules.cpp`
  - `toolkit/components/telemetry/other/UntrustedModules.cpp`
  - the `XP_WIN` parts of `tools/profiler/core/ProfileAdditionalInformation.cpp` and `tools/profiler/tests/gtest/ProfileAdditionalInformationTest.cpp`
- Android: `String.kt` and `StringTest.kt` in support/ktx (only the regular expression was tried, in Java), `mobile/shared/modules/geckoview/GeckoViewPushController.sys.mjs` (one word).
- macOS: none.

To run in the Windows build: gtests `UntrustedModulesFixture.*` (new: `ModulesOfChildProcess`) and `ProfileAdditionalInformation.*` (new: `DropsRemotePathsOfChildProcess`), xpcshell tests in `toolkit/components/telemetry/tests/unit` for the untrusted modules ping, browser tests in `toolkit/components/aboutthirdparty`; look at about:third-party for a DLL that is loaded only in a child.

## 1. DLL paths from a child

- A child gets its module records only from the parent (`GetModulesTrust`), and the parent keeps every record that it ever made in `mGlobalModuleCache`, keyed by NT path. So the parent now swaps the records in a child's message for its own. Honest messages contain only modules that are in this cache, so about:third-party and the ping list the same modules, now with the parent's own name, version, vendor and trust.
- The DOS path isn't in the message any more. `GetInfoFromPath` (`LoadLibraryEx`) still runs, but only for files that the parent resolved itself from a handle.
- 1b: events without a module are dropped before `MergeModules` sees them.
- The requested name from a child isn't lengthened any more, since `GetLongPathName` accesses the file. Visible difference: a requested name with 8.3 short directory names may show as only the file name.
- Looked for more in the same message: stacks, process type and the other strings are only stored and serialized.

## 2. D-Bus

- Both handlers keep a reference to the connection from the registration on. The handlers for "name acquired" and "name lost" had nothing left to do and are gone.
- `MPRISServiceHandler::Close()` also left `mOwnerId` set, so a second `Close()` gave up the same ID again; now cleared.
- `DBusService.cpp`: left. It runs only in the `--dbus-service` process, whose `Run()` doesn't return before the process ends.

## 3. Profiler

- Filter where a child's libraries enter the parent (running children and exit profiles), only on Windows: the path must be on a drive (`X:\` or `\\?\X:\`). A PDB path that isn't on a drive is replaced by the library's path; before, a bare PDB name failed to open anyway.
- Not filtered: the parent's own libraries, objdirs that the user chose. On Linux and macOS a path can't name a server, and `IOUtils` refuses relative ones.
- Limit: if Firefox itself is on a UNC share, libraries that are loaded only in a child (such as the ones for media) have no symbols any more. All others are also in the parent and keep theirs.

## 4. Android

- Same rule as Gecko's `SanitizeFileName`: Cc and Cf become `_`. That includes the zero-width joiner in emoji and in Persian names, as on desktop.

## 5. Touch

- Mapped to a cancel instead of refused in IPC, because `IsValidMessageForIPC` and its test accept the message on purpose.

## Weak leads left

- `LNAPermissionRequest` (site check): the branch runs only without a browsing context, and those requests are cancelled before it outside of automation.
- `WebIdentityParent`, `NavigatorLogin`: FedCM, off by default; the scope of its permissions is upstream's decision.
- `unblockRedirect` in `PopupAndRedirectBlockingParent` (toolkit/, fe3's area) and `GeckoViewPromptParent`: the load has the principal of the document that the parent knows, which is what the checks use; no gain for a child.
- `mar_read.c`: both are real mistakes (`(int64_t)mar_position` should be `*mar_position`), but they only matter for files that already passed the signature check, and with the pointer fixed `numAdditionalBlocks` would be uninitialized in the caller, so it isn't a one-word fix.
- libwebrtc `GetWindowState`: reads 4 bytes of an empty property's allocation, which malloc never makes that small. Vendored code.
- `SurfaceToPackedRGBA`: off by default, and the strides of these surfaces are always width * 4.
- `GetDataSourceSurfaceForAndroidBitmap`: all callers pass equal sizes.
- Images decoded in the parent: pref off, experiment only, or fe3's area (`SearchUtils`).
- `UntrustedModulesProcessor` opens the file again by path: the path is now always one that the parent resolved.
- Crash helper: a hostile crashed process can only cost its own crash report; the endless loop is macOS only.
- `Autofill.java`: giving all frames to the autofill service when nothing has the focus is upstream's choice.
- `ProfileBufferGlobalController`: only decides which chunks are thrown away.

## Tests

All on aclank, on the Linux build of the final tree (`exit 0`). The commits weren't built one by one.

- gtests with the new ones and their neighbours (APZ, touch IPC, profiler): 267 pass (`plat2-gtest`). On a build with the tests but without the fixes (for the profiler only `stable_sort` undone) the four new ones fail (`plat2-gtest-nofix`): `MPRISServiceHandler.CloseBeforeTheNameIsAcquired`, `GNOMEShellSearchProvider.ShutdownBeforeTheNameIsAcquired`, `ProfileAdditionalInformation.PrefersLibrariesOfThisProcess`, `APZEventState.TouchPointerCancelIsTouchCancelForAPZ`.
- MPRIS reproducers: `stopd.py` left the object registered on the build without the fix and doesn't any more; `natural.py` had no hit in 96 tries (not run on the build without the fix here). A normal start and stop still puts up and removes the player.
- A real profile (`plat2mpris/prof.py`): 92 libraries, two of them (libmozavcodec, libmozavutil) only from a child, all with their paths; symbol tables load for libxul, libc, GTK and both of the child's.
- mochitests (`plat2-m1`): dom/media/mediacontrol, tools/profiler browser and chrome, devtools performance-new, APZ pointer events, a pointerrawupdate test. 40 files fail, the same 40 on `sec-fin` (`plat2-m1-fin`): 5 for JS tracing, which these builds lack, and 35 of the 36 of media control, which time out (probably for lack of an audio device). So the mochitests say little about media control. The chrome suite timed out on both builds before it ran a test.
- xpcshell (`plat2-x1`): tools/profiler and browser/components/shell. Two fail on `sec-fin` too: `test_gtkDefaultBrowser_portal.js`, `test_dynamicLauncher.js`.
- No automated test: the push permission. Not run: everything for Windows and Android.
