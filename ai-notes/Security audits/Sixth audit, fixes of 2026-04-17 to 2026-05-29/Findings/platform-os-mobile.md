# platform-os-mobile

Tree: /home/at/tmp/secaudit6-src (726541c48b9e). Paths below are relative to it.

## 1. Linux sandbox broker: a symlink inside a readable tree skips the profile's deny rule and opens the rest of the disk

- **CONFIRMED** (reproduced on the opt build). Trigger: [CP], any web content process. Linux.
- **Severity guess: high for a sandbox bug** (sec-moderate to sec-high): a compromised content process reads cookies, `logins.json` + `key4.db`, `~/.ssh` and so on. Condition: one link to `/`, `/home`, `~` or `~/.config` anywhere below a readable tree. Wine and Proton make one in every prefix (`dosdevices/z: -> /`), and Steam, Bottles and Lutris keep their prefixes below `~/.local/share`, which is readable.
- **Original fix**: bug 2034713, 67c5a7323ee8 (`//` and `/./` in a path skipped the nested FORCE_DENY; `ValidatePath` now rejects both). That fix itself is complete. Relatives: 2040177, 2040477, known 5B1.
- **Variant**: `security/sandbox/linux/broker/SandboxBroker.cpp`, `SandboxBroker::ThreadMain`, lines 828-852. `perms = mPolicy->Lookup(pathBuf)` is asked only about the spelling that the client sent. If a recursive read rule matches, the file is opened with symlinks followed, and nothing asks the policy about the file that was really reached. `SymlinkPermissions` and `RealPath` run only if `perms` is 0. The readable trees come from `SandboxBrokerPolicyFactory::InitContentPolicy` (597-677): `~/.config` or `$XDG_CONFIG_HOME`, `~/.local/share`, `~/.themes`, `~/.fonts`, `~/.cache/fontconfig`; the only deny rule in there is `~/.config/mozilla` (657).
- **Path**: content process asks the broker to open `~/.local/share/Steam/steamapps/compatdata/N/pfx/dosdevices/z:/home/u/.config/mozilla/firefox/P/cookies.sqlite` -> `ValidatePath` is satisfied -> `Lookup` matches the recursive rule for `~/.local/share` (read) -> `DoOpen` follows `z:` -> the descriptor is sent back. Listing directories works as well, so the profile's name needn't be known. Profiles in `~/.mozilla` are reachable in the same way.
- **Fixed** on 2027-01-01 by 84a5a518e266 "Linux sandbox: deny the profile wherever it is and what links lead to". With it, `s1.py` gets NS_ERROR_FILE_ACCESS_DENIED for everything that it read before, and can still read a file that `~/.config/foo -> ../dotfiles/foo` leads to.
- **Reproducer**: `timeout 60 python3 /home/at/tmp/secaudit6/work/platform-os-mobile/broker/s1.py` (makes a scratch home with fake secrets, port 30720). Result, in a process of remote type `web`, sandbox level 6: the direct reads of the profile and of `~/.ssh` give NS_ERROR_FILE_ACCESS_DENIED; the same files through `dosdevices/z:` are read, through `~/.config/loop -> ../.config` as well, and the listing shows the profile directory.
- **Refuting**: the openat2 flags only forbid magic links; the seccomp filter sends the call to the broker; the deny rule for the real directory exists but isn't looked up.
- **Not the same as 5B1**: there `~/.config` itself is a link and `Lookup` gives 0. **The fix suggested for 5B1 (look up the reversed path) doesn't cover this one**, so fix both together.
- **Upstream**: has it too (the fork changed only the procfs check, the deny rules for /proc and /dev/fd, the empty prefix and ENOSYS).
- **Fix**: for open, stat, access and readlink, after the permissions are known, get the real path (best from the opened descriptor, through /proc/self/fd), and refuse if `Lookup` of it says FORCE_DENY. Add deny rules for the real paths of the denied directories and of the running profile. Also refuse if the real path is outside all readable trees and the link's target was `/`, the home directory or a parent of it. Plainly refusing every target outside the trees would break people who link `~/.config/x` to `~/dotfiles/x`.

## 2. Windows: a second dragged item removes the Zone.Identifier of a dropped link, which undoes the fix of bug 2038868

- **CONFIRMED by reading every link; not run on Windows.** The web half was run on Linux. Trigger: [WEB], and the user drags something from the page to the desktop or a folder. Windows.
- **Severity guess: sec-moderate**, the same as the original bug, because it gives back the state before the fix.
- **Original fix**: bug 2038868, 74daff444a55 (later 0aee8418428e, bug 2056865). A page sets `text/x-moz-url` to a `file://server/...`, `search-ms:` or similar URL; the `.url` file that Explorer made had no mark of the web. The fix offers two file descriptors, `x.url` and `x.url:Zone.Identifier`.
- **Variant**: `widget/windows/nsDataObjCollection.cpp`, `GetFileDescriptors` (300-365): `alloclen` is the size of one FILEDESCRIPTOR, and the loop does `memcpy(copyloc, buffer, alloclen); realbuffer->cItems++;`. Only the first descriptor of each object is copied, so the `:Zone.Identifier` entry is lost. The collection is used whenever more than one item is dragged (`nsDragSession::InvokeDragSessionImpl`, `widget/windows/nsDragService.cpp`, `numItemsToDrag > 1`).
- **Path**: in `dragstart` the page calls `setData("text/x-moz-url", ...)` and `dataTransfer.items.add(new File(["x"], "x.png", {type: "image/png"}))`. `DataTransferItemList::Add(File&)` always makes a new index -> `DataTransfer::GetTransferable` keeps it, because `image/png` is in `kKnownFormats` (a File with an unknown type is dropped there, so the type matters) -> `RecvInvokeDragSession` -> `RemoteDragStartData::AddInitialDnDDataTo` sets it at index 1 -> two transferables -> `nsDataObjCollection`. The PNG object has no file descriptor format and answers DV_E_FORMATETC, which the loop skips. Explorer sees `cItems` = 1 and writes an unmarked `.url`.
- **Check**: `timeout 60 python3 /home/at/tmp/secaudit6/work/platform-os-mobile/drag/d1.py` (ports 30721, 30722) shows that the DataTransfer in the content process has 1 item without and 2 items with that line. The parent's half can't be run headless on Linux, since GTK has no drag service there.
- **The same fix also broke dragging several links** (a correctness bug): `GetFileContents` (367-383) picks the n-th object but passes the original `lindex` on, and `GetFileContentsInternetShortcut` now takes `lindex` 1 for the zone stream and refuses higher ones. From the second link on, a drag of several bookmarks to the desktop gives an error (http, https) or a `.url` file that contains `[ZoneTransfer]` text (other schemes).
- **Upstream**: has it too; the fork hasn't changed these files.
- **Fix**: copy all `cItems` descriptors of each object, and in `GetFileContents` map `lindex` to (object, index inside that object) and pass the inner index.

## 3. Proxy given by an IPv6 address: no login prompt any more (regression of the fix of bug 1908726)

- **CONFIRMED** (reproduced on the opt build). Trigger: nobody attacks here; the user's proxy has a literal IPv6 address and asks for a login. All platforms.
- **Severity guess: not a vulnerability; a functional bug** that the security fix brought in. It fails closed.
- **Original fix**: bug 1908726, 07739bee72a2: `convertUTF8toACE` was replaced with the stricter `domainToDisplay` in the code that names the proxy in a login prompt.
- **Bug**: `toolkit/components/prompts/src/PromptUtils.sys.mjs`, `getAuthTarget`, line 68: `idnService.domainToDisplay(info.host)`. For `::1` and any other IPv6 address (with or without brackets) this throws NS_ERROR_MALFORMED_URI, while `convertUTF8toACE` and `convertToDisplayIDN` return it unchanged. The comment in the bug report warned about IPv6 addresses.
- **Path**: HTTP proxy answers 407 -> `LoginManagerAuthPrompter.asyncPromptAuth` -> `getAuthTarget` throws -> `promptAuth` -> throws again -> `Prompter.makeAuthMessage` -> throws again. No dialog opens, and saved logins of the proxy aren't found.
- **Reproducer**: `timeout 90 python3 /home/at/tmp/secaudit6/work/platform-os-mobile/auth/a1.py` (ports 30723, 30724). Result: 1 dialog with the proxy `127.0.0.1`, 1 with `localhost`, 0 with `::1`, and the exception in the log.
- **Same mistake elsewhere**: `browser/components/preferences/config/notification-permissions.mjs`, `displayHostFor`, line 95: one notification permission (also a denied one) of a site with an IPv6 address makes `getNotificationSites` throw, so the whole list of sites in the settings isn't built (`auth/a2.py` in the same directory shows it). That section is off by default (`browser.preferences.notifications-section.enabled`). The calls in `containers.mjs`, `siteContainer.js` (`normalizeSite` refuses `[::1]`), `BrowserUtils.sys.mjs`, `UrlbarValueFormatter.sys.mjs` and `qrcode-dialog.js` are safe or catch the exception.
- **Upstream**: `origin/main` (249bbe33a9a0) has both.
- **Fix**: use `convertToDisplayIDN` in both places; or skip the conversion if the host contains `:`.

## 4. Enterprise policies: an entry from a source that the user can write weakens the administrator's ExtensionSettings

- **CONFIRMED by reading for two sources; the merge itself was run** (`timeout 100 python3 /home/at/tmp/secaudit6/work/platform-os-mobile/policy/p1.py`, port 30725: `mayInstallAddon` goes from false to true). Trigger: a local user without administrator rights. macOS, and Windows if the user can write to the installation directory. Not Linux: there is only one source.
- **Severity guess: low** (upstream rated 2033850, with the same precondition on Windows, sec-moderate). Irrelevant to anyone who doesn't use policies.
- **Original fix**: bug 2033850, 02792816d5db: a `policies.json` without a `policies` object, in an installation directory that the user can write to, turned off the Group Policy. That fix is complete, and every other malformed file that I tried on paper (`null`, a string, an array, a syntax error) leaves the other sources active.
- **Variant**: `toolkit/components/enterprisepolicies/EnterprisePoliciesParent.sys.mjs`, `mergeExtensionListPolicies` (100-180; upstream 180a67e49eb7, bug 1672923). `CombinedProvider.mergePolicies` ranks the sources per policy name only. `ExtensionInstallAllowlist` and `ExtensionInstallForcelist` are other names than `ExtensionSettings`, so they survive from the weaker source and are then merged into the administrator's `ExtensionSettings`: `update(id, { installation_mode: "allowed" })`.
- **Path**: administrator: `ExtensionSettings: {"*": {"installation_mode": "blocked"}}` by Group Policy or a managed macOS profile. User: `ExtensionInstallAllowlist: ["x@y"]` in `distribution/policies.json` or in the user's macOS preferences. `mayInstallAddon` finds a per-extension entry, and such an entry replaces `"*"` completely, `blocked_permissions` too.
- **The reverse** (found by a review, run by the main session: `p2.py` next to `p1.py`, `mayInstallAddon` goes from false to true): administrator `ExtensionInstallBlocklist: ["*"]`, user `ExtensionSettings: {"x@y": {"installation_mode": "allowed"}}`. `ExtensionSettings` is applied last, so the user's entry wins.
- **Refuting**: on macOS `DisableMacOSUserPolicies` stops it, but it is off by default. On Windows, whoever can write to the installation directory can also replace the program, so there it only matters against casual users.
- **Upstream**: has it too; the fork hasn't changed this file.
- **Fix**: in `mergePolicies`, treat `ExtensionSettings` and the three lists as one group: if a stronger source sets any of the four, drop all four of the weaker one.

## Weak leads (one line each)

- `widget/windows/nsDataObj.cpp`: a title of about 244 characters or more makes `mainLen + suffix > MAX_PATH`, so the whole descriptor is refused; whether Explorer then makes an unmarked shortcut from `UniformResourceLocator(W)` isn't known (Windows, [WEB] + drag).
- `SandboxBrokerPolicyFactory::InitContentPolicy`: by design every content process reads all of `~/.config` and `~/.local/share` (other browsers' profiles, tokens of gh and rclone, keyrings); only `~/.config/mozilla` is denied. The list could be much narrower ([CP], Linux).
- Same place: on a case-insensitive directory (ext4 casefold) `~/.config/Mozilla/...` skips the deny rule ([CP], Linux, rare).
- `widget/gtk/DMABufSurface.cpp` (2036934): `DMABufSurfaceRGBA::Serialize` and `DMABufSurfaceYUV::Serialize` read `mSyncFd`/`mSemaphoreFd` without `mSurfaceLock`, and `GetAsSourceSurface` tests `mGL` before it takes `sSnapshotContextMutex`; no pair of threads that share a surface there was found (Linux).
- `widget/windows/WinRegistry.cpp`: a REG_SZ without terminator loses its last character in both `GetValueAsString` variants, and an odd or 1-byte REG_SZ hits a release assert (known); `registrycertificates.cpp` and `nsWindowsShellService.cpp:202` read fixed buffers that stay unterminated if the value fills them exactly (values that only an administrator or the same user writes).
- `toolkit/mozapps/handling/ContentDispatchChooser.sys.mjs`: the app chooser that follows the permission dialog and the mailto picker (`_promiseMailtoChoice`) have no button delay; opening an external app was already allowed at that point.
- `SandboxBrokerPolicyFactory::InitContentPolicy` denies only `~/.config/mozilla`: a profile that was given with `--profile` and lies elsewhere below `~/.config` or `~/.local/share` is readable by every content process ([CP], Linux). Known: the second half of 5B1, fixed by the same commit as finding 1.
- `toolkit/components/reportbrokensite/ReportBrokenSiteChild.sys.mjs`: when the built-in report form is off, the details that the user chose to leave out of the report for webcompat.com (data about the tab, blocked addresses; not the screenshot) are removed only in the child process, which also checks the address of the page, so the process that hosts the new tab gets them anyway. Filter it in `ReportBrokenSite.sys.mjs` before sending.
- `BrowserUtils.formatURIForDisplay`: for an IPv6 host with a port and `onlyBaseDomain`, the fallback shows `::1:8080` without brackets and logs an error.
- Not security: `HandleCommandLine` in `nsUnixRemoteServer.cpp` leaks `argv` on error; `IMMHandler::HandleStartComposition` leaves `mIsComposing` true if StartComposition fails; `RemovePointer` in `nsWaylandDisplay.cpp` doesn't destroy the hold gesture.

## Every bug in the group

"Diff + siblings" = read the diff, the changed functions in the tree and the places that do the same thing. Nothing was run on Windows, macOS or Android.

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 1883230 | wayland-proxy checks the length of the wrong variable | complete, no variants found | diff + nearly all of wayland-proxy.cpp |
| 1908726 | host names in auth prompts | the fix has a regression: see 3 | reproduced; read the dialogs of prompts and passwords that show a host, others only by grep |
| 1932413 | Report Broken Site sends the parent's data through the child | complete; weak lead | diff + both actors |
| 1956623 | HANDLE types over IPC | complete, no variants found | diff + siblings |
| 1974025 | Android: FIDO intent URI | not security here (the commit adds tests) | commit only; desktop handling of external protocols read, no variant |
| 1988145 | Android: intent scheme | not security here (the commit adds tests) | as 1974025 |
| 2020253 | Android: accepted redirect of a frame used the wrong principal | complete; the desktop code passes the frame's principal already | diff + PopupAndRedirectBlockingParent |
| 2021757 | macOS root updater followed a symlink for log and status | complete, no variants found | diff, later changes (7484f88b3da7), all file opens in updater.cpp and the maintenance service by grep |
| 2021964 | Android: copies from private tabs without the "sensitive" mark | complete; the desktop counterpart was fixed in the fork (e15a13e630d8) | subject + desktop siblings |
| 2028663 | WinRegistry error checks | complete; weak leads | diff + other registry readers |
| 2029694 | Wayland outputs removed while in use | complete, no variants found | diff + the other registry objects |
| 2029732 | remote command line over D-Bus not validated | complete, no variants found | diff + D-Bus, X11, WM_COPYDATA and toast readers |
| 2033848 | GTK file picker: held Enter key | variant is known (B3 of the fourth audit) | diff; of the other dialogs only external protocols |
| 2033850 | invalid policies.json turns off Group Policy | variant: see 4 | diff + all providers and the merge |
| 2034686 | IMMHandler uses a dead window | complete, no variants found | diff + IMMHandler, WinIMEHandler, GTK IMContextWrapper; not macOS |
| 2034713 | Linux broker: `//` skips a nested deny rule | variant: see 1 | reproduced |
| 2034754 | nsDataObjCollection size arithmetic | arithmetic complete; number of descriptors: see 2 | diff + siblings |
| 2034887 | TSFTextStore pending actions | complete, no variants found | diff + callers |
| 2035027 | Android: action menu stays after navigation | not examined, because Android only | subject only |
| 2036934 | DMABufSurface fence races | complete; weak lead | diff + siblings |
| 2038868 | Windows: dragged links without Zone.Identifier | variant: see 2 | diff + siblings; the web half run on Linux |
