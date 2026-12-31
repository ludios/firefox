# misc3: accessibility, OPFS, drag data, Android, Windows updater

Working copy `~/tmp/ffperf-wk/sec-misc3` (branch `sec`), base 3e6740940888. For the comparisons I built a copy with the tests but without the C++ fixes ("old" below), deleted since. The reproducers with my changes are in `~/tmp/secvar2-2026-12-26/misc3-repro`. None of my messages names one of the 211 pending commits.

## Fixed, in the order of the commits

1. 55be7df03bad **Image map with `aria-owns`** (dom-core 1). `UpdateChildAreas` skips relocated children; `UnbindFromDocument` drops the `mARIAOwnsHash` entry instead of only asserting. Owned children always stay behind the areas (insert index = ChildCount - owned + idx), so the insert loop's indexes remain right. Test in `e10s/browser_treeupdate_imagemap.js` (`tree/browser_aria_owns.js` would fit better, but upstream has it disabled, bug 1445513).
2. 24b0ea6431c2 **`LockAfterUncleanCloseShouldRecoverUsage`**: not the quota bookkeeping. The test came from upstream (c1d2fdc9dd8d) after the fork's WAL commit 539fac8d35f3; closing the connection checkpoints the WAL into the database (32768 -> 557056 bytes). The test measures its baseline later now.
3. 48e1804c7562 **OPFS directory move** (dom-markup-streams-workers 1). Schema 002 derives entry IDs from the path, and exclusive locks are keyed by them. Moving or renaming a directory is refused if a file below it has an exclusive lock. Only in version 002, because 001 keeps the IDs. The check comes before `DeprecateSharedLocksForDirectory`, so a refused move changes nothing.
4. a5b6c97a3d52 **OPFS copy over the quota** (new; upstream has it since 183a96075cb6, bug 1874334). `createWritable({keepExistingData: true})` ignored that the copy didn't fit; it wasn't counted, but its size was subtracted on closing.
5. 59f9484ccd53 **Internal types in the container of custom drag types** (dom-core 2 = frontend-extensions-devtools 3). `PrincipalMaySetData` for each type, in the parent only, after normalizing the name. Known flavors outside the container were already filtered by `IPCTransferableDataItemHasKnownFlavor`, and `RecvInvokeDragSession` validates the principal.
6. 6ceeb055f2e4 **Android reader view** (platform-os-mobile 1). Messages on `mozacReaderviewActive` count only if `port.senderUrl()` (the parent takes it from `documentURI`) is a page of the extension; the base URL comes from its metadata. Previously, a message without the expected keys would also have thrown in the app (`getString`).
7. 3c04d123414a **Android camera without a prompt** (frontend-extensions-devtools, "already in your notes"). The parent adds `MediaManagerVideo` itself after the app allowed a source whose `mediaSource` is `camera`; `GeckoView:AddCameraPermission` is gone. My first version compared `source.id === response?.video`, which is true for a source without an id if the user refuses; the final one requires an id.
8. 829726581986 **Windows updater flag file** (platform-os-mobile 3). `EnterprisePoliciesFlagFile::Add` only in the first invocation. That one waits for the second and holds the file open without sharing it for writing, so the second one's attempt failed in honest runs anyway.

## Dropped

- **`microsurvey` ping** (platform-os-mobile 4): true for upstream's official builds, but this fork's builds don't send it. Every mozconfig on aclank, Linux and Windows, has `MOZ_TELEMETRY_REPORTING=`, and since b0c0e5e03645 Glean fakes all uploads unless both `MOZILLA_OFFICIAL` and `MOZ_TELEMETRY_REPORTING` are set. I can't see the config of a build that is made elsewhere; `MOZILLA_OFFICIAL` alone turns `MOZ_TELEMETRY_REPORTING` on by default. If a build ever has both, delete `ping.attribution` and use a random `impression_id` for write-in pings in `AboutWelcomeTelemetry.parseAndSubmitPing`.

## Left

- `DeprecateSharedLocksForDirectory` can deprecate the ID of the main file instead of the temporary one: usage is only counted too high (upstream).
- `MergeFileId` when a file can't be removed on Windows: cleaned up when the origin is opened again.
- An area that two images share can stay in the first image's accessible until its next update (functional, upstream).
- `FileSystemSyncAccessHandle.truncate()` over the quota throws a bare `NS_ERROR_FILE_NO_DEVICE_SPACE` instead of a QuotaExceededError (functional, upstream).

## Tests

Build: `sec-misc3` on aclank, all changes together; the commits weren't built one by one. "Old" is the same without the C++ fixes. Logs: `~/tmp/ffperf-wk/sec-all-out/misc3-*.log` on aclank.

| Tests | With the fixes | Old |
| --- | --- | --- |
| gtests `*FileSystem*`, `*DataTransfer*` | 100 of 100 | new `DataTransferTest` fails (3 types instead of 1); the other gtests not run |
| xpcshell `dom/fs/test/xpcshell` | all pass | the three files with the new checks fail at them |
| `browser_treeupdate_imagemap.js`, as top level, chrome, iframe and remote iframe | passes | fails: the owned child is gone after an area is added |
| `accessible/tests/browser` e10s, tree, treeupdate, relations, events | 98 tests, 1 failure (see below) | events only: pass |
| `accessible/tests/mochitest` tree, treeupdate, events, elm, hittest, relations, hyperlink, hypertext, actions | 165 of 167 | same two fail (`test_focus_autocomplete.xhtml`, `test_applicationacc.xhtml`) |
| drag, clipboard, Places drops, tab drags, in Xvfb | 41 of 52 | 40 of 52; the same 11 clipboard context menu tests fail |
| plain mochitests of OPFS, clipboard, drag | all pass | not run |
| chrome mochitests `test_DataTransferItemList.html`, `test_async_clipboard.xhtml`, in Xvfb | pass | not run |
| WPT fs, file-system-access, html/editing/dnd | no failure; 2 unexpected passes about draggable selects | not run |

- The 11 clipboard tests that fail in Xvfb passed in a headless run; the drag tests are the other way round. So each passes in one of the modes.
- The failure in the accessibility suites: `browser_test_focus_searchbar.js` timed out in its setup when the load was at 40 to 70, and `browser_test_focus_urlbar.js` after it failed because of that. Repeated 10 times each, they pass on both builds.
- `events/docload` of the a11y flavor wasn't run to the end: `test_docload_root.html` took 330 s, and I didn't try it on the old build.
- `mochitest --timeout-as-pass` hides a hanging test ("Unexpected results: 0"); my own test first hung unnoticed like that. With that option, the chrome and a11y flavors also hang at startup for 7 minutes per manifest.
- Reproducers, on `sec-fin` and on my build: image map: content process dies with signal 11 / survives all steps, tree right. OPFS: 150 MB stored under a quota of 100 MB / the move is refused with NoModificationAllowedError. The drag was only tested with the gtest, not with a real drag from a forged process.
- `updater.cpp` compiles with clang-cl for Windows; not run.
- `GeckoViewPermissionParent` was run in node with stubs: allowed, refused, without an id, screen instead of camera, audio only. Not run on Android.
- Kotlin: neither compiled nor run, neither the change nor its unit test.

## Behaviour changes

- A directory can't be moved or renamed while a file in it has an open sync access handle (NoModificationAllowedError).
- `createWritable({keepExistingData: true})` fails with a QuotaExceededError if the copy doesn't fit the quota.

`review-commits` from AGENTS.md wasn't run, because the brief forbids starting other agents.

# After the review

Six new commits on top of the eight above, which are unchanged. The two new behaviour changes are at the end of this section.

| Claim | Result |
| --- | --- |
| 1. Camera permission goes to the page shown when the answer arrives | Right. Fixed in bd3bca116196: `getMediaPermission` keeps the window global that asked and answers `null` unless it is still `isActiveInTab` (current, all ancestors current, not in the bfcache). With that check, the top-level document is the one that was shown at the prompt, so its principal needn't be taken earlier. |
| 2. Audio only, app names a video source | Right. Fixed in 28214efadb11. |
| 3. Partial copy subtracted from the usage | Right, reproduced: 20 MB too low for each failed copy of a 40 MB file. Fixed in 1079b31426d1 by removing the destination after each kind of failure. Encrypted copies (private windows) are charged as they are written, so they shouldn't have this (read, not tested). |
| 4. Refused move into a descendant deletes the entry there | Right, reproduced. Fixed in 5cbec16a3022, together with a worse case next to it (below). |
| 5. Writable in a moved directory loses its data | Right in effect, reproduced on `sec-fin` too, so it was so before. The mechanism differs a bit: `UnlockShared` does find the lock (still at the old ID), but `DoesFileExist` doesn't find the file at that ID, so it aborts. Fixed in 6ba82cd55304, because it was easy: such a move is refused, with the existing `IsAnyDescendantLocked` instead of my own loop. |
| 6. Updater started as administrator | Right that it still creates the file, but it doesn't matter, and testing for elevation would be wrong (below). Only the comment is changed, in 03f6286f5780. |

**New bug, next to claim 4 (upstream too):** moving something onto a directory that contains it, for example the file `a/f` with `f.move(root, "a")`, removed the whole directory including the file, and failed with a NotFoundError. It is refused now with an InvalidModificationError.

**Updater, claim 6:** an updater that is elevated in its first invocation does the whole update in one process. Its `LaunchWinPostProcess` looks for the flag file, so without it the policy would be ignored (`/DesktopLauncher` is passed). And if Firefox runs as administrator, it uses the user's profile, and its first updater writes its log and status into the same patch directory, so the flag file gives an attacker nothing new.

## Corrected messages

For 48e1804c7562, instead of the last sentence ("Moving a directory with open writables still works, because these write to files of their own."):

    A directory with open writables can still be moved. These write to
    files of their own, so the quota holds, but what was written to them
    is dropped when they are closed, as before.

For 829726581986, the subject and an additional last paragraph:

    Windows updater: don't create the enterprise flag file a second time

    If Firefox itself runs as administrator, the first updater does so too
    and still creates the file. Without it, the later steps would ignore the
    policies, and such a Firefox uses the user's profile and other files
    that the user can write to anyway.

The complete messages are in `/tmp/misc3/new-48e1804c7562.msg` and `/tmp/misc3/new-829726581986.msg`.

## Tests

Build `sec-misc3` on aclank with all 14 commits; the new ones weren't built one by one. "Without" is a copy with the new tests but without the new changes in `dom/fs/parent`, deleted since. Logs: `misc3-r2-*` and `misc3-r3-*`.

| Tests | With the fixes | Without |
| --- | --- | --- |
| gtests `*FileSystem*` | 100 of 100, with the new `FailedCopyShouldNotChangeUsage` | the new one fails: usage 2129920 instead of 4227072 |
| xpcshell `dom/fs/test/xpcshell` | all pass | `test_basics.js`, `test_basics_worker.js` and `test_syncAccessHandle_worker.js` fail at the new checks |
| mochitests `dom/fs/test/mochitest`, also in private browsing | all pass | not run |
| WPT fs, file-system-access | no unexpected results | not run |

- Reproducer `misc3-repro/opfs2.py`, with a file size limit for the parent process in place of a full disk. On `sec-fin`, the usage falls from 40 to 20 MB after a failed copy, `a/b/x` and everything in `a` are deleted, and the text written to a file in a moved directory is lost. On my build, the usage stays at 40 MB, nothing is deleted, and the text is there.
- The first run of the mochitests failed in private browsing, because my changed test used `getFile()`, which isn't supported there. The test uses a sync access handle now.
- The GeckoView actor was run in node with stubs (11 cases ok, among them a navigation during the prompt), not on Android. `isActiveInTab` itself has a test on desktop, `dom/ipc/tests/browser_isactiveintab.js`, which I didn't run.
- `updater.cpp`: only a comment changed since it was compiled with clang-cl.

## Behaviour changes

- A directory can't be moved or renamed while a file in it has an open writable (NoModificationAllowedError, as for the file itself). Previously, it was moved, and the written data was lost.
- Moving something onto a directory that contains it fails with an InvalidModificationError and removes nothing.
