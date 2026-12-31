# Upstream bugs to report

Found while reviewing and testing the fork. As of 2026-12-29, nothing here has been reported, and `origin/main` at 1ca1cf980a44 still had the ones under "Not fixed here". Don't file anything without the user's approval. Security problems: see `Security fixes that upstream lacks.md`; those must not go into a public bug.

## Fixed here, worth sending

- Extensions that use `webRequest.filterResponseData()`: responses hang or lose data: 8daa70d8577c, 46f7c16246d5, 19aab12d069d, e68c2702d84c, 8ed78b4d5472, a6d4aa1d6045, 733769c1a939.
- With `layout.css.system-ui.enabled` = false, content processes don't share the built-in style sheets, and a page can measure the preview of an autofill value with a font called `system-ui`: 3a93df761467. Because of the latter, report it as a security bug.
- Holding PgUp or PgDn with smooth scrolling off shows blank areas: 3ef99cf0d10c with 5f206b718cba (small and independent), 1d217eea0689 with ea264051e1a5 (what bug 2039711 proposes), 80cd3cb6d3fa with 6bcba61a4600, cef613960183 and 21b1546beae2. See `Blank areas while scrolling with PgUp and PgDn.md`.
- `window.scrollBy()` fires two `scrollend` events for an instant scroll: f14b0d270bf0 with 6d385c75075f. `helper_scrollend_bubbles.html` even runs its checks twice because of that.
- The sidebar adds another listener for Escape each time `sidebar.revamp` is toggled, so two of upstream's tests fail when the whole directory runs: 63b95a38690d.

## Not fixed here

Small enough for a good first bug (skill `file-good-first-bug`):

- `MIDIAccess::FireConnectionEvent` (`dom/midi/MIDIAccess.cpp`): an output that is plugged in again never comes back into `outputs`. The check should be `!mOutputMap->Has(id)`, as it is for inputs.
- `browser-fullScreenAndPointerLock.js`: `cleanupDomFullscreen` passes a new arrow function to `removeEventListener`, so each time a page enters fullscreen, one more `popupshowing` listener stays on the popup notification panel.
- `browser_interactions_scrolling.js` (Places) writes `exactscrollingDistance` and `exactscrollingTime`, but `head.js` reads `exactScrollingDistance` and `exactScrollingTime`, so these checks never run.
- `browser_context_menu.js` (password manager): `assertContextMenuFill` passes a function to `Assert.ok`, which is always true, so nobody checks that the other fields stay unchanged.
- `TabContextMenu.moveTabsToNewGroup` (`tab-context-menu.mjs`): throws when all tabs of the window are pinned, because there is no `gBrowser.tabs[gBrowser.pinnedTabCount]`.
- `deleteChat` (`firefoxview/chats.mjs`): passes the result of `lazy.log.error(…)` to `catch` instead of a function, so each deletion logs an error and a real failure stays unhandled.
- Send Tab with several selected tabs (`browser-sync.js`): `_appendSendTabDeviceList` sends `currentURI.spec` of each tab without `BrowserUtils.getShareableURL`, so also about: pages and Reader View's own URLs. And when the tab under the pointer can't be shared but another selected one can, `populateSendTabToDevicesMenu` returns before it removes the old items, so the submenu is empty or sends the tabs of the previous right-click.
- `ContentSearchParent.getSuggestions`: checks for `null` only after it has used `suggestions`, so a cancelled request throws a TypeError.

Without effect today:

- `AudioDecoderInputTrack::AppendTimeStretchedDataToSegment`: `memset` gets the number of samples instead of bytes. No chunk without data gets there, because gaps are filled with real zeros before.
- `WebRTCParent.checkRequestAllowed`: `!getForPrincipal(…).state == ALLOW` would also let a blocked speaker pass, but nothing blocks speakers.
- `MPRISServiceHandler.cpp`: `g_bus_get_callback` never releases the connection from `g_bus_get_finish`.
