# platform-os-mobile

Files and lines are those of `/home/at/tmp/secaudit4-src` (15afc8cb2a25). "Upstream" is `origin/main` in the main checkout; I compared the code quoted in each finding with `git show origin/main:FILE`.

Test scripts: `/home/at/tmp/secaudit4/work/platform-os-mobile/broker/t1.py`, `t2.py`, `t3.py` (opt build, headless, ports 30320 to 30322).

## Findings

### 1. Linux: an empty entry in the sandbox's path whitelist prefs opens the whole file system to every content process

- **Rating:** CONFIRMED (reproduced). **Severity:** low likelihood, total effect: with the bad pref value, a compromised web content process can read, or write, every file of the user. It needs a pref that somebody set by hand, so it isn't reachable by an attacker alone.
- **Original fix:** bug 2041758, 64ad87568a19: `path[0]` on empty segments of `XDG_CONFIG_DIRS` / `XDG_DATA_DIRS` when the policy is built (benign there).
- **Variant:** `AddDynamicPathList`, `security/sandbox/linux/broker/SandboxBrokerPolicyFactory.cpp:343-354`, used for `security.sandbox.content.write_path_whitelist` (rdwr) and `security.sandbox.content.read_path_whitelist` (rdonly):

		for (const nsACString& path : pathList.Split(',')) {
		  nsCString trimPath(path);
		  trimPath.Trim(" ", true, true);
		  policy->AddDynamic(perms, trimPath.get());
		}

  and `SandboxBroker::Policy::AddDynamic`, `security/sandbox/linux/broker/SandboxBroker.cpp:270`: `stat("")` fails, so it calls `AddPrefix(aPerms, "")`. The check `if (!len) return;` is only in the branch for paths that exist.
- **Path:** `"/foo/,"`, `"/foo/,,/bar/"` or `"/foo/, "` → `Split` yields an empty token (also at the end) → a rule with the key `""` and the RECURSIVE flag → `Policy::Lookup` tests `StringBeginsWith(aPath, "")`, which is true for every path.
- **Reproduced (`t1.py`):** without the pref the web process got ACCESS_DENIED for reading and writing a file in my scratch directory. With `read_path_whitelist = "/nonexistent-a/,"` it read the file. With `write_path_whitelist = "/nonexistent-a/,"` it overwrote it. The sandbox log shows `policy for : 1 -> 35` and `1 -> 39`.
- **Refutation tried:** the default value `""` gives no token, so the default is safe. The prefs are meant for users and distributions (the comment above `firefox.js:1824`), and a trailing comma is an easy mistake with no visible sign.
- **Upstream:** same code.
- **Fix:** skip entries that don't start with `/` in `AddDynamicPathList`; also let `AddPrefix` and `AddDynamic` ignore an empty path.

### 2. Linux: the broker lets a `file` content process read the parent's memory and descriptors through /proc and /dev/fd

- **Rating:** CONFIRMED (reproduced). **Severity:** low to moderate. It needs a compromised process of a `file:` document. That process may read all of the user's files by design, so the gain is what is only in memory: decrypted logins, session data of other sites, addresses, shared memory of the parent.
- **Original fix:** bug 2048797, f2be9cfab86e: the broker followed `/proc/<pid>/fd/N` links that the child could change between check and use. The fix (`SafeReadlink`) only covers the walk in `SandboxBrokerRealpath.cpp`; a path that the policy allows directly never gets there.
- **Variant:** `SandboxBrokerPolicyFactory::GetContentPolicy`, `security/sandbox/linux/broker/SandboxBrokerPolicyFactory.cpp:873`:

		if (level <= 2 || aFileProcess) {
		  policy->RemoveAllDenyRules();
		  policy->AddTree(rdonly, "/");

- **Path:** the child asks for `/proc/<parent pid>/mem` → "/" allows reading → the broker thread runs in the parent, so the kernel's ptrace check passes → the child gets the descriptor. `/dev/fd` is a link to `/proc/self/fd`, and "self" is the parent there.
- **Reproduced:** `t2.py`: a process of remote type `file` read `/proc/PPID/maps` and 16 bytes of a writable libxul page from `/proc/PPID/mem`, equal to a direct read; a `web` process got NS_ERROR_FILE_ACCESS_DENIED. `t3.py`: the `file` process opened `/dev/fd/0..119` and got the parent's `/memfd:mozilla-ipc (deleted)` segments, `key4.db`, `logins.db`, `cookies.sqlite`.
- **Refutation tried:** all access is read-only, so this isn't an escape on its own. IPC sockets can't be reopened this way. The fork already refuses `file:///proc` and `file:///dev/fd` *loads* (ai-notes, known.md 39 and 114), but those checks are in the network code, not in the sandbox. Not in the earlier reports as a sandbox problem.
- **Upstream:** same code.
- **Fix:** after `AddTree(rdonly, "/")`, add `policy->AddFutureDir(deny, "/proc")` and the same for `/dev/fd`, plus deny `/dev/stdin`, `/dev/stdout`, `/dev/stderr`. The exact `/proc/<pid>/...` rules added below it keep working: `ComputeInheritedPerms` stops at a deny rule, and `Lookup` prefers an exact entry. Check with a debug build that `/proc/cpuinfo` and the like, which have exact rules in the common policy, still open. More robust: `fstatfs` the descriptor after `open` in the broker and refuse PROC_SUPER_MAGIC unless the path has an exact rule.

### 3. The file picker's protection against early confirmations ends after 500 ms even while Enter is held or the user keeps clicking

- **Rating:** LIKELY (read only; a native dialog can't be tested headless). **Severity:** low (sec-low upstream): a page can get a file that the user didn't mean to upload.
- **Original fixes:** bug 2036097, ee0fd8bc4035: ignore a confirmation within `security.notification_enable_delay` (500 ms) of showing the picker. Bug 2056152, 8ebfb144ace5: reverted the fix of bug 2033848, so Enter is again the default action of the GTK picker; only the delay is left against 2033848's "hold Enter" page.
- **Variant:** the start of the protected time is set once and an ignored confirmation doesn't move it:
	- GTK: `nsFilePicker::DoneNonPortal`, `widget/gtk/nsFilePicker.cpp:880-887`: `if ((response == GTK_RESPONSE_OK || response == GTK_RESPONSE_ACCEPT) && IsPickerInputProtected()) { return; }`. `RecordLastShownTime()` is only called at line 799, and line 772 makes ACCEPT the default response.
	- Windows: `FileDialogInputProtector::OnFileOk`, `widget/windows/filedialog/WinFileDialogCommands.cpp:304-319`; `mFolderChangeTime` is only set by the first `OnFolderChange`.
	- macOS: `widget/cocoa/nsFilePicker.mm:80`, same.
- **Path:** page asks the user to hold Enter (or to click fast) → keydown handler calls `input.click()` → the picker opens in the last used directory with a file selected (bug 2033848 describes this for GTK) → key repeats are ignored for 500 ms → the next repeat confirms.
- **For comparison:** the other delays renew themselves: `PopupNotifications.sys.mjs:2044-2060` moves `timeShown` forward on an early click, and `EnableDelayHelper` in `toolkit/components/prompts/src/PromptUtils.sys.mjs` restarts its timer on key repeat.
- **Refutation tried:** on Windows, Enter in an open dialog with an empty name does nothing, so there it takes a click at the right place, or a save dialog. A folder upload is followed by a prompt with its own delay. The GTK portal picker has no delay at all, which upstream documents; it is only the default under Flatpak and Snap. Whether the current GTK preselects a file is taken from bug 2033848, not tested.
- **Upstream:** same code.
- **Fix:** when a confirmation is ignored, restart the time (`RecordLastShownTime()`; `mFolderChangeTime = TimeStamp::Now()`). A held key then never confirms, and a user who lets go waits 500 ms.

### 4. Android: the parent still trusts the LoadInfo that a content process sends for a `content:` channel

- **Rating:** LIKELY (read only). **Severity:** moderate on Android; no effect on Windows and Linux.
- **Original fix:** bug 2055683, b6b18b911126: a compromised content process could make the parent open any URL, with a forged system principal. The fix only adds `if (!uri || !uri->SchemeIs("content"))`.
- **Variant:** `GeckoViewContentChannelParent::Init(const GeckoViewContentChannelOpenArgs&)`, `mobile/android/components/geckoview/GeckoViewContentChannelParent.cpp`: it still turns `aArgs.loadInfo()` into a LoadInfo with `LoadInfoArgsToLoadInfo`, which doesn't check the principals against the sender, and calls `AsyncOpen`, whose security check then passes for a forged system principal.
- **Path:** `content://org.mozilla.fenix.fileprovider/cache/cache2/entries/<SHA-1 of the key>` → `ContentInputStream.isReadable` accepts it because the provider belongs to the application (`belongsToCurrentApplication`) → Fenix's `res/xml/file_paths.xml` has `<cache-path name="cache" path="." />`, the application's whole cache directory → Gecko's HTTP cache is in there (`GeckoLoader.java:150` sets `CACHE_DIRECTORY` to `getCacheDir()`; `CacheFileIOManager.cpp:1372` uses it) → responses of all sites go to the child. The downloads provider (`<external-path name="Download" path="." />`) gives the shared storage that the application may read, in the same way.
- **Refutation tried:** I found no check of the principal between `NeckoParent::RecvPGeckoViewContentChannelConstructor` and `AsyncOpen`. Not tested on a device.
- **Upstream:** same code.
- **Fix:** in `Init`, refuse a triggering or loading principal that `ContentParent::ValidatePrincipal` doesn't accept for this process (system principals above all). Top-level loads don't need this path: they start in the parent and use the ConnectArgs.

### 5. Windows: a clipboard flavor named "PNG" makes the parent treat a stream object as text

- **Rating:** LIKELY (read only; headless mode doesn't use this class). **Severity:** very low, a hardening matter: I found no use for it beyond a leaked address that is the same in all processes.
- **Original fix:** bug 2057990 part 2, 80f37afa6f5e: names in the "Web Custom Format Map" can no longer name another registered format.
- **Variant:** the flavors that a child asks for aren't limited when *reading* (`ContentParent::CreateClipboardTransferable`, `dom/ipc/ContentParent.cpp:3257`; `nsBaseClipboard::IsValidFlavor` accepts any name that doesn't start with "web "). For writing there is `IPCTransferableDataItemHasKnownFlavor`. `nsClipboard::GetFormat("PNG")` registers the same format as `image/png`, and in `widget/windows/nsClipboard.cpp:1146`:

		if (fe.cfFormat == pngFlavor) {
		  MOZ_ASSERT(!strcmp(aMIMEFlavor, kPNGImageMime));
		  ...
		  *aData = inputStream.forget().take();
		  *aLen = sizeof(nsIInputStream*);

  but `GetDataFromDataObject` (line 1362) only takes `image/png`, `image/jpeg` and `image/jpg` for streams.
- **Path:** child puts an image on the clipboard and asks for the flavor "PNG" → the first 8 bytes of the encoder object (its vtable pointer) go through the line break conversion and back to the child as a string → `free()` of the object without its destructor.
- **Refutation tried:** no other reference to the object is left, so I see no dangling pointer. The opposite mix-up (clipboard bytes used as an object pointer) can't happen: every way to an image flavor returns a real stream.
- **Upstream:** same code.
- **Fix:** in the parent, accept only `DataTransfer::kKnownFormats`, the custom type and "web ..." for reads from content. Or fail in the PNG branch unless `aMIMEFlavor` is `image/png` (the assertion made real).

## Weak leads

Linux:

- `SandboxBroker::Terminate()` joins a thread that a child can block for good: `sendmsg` to a child that doesn't read, `open()` of a FIFO, `connect()`. The parent's main thread would hang.
- `SandboxBroker::ThreadMain`: the `break` for an extra path, a bad operation or a bad path leaks `respfd`.
- `SandboxBrokerRealpath.cpp`: `symlink[slen - 1]` with `slen == 0`; Linux has no empty links on normal file systems.
- `AddWaylandDependencies` (`SandboxBrokerPolicyFactory.cpp:397`): `waylandDisplayName[0]` on an empty `WAYLAND_DISPLAY`, the same benign mistake as in 2041758.
- `AddDynamic`: a whitelist entry that doesn't exist yet and has no trailing slash becomes a prefix, so `/home/u/.foo` also opens `/home/u/.foobar`.
- `SandboxFilter.cpp`, `AccessAt2Trap`: returns `ConvertError(ENOSYS)`, +38 instead of -38 (functional only).
- X11 clipboard: a content process can make the parent request any target, such as `DELETE`, because read flavors aren't limited (same cause as 5).

Windows:

- 2058087 part 2 blocks creating directories with FILE_DIRECTORY_FILE, but `name::$INDEX_ALLOCATION` with FILE_CREATE and neither directory flag still creates one (tested with a small native program in the VM, build 26300). The handle can't set a reparse point (ACCESS_DENIED), so no junction. Hardening: refuse `:` after the drive letter in brokered file names, or require FILE_NON_DIRECTORY_FILE for dispositions that create.
- Windows before 11 22H2 has no FSCTL mitigation: a compromised `file` content process at low integrity might plant a junction under `LocalLow\Intel\ShaderCache` for a compromised GPU process. Not tested.
- Crash helper: `header.size` from a child is unbounded and `recv` waits for that much; the Breakpad registration doesn't compare the claimed pid with the pipe's peer.
- `nsDragSession::GetNumDropItems`: locks `stm.hGlobal` without looking at `tymed` (needs a hostile drag source application; same kind as a known lead of the third audit).
- `nsDataObj::GetDownloadDetails`: S_OK with a null URI when `NS_NewURI` fails and a file name exists; I didn't check whether the caller uses it.
- `WinUtils::GetAppInitDLLs`: `wcstok_s` on registry data that may lack a NUL (only an administrator can write it).
- `nsClipboard::GetNativeDataOffClipboard(nsIWidget*, ...)`: returns without `CloseClipboard()` when the data is too big (dead code: `mWindow` is always null).
- `WindowsSMTCProvider::Open`: a failure after `RegisterEvents()` leaves the callbacks registered. They hold a strong reference, so it is a leak and not a use after free.

Prompts:

- `browser/components/prompts/PromptCollection.sys.mjs`, `confirmRepost`: no delay before the button works.

## Table

Depth: "read" means that I read the fix, the fixed function at HEAD and the places named; "diff" means only the diff.

| Bug | What it was | Result |
|---|---|---|
| 2031748 | onnxruntime built with an executable stack | complete. All ELF files of the opt build in `ff` have RW stacks, RELRO and BIND_NOW, and no segment that is both writable and executable. libonnxruntime isn't in that build, so not checked itself |
| 2036097 | file picker confirmed right after it opens | variant: see 3 |
| 2041758 | `path[0]` of empty path segments in the sandbox policy | variant: see 1 |
| 2041906 | case-sensitive extensions in ApplicationReputation | complete, no variants found (read; also the extension checks of nsLocalFile and nsExternalHelperAppService) |
| 2047802 | codec copies larger than the input buffer (Android) | complete, no variants found: all three copies go through `checkBounds`, and these are the only users of direct buffers with a foreign size that I found (read) |
| 2048796 | off by one in the broker's link buffer | complete, no variants found (read) |
| 2048797 | broker follows changing /proc/pid/fd links | complete for writing; variant for reading in `file` processes: see 2 |
| 2051897 | Content Analysis scanned the wrong download file | complete, no variants found (diff and DownloadIntegration; DownloadCore not read again) |
| 2055683 | forged open of a content channel (Android) | variant: see 4 |
| 2056152 | revert of the "Enter isn't the default" fix (2033848) | variant: see 3. No bug file; judged by the commit and by 2033848 |
| 2057107 | DirectManipulation handler used after its owner | complete, no variants found (read; also the COM callbacks of WinAudioSession, SMTC, MFTEncoder and the legacy location child; of the toast handler only registration and teardown; TSFStaticSink not read) |
| 2057108 | cleanup after a failed DirectManipulation init | complete, no variants found (read) |
| 2057990 | DROPFILES offset; custom format map names | part 1 complete (all of nsClipboard.cpp read); part 2 variant: see 5 |
| 2058002 | Authenticode data of a child's file | complete, no variants found (Authenticode.cpp and ModuleVersionInfo.cpp read) |
| 2058006 | StatusBarEntry destroyed after a failed Init | complete, no variants found (read; also the other IconLoader user, NativeMenuGtk.cpp) |
| 2058008 | TSF attribute index of another type | complete, no variants found (diff) |
| 2058013 | library-ms folders in the picker | complete, no variants found (GetFolderResults read) |
| 2058018 | DragEnter payload shorter than expected | complete, no variants found (nsNativeDragTarget.cpp, nsDataObj.cpp, nsPrintDialogUtil.cpp) |
| 2058087 | junction in the shader cache | complete; one weak lead about creating directories |
| 2058101 | read-only registry rule could create keys | complete, no variants found (read; also the file, signed, font and process/thread dispatchers) |
| 2058208 | PE headers of a child's module | complete, no variants found (NativeNt.h read) |
| 2058661 | drag context freed before an unmap | complete, no variants found: HEAD holds a strong reference (read; also the raw GDK pointers kept in widget/gtk, by a search) |
| 2059021 | handles duplicated for the crash helper | complete; weak leads about size and pid |
| 2061215 | X property shorter than 4 bytes | complete: nsXRemoteServer.cpp is gone at HEAD. No variants found in the other users of XGetWindowProperty, gdk_property_get and selection data (read) |
| 2061231 | PathCanonicalizeW with long input | complete, no variants found (WinUtils and the fixed buffers of nsLocalFileWin read) |
| 2061342 | path whitelist compared without a separator | complete, no variants found (read; the matches in nsXREDirProvider and ToolkitProfileService only by a search). No bug file |
| 2062812 | `virtual` on the autoscroll methods | complete, no variants found: no input reaches it. All `RecvSynthesizeNative*` messages in BrowserParent require automation |
| 2064021 | condprof profiles built again | not security (diff). No bug file |
| 2064677 | compiler attribute for clang 23 | not security (diff) |

31 commits, 29 bugs.
