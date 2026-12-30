# Upstream bugs to report

Found while reviewing and testing the fork. As of 2026-12-29, nothing here has been reported, and `origin/main` at 1ca1cf980a44 still had the ones under "Not fixed here". Don't file anything without the user's approval. Security problems: see `Security fixes that upstream lacks.md`; those must not go into a public bug.

## Fixed here, worth sending

- Extensions that use `webRequest.filterResponseData()`: responses hang or lose data: 15d0257fc00a, 06552a06d356, 231c07c24391, ae5888a73bcf, af9be21881fe, cbae66aacb20, 6459d43b7a9a.
- With `layout.css.system-ui.enabled` = false, content processes don't share the built-in style sheets, and a page can measure the preview of an autofill value with a font called `system-ui`: e9c044d59670. Because of the latter, report it as a security bug.
- Holding PgUp or PgDn with smooth scrolling off shows blank areas: 640dca5ec675 with fa3145db5d2e (small and independent), e683f114c9b1 with cb49eec9d58b (what bug 2039711 proposes), 4033092d0761 with 0a20cc06c6f8, 80d18d2e3980 and 2d14b6189b87. See `Blank areas while scrolling with PgUp and PgDn.md`.
- `window.scrollBy()` fires two `scrollend` events for an instant scroll: 168096b6263e with fee52610b5fa. `helper_scrollend_bubbles.html` even runs its checks twice because of that.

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
