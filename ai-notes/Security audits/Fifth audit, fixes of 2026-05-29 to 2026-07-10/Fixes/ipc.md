# ipc: fixes in ~/tmp/ffperf-wk/s5-ipc (branch sec, on top of 4a6c34557715)

Commits, in order:

1. ef0a38dfe093 List directories with entries that the sandbox denies (new bug, see below)
2. 84a5a518e266 Linux sandbox: deny the profile wherever it is and what links lead to (5B1)
3. c7c5121d1f59 Don't give a handle for the channel of a failed `<object>` to the child (5E1)
4. 999496f1df38 Don't let a background tab capture the pointer (5E3, in part)
5. 600afdf3c04f Tell a process only about the purged cookies that it knows (5E4)
6. b9c8e5453690 GeckoView: check the scope of push messages in the parent (5E2)
7. 20c62b0709b3 Monitor gamepads for a channel opened while the monitoring stops (5H1, functional bug)
8. 7f6c43fc6897 Use the Windows gamepad service only on its own thread (5H1)
9. e57c30a1e294 Close a serial port that is opened while its permission is revoked (5H2)
10. 77be60d195cc Don't cut the ids of remote accessibles to 32 bits (5H3)
11. 3b6cd281a46d Windows: set the zone of an image that is dragged to a folder (5B4)
12. 888219ff6a96 DevTools: set the zone of responses and sources that are saved (5B4)

Per finding:

- 5B1 fixed, with the extension for links inside allowed directories.
	- Policy (SandboxBrokerPolicyFactory.cpp `AddDirAndRealPath`): deny rules for `<config>/mozilla`, the profile and its cache, each by configured and by real path; `chrome` and `extensions` of the profile are readable by both paths, and the target of a linked userContent.css.
	- Broker (SandboxBroker.cpp `MayFollowSymlinks`, `HasLinkToHome`): whatever route allowed a path, its real path is looked up too. A deny rule refuses it. Without a rule for the real path, it is refused if a link in a readable directory leads to $HOME or above (Wine's `dosdevices/z:`).
	- Content can't create symlinks through the broker, so there is no race between the check and the operation that a process could cause by itself.
	- By upstream's design, content still reads the rest of ~/.config and ~/.local/share, including other, not running profiles that were put there by hand.
- 5E1 fixed. `DocumentLoadListener::TriggerRedirectToRealChannel` sends no handle for a silent error.
- 5E2 fixed: the parent checks the principal against the process and the scope against the principal. Only `node --check`; there is no Android build here.
- 5E3 fixed in part: an inactive tab can't ask for the capture, a capture doesn't count while its tab is inactive, and only the holder releases it. Open on purpose: a compromised frame of another site in the visible tab can capture without a pressed button. A version that tracks which process got the press worked, but needed changes of two existing tests and is a risk for drags, pens and frames.
- 5E4 fixed: `CookieServiceParent::RemoveBatchDeletedCookies`.
- 5H1 fixed. Requests for the light go to the monitor thread. macOS has a mutex for the list, but the devices in it could be freed; fixed too, **not compiled**, since there is no macOS toolchain here.
- 5H2 fixed: the actor is registered before it is bound.
- 5H3 fixed: 64-bit keys; no change on 64-bit builds.
- 5B4 fixed for both places. Left: the file promise (`CFSTR_FILECONTENTS`) carries no zone; a second descriptor for the stream would give programs that take every item a bogus second file.

New bugs:

- Fixed (commit 1): since 02a42651b9ae (fourth round) file:/// and file:///dev/ were empty, because the listing stopped at the first denied entry.
- Left, upstream, functional: "Download file" in the context menu of the debugger's editor (devtools/client/debugger/src/actions/context-menus/editor.js) imports `downloadFile`, which doesn't exist since fadb58c37562.

Behaviour that could be noticed:

- A directory above the profile in `security.sandbox.content.read_path_whitelist` no longer makes the profile readable; one inside the profile does.
- Links in ~/.config or ~/.local/share that lead to $HOME, / or anything between can't be followed by web pages' processes. Other links work as before.
- /etc/mtab is listed without a type at file:///etc/, since it leads to /proc.
- `-profile` with the application directory itself would be denied too.

Checks (final source, built on aclank with `rbuild s5-ipc s4-all`, `exit 0`; the tree didn't change after the build):

- gtests `SandboxBroker*`: 26 of 26 pass. New: SandboxBrokerSymlinkTest.DeniedDir and .HomeDir, SandboxBrokerPolicyLookup.ProfileInAllowedDir.
- New or extended browser tests pass: dom/ipc/tests/browser_failed_object_channel.js, dom/events/test/browser_pointercapture_other_tab.js, netwerk/cookie/test/browser/browser_cookie_purge_sync.js, netwerk/test/browser/browser_dirListing_basic.js, devtools/client/netmonitor/test/browser_net_save_response_as.js. The first four fail with the unfixed binary (`--appname` of s4-all), each in the new check. The last one and the gtests weren't run without the fixes; there the reproducers show the old behaviour.
- Browser tests of dom/events, dom/ipc, netwerk/cookie, security/sandbox, the network monitor's save and override tests, three debugger tests, two for certificate errors: three files fail, the same on s4-all: dom/ipc/tests/browser_ProcessPriorityManager.js, dom/ipc/tests/browser_bug1646088.js, security/sandbox/test/browser_content_sandbox_syscalls.js (wants /usr/include). The drag tests of dom/events need `X=1`; they pass.
- xpcshell test_file_directory_race.js, netwerk/cookie/test/unit, devtools/shared/tests/xpcshell: pass.
- Plain: dom/events/test/pointerevents, dom/webserial, gamepad, test_pointer_event.html: only test_contextmenu_pointerId_of_long_tap.html times out, on s4-all too (the test has a race; alone it passes on both).
- accessible/tests/browser/{tree,events,hittest}: pass. wpt pointerevents: one unexpected pass, no failure.
- Windows (clang-cl): all changed .cpp files except BrowserParent.cpp compile, including WindowsGamepad.cpp and nsDataObj.cpp. Nothing was run on Windows.
- Reproducers that no longer work (~/tmp/secaudit5/work/fix-ipc): repro/broker/d1.py, repro/broker/s1.py (sixth audit, `z:`), prof.py, repro/handle/t.py, repro/capture/t.py.
- honest.py: linked $HOME, ~/.config, ~/.local/share, fonts, gtk-3.0, chrome, extensions and userContent.css are still readable; same results as the unfixed build except for the profile's other files.
