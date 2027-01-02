# Agent act: parent-side actors that trust or misjudge the sender

Working copy ~/tmp/ffperf-wk/s6-act, branch sec, nine commits on top of 3b41efbb3730. Scratch: ~/tmp/secaudit7/fixes/act-work (repro/ has the reproducers; they take the browser from `FF=…/firefox`; msgs/ the commit messages).

## Fixed

- 6E1 (c541624eb76b): confirmed with am-target.py on the unfixed build (add-on disabled by the old process), no longer works on mine. amManager compares `targetFrameLoader` with the tab's frame loader, one check for all three messages.
- NEW, worse than 6E2 (71eb99038d20): `AutoComplete:StartSearch` sent by an old window searched with the LoginManager actor of the page that the browsing context shows now, and sent that site's saved user names and passwords to the old process. Confirmed with startsearch.py on the unfixed build (`victimuser`/`victimpass` of http://127.0.0.1 went to the process of http://localhost); empty on mine.
- 6E2 (575443c4adec): confirmed with genpw.py, no longer works. Same change for `_onPasswordEditedOrGenerated`, `showDoorhanger` (the browsing context id even came from the message) and the telemetry.
- NEW (d9ad2243c8d9): only the child compared the principals of a WebChannel answer. An answer to accounts.firefox.com, e.g. fxa_status with the session token, went to the process of whatever page the browsing context showed by then. Found by reading; the changed test shows that the message reached the other process. Not tried against the real site.
- 7E2 (d8cd29f0a371 warning, 0107973851bc permission): confirmed with t-fs.py; on mine the frame without permission gets nothing, and with permission (t-fs-allowed.py) the warning and the hidden toolbars stay until the window leaves fullscreen. t-fs-exit.py ends honest fullscreen in 14 ways (killed processes, navigations, closed and discarded tabs, tab switches): the browser's UI is back each time. Privileged code in the child may always request fullscreen; the only such request in web pages is Full Screen in the context menu of a video, so ContextMenuParent sets `requestedByUser` on the DOMFullscreen actor for one request.
- 6A3 (1d18b99f1199): confirmed with t5-…py, no longer works.
- 6A4 (d59eb2653f8c): confirmed with t6-…py, no longer works.
- 6A5 (4a3856d1100e): `RecvShare` asks `IsCurrentGlobal` and `CanOpenModalPicker`. WindowsUIUtils.cpp needs no change: CanOpenModalPicker requires that our window is the active one, so GetForegroundWindow() is ours. Tested on Linux with a mock of nsISharePicker, not on Windows.

## Left, with reasons

- A compromised top-level process that never answers `DOMFullscreen:CleanUp`, or answers late, can keep `inDOMFullscreen` (toolbars hidden) in a window that isn't in fullscreen. Would need a timeout in the parent.
- The parent doesn't check for a click before fullscreen: user activation is only known from the child.
- Any frame of the tab can send `DOMFullscreen:Exit` (ends fullscreen, harmless) and toggle the keyboard lock of the tab's fullscreen (the warning shows each time).
- PointerLockParent believes the child's `Entered`/`Exited`: a compromised process can lock the pointer without a warning, or close the warning. The parent takes no part in the lock that it could check.
- LinkHandlerParent.setIconFromLink checks `browser.contentPrincipal` instead of its own manager's principal, and a page that is already gone can set the tab's icon. Only trusted icon URLs or image data are possible; not worth a change.
- WebChannelParent._sendErrorEventToContent sends an error number to the current window without the check (nothing secret in it).
- SmartFormFillAutocomplete looks at the browsing context's current window (only to count sources).
- LoginManagerParent's form-processed message goes to the current window's actor (only a form id).

The other parent actors in browser/actors, toolkit/actors and toolkit/components/passwordmgr were read and are fine. Left to `fe`: ContentSearchParent, AboutNewTab, PromptParent, LoginManagerAuthPrompter, PopupAndRedirectBlocking, OpenSearchManager.

## Other bugs seen

- `cleanupDomFullscreen` calls `PopupNotifications.panel.removeEventListener` with a fresh arrow function, so the listener is never removed (upstream; one more listener for each fullscreen).

## Behaviour that the owner could notice

- The fullscreen warning no longer blinks when the keyboard lock changes; its text changes in place, and it stays for the longer time that belongs to the keyboard lock.
- The selection menu only opens if the page has the focus, and closes on every switch of tabs, also with the search feature off.
- The link preview closes when its tab navigates or the user switches tabs, and is loaded again for the same link on another page.

## Tests

Each new or extended test fails without its fix: s6-act-neg5 ran them with the unfixed JS files in my copy, and for the share dialog with browser.disable_pickers_background_tabs=false, which turns the new check off. With the fixes all pass (s6-act-fix5: 0 unexpected).

Run on the fixed build (labels on aclank in ~/tmp/ffperf-wk/sec-all-out): fullscreen tests in browser (fs2), plain (fsp3, with pointer lock, permissions policy, web share: 0 unexpected) and chrome flavor (fsc3: 0), WPT fullscreen, web-share, permissions-policy, feature-policy, pointerlock (wpt3), picture-in-picture (pip3, pip4), password manager browser (pw3) and plain with satchel and form autofill (pwp3: 0), genai, form autofill, satchel, dom/ipc browser tests (ac3), add-on manager browser and xpinstall (am3), xpcshell of passwordmgr, satchel, formautofill, fxaccounts, toolkit/modules, genai (xp3), browser-sync and browser_web_channel.js (fix5).

Failures, all the same on s5-all (base5, base-wpt5, base-xp5): browser_contextmenu.js, browser_fullscreen_from_minimize.js, browser_tab_detach_fullscreen.js, browser_creditCard_osAuth.js, browser_fullscreen-sizemode.js, browser_bug1646088.js, browser_hide_tooltip.js, browser_ProcessPriorityManager.js, browser_observer_notification.js, browser_doorhanger_urlbar_focus.js, browser_resizeVideo.js, browser_saveLastPiPLoc.js, browser_file_xpi_no_process_switch.js, browser_test_fullscreen_size.js, WPT serial-report-only.https.html, xpcshell test_rust_autofill_credit_card_migration.js, test_subprocess.js, test_subprocess_polling.js. browser_creditCard_migration.js hangs in test_a_copy_back_waits_for_the_token, as in older logs (again-a1-ipc, c3-ipc, e2-4). browser_preserveTabPipIconOverlay.js needs drag and drop, which headless runs lack (not compared with s5-all).

Not run to the end: toolkit/content/tests/browser (stopped in the autoplay tests, which need audio).
