# Upstream bugs to report

Found while reviewing and testing the fork. As of 2026-12-29, nothing here has been reported, and `origin/main` at 1ca1cf980a44 still had the ones under "Not fixed here". Don't file anything without the user's approval. Security problems: see `Security fixes that upstream lacks.md`; those must not go into a public bug.

## Fixed here, worth sending

- Extensions that use `webRequest.filterResponseData()`: responses hang or lose data: e3728f201fc7, dcd430bcc473, f6115b0e5f1f, 20b8f6533227, 0ab509b9d592, 38e4f3565c6d, 9c6a050ae17a.
- With `layout.css.system-ui.enabled` = false, content processes don't share the built-in style sheets, and a page can measure the preview of an autofill value with a font called `system-ui`: 46836b4a461d. Because of the latter, report it as a security bug.
- Holding PgUp or PgDn with smooth scrolling off shows blank areas: 02a6bbe31fb8 with 8f74a8732a69 (small and independent), 8747c78e5a9c with a6186379a43c (what bug 2039711 proposes), 501b68cf25b1 with f8bb9788a068, 5ef18d0ab238 and 089be27f55c5. See `Blank areas while scrolling with PgUp and PgDn.md`.
- `window.scrollBy()` fires two `scrollend` events for an instant scroll: 8becf822be0c with 6266e92b7078. `helper_scrollend_bubbles.html` even runs its checks twice because of that.
- The sidebar adds another listener for Escape each time `sidebar.revamp` is toggled, so two of upstream's tests fail when the whole directory runs: 4c2bc4dd5173.
- mozStorage loses an `interrupt()` that arrives while a statement waits for a lock (1 in 10 in a test, in spite of bug 2086718) or while a batch waits in its `BEGIN` (always): 1c7d65135ce3 with 6bea8a375fda.

## Not fixed here

More, not sorted by size: "Not security, but wrong" in the `All findings.md` of the [eighth audit](<Security audits/Eighth audit, fixes of 2026-01-23 to 2026-03-06/All findings.md>). The same section of the [fourth to seventh](<Security audits/Overview.md>) has more that are worth sending, but the fork has fixed most of those.

Small enough for a good first bug (skill `file-good-first-bug`):

- `MIDIAccess::FireConnectionEvent` (`dom/midi/MIDIAccess.cpp`): an output that is plugged in again never comes back into `outputs`. The check should be `!mOutputMap->Has(id)`, as it is for inputs.
- `browser-fullScreenAndPointerLock.js`: `cleanupDomFullscreen` passes a new arrow function to `removeEventListener`, so each time a page enters fullscreen, one more `popupshowing` listener stays on the popup notification panel.
- `browser_interactions_scrolling.js` (Places) writes `exactscrollingDistance` and `exactscrollingTime`, but `head.js` reads `exactScrollingDistance` and `exactScrollingTime`, so these checks never run.
- `browser_context_menu.js` (password manager): `assertContextMenuFill` passes a function to `Assert.ok`, which is always true, so nobody checks that the other fields stay unchanged.
- `TabContextMenu.moveTabsToNewGroup` (`tab-context-menu.mjs`): throws when all tabs of the window are pinned, because there is no `gBrowser.tabs[gBrowser.pinnedTabCount]`.
- `deleteChat` (`firefoxview/chats.mjs`): passes the result of `lazy.log.error(…)` to `catch` instead of a function, so each deletion logs an error and a real failure stays unhandled.
- Send Tab with several selected tabs (`browser-sync.js`): `_appendSendTabDeviceList` sends `currentURI.spec` of each tab without `BrowserUtils.getShareableURL`, so also about: pages and Reader View's own URLs. And when the tab under the pointer can't be shared but another selected one can, `populateSendTabToDevicesMenu` returns before it removes the old items, so the submenu is empty or sends the tabs of the previous right-click.
- `ContentSearchParent.getSuggestions`: checks for `null` only after it has used `suggestions`, so a cancelled request throws a TypeError.
- `OpenedConnection.interrupt()` (`Sqlite.sys.mjs`): its comment says that the statement fails with NS_ERROR_ABORT and that only read-only connections allow it. In fact `execute()` resolves with the rows so far, and any connection allows it.
- `gfxFcPlatformFontList::UpdateSystemFontOptions` sets the order of the subpixels and then resets it with `ClearSystemFontOptions`, so the parent process never has one. Moving one line is enough.

In mozStorage, found by reading, not tested:

- `interrupt()` doesn't end `WaitForUnlockNotify`, which waits for another connection of the same shared cache, as `Sqlite.sys.mjs` opens them by default.
- `Sqlite.sys.mjs` resolves interrupted statements like finished ones, so `executeTransaction` takes an interrupted `COMMIT` for a success and leaves the transaction open. A `COMMIT` only waits for a lock without WAL.
- `AsyncExecuteStatements::executeStatement` runs a statement again after SQLITE_BUSY even if it has returned rows. An `INSERT … RETURNING` whose commit has to wait, which also takes a database without WAL, may return its rows twice.

Larger:

- `IPPProxyManager.#scheduleUsageCheck` (VPN): once the reset time of the quota is in the past, for example because the clock of the computer is ahead, it asks the server for the quota again and again without a pause. Since 2027-01-01 this keeps `browser_IPPProxyManager.js` and `browser_ipprotection_toolbar.js` from ending, and the former used 27 GB; upstream has disabled both (bug 2113038).
- `AudioEncoder.flush()` fails for Opus with `usedtx` if the input ends in silence: `FFmpegDataEncoder::DrainWithModernAPIs` takes a packet that isn't returned for an error, `EncodeWithModernAPIs` skips it.

In media, found by reading, not tested:

- `VideoSink::SetPlaying`: a video that is paused and played again while its last frame is shown never fires `ended`. Pausing drops the timer that ends it, and with an empty queue nothing sets it again. A change of `playbackRate` during the last frame doesn't move the timer either.
- `FFmpegAudioEncoder`: `flush()` keeps `mPacketizer`, whose clock has counted a whole packet for the last, partial one. So later chunks get timestamps that are a bit late, more with each flush, and a gap in the input is lost. When it resamples, each flush also loses what is left in the resampler, less than a millisecond.
- `AudioDecoder` for Vorbis first puts out an `AudioData` with 0 frames, whose `copyTo()` throws.
- `cubeb_jack`: both refill functions compare the result of an input-only stream with a `needed_frames` of 0, so such a stream reports an error in each period.

Without effect today:

- `AudioDecoderInputTrack::AppendTimeStretchedDataToSegment`: `memset` gets the number of samples instead of bytes. No chunk without data gets there, because gaps are filled with real zeros before.
- `WebRTCParent.checkRequestAllowed`: `!getForPrincipal(…).state == ALLOW` would also let a blocked speaker pass, but nothing blocks speakers.
- `MPRISServiceHandler.cpp`: `g_bus_get_callback` never releases the connection from `g_bus_get_finish`.
