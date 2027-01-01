# frontend-extensions-devtools

Line numbers are for `/home/at/tmp/secaudit7-src`. Finding 1 was reproduced with `/home/at/tmp/secaudit7/ff/firefox`. The BiDi claim was tested too; all else is from reading.

## Findings

### 1. "Allow pop-ups for SITE" gives the permission to another site if the tab navigates while the menu is open

- Rating: CONFIRMED by test.
- Who: [WEB]: the page itself, or a page that opened it. All desktop platforms.
- Severity guess: low. It needs a click on a menu that the user has opened, and the page must navigate in between. The effect lasts: the wrong site may open pop-ups and third-party redirects until the user removes the permission.
- Original fix: bug 2025170, f30c6b61f356: the same menu opened the wrong pop-up, because the list had changed since the menu was shown. That fix is complete for the pop-up items, which now carry their browser and inner window. The first item of the same menu was left out.
- Variant: `browser/modules/PopupAndRedirectBlockerObserver.sys.mjs`. `onPopupShowing` (156) writes the host of the current page into the label `popups-infobar-allow2`. `toggleAllowPopupsForSite` (380) uses whatever page is there at the click:

  ```js
    Services.perms.addFromPrincipal(
      gBrowser.contentPrincipal,
      "popup",
      Services.perms.ALLOW_ACTION
    );
  ```

  It then unblocks all blocked pop-ups of the new page as well.
- Path: a page of a site that the user trusts has a pop-up blocked. The user opens the options menu of the notification bar. Whoever can navigate the tab does so; an attacker who opened the trusted site with `window.open` can. The bar goes away, but the menu stays open with the old label. The user chooses "Allow pop-ups and third-party redirects for site.example.com", and the new site gets the permission.
- Test: `cd /home/at/tmp/secaudit7/work/frontend-platform && nice -n 10 timeout 90 python3 popup-menu.py` (ports 31200 and 31201). After the click: `http://site.example.com:31201 popup permission 0`, `http://other.example.org:31201 popup permission 1`. In the test the page navigates itself; I didn't test the opener.
- Refuted? I expected the menu to close with the bar; it doesn't.
- Siblings: the permission panel has the same pattern (`SitePermissionPanel.sys.mjs` 868 and 988 take the principal at the click), but it closes on navigation (tested with `permission-panel.py`). The trust panel redraws itself for the new page (read). The VPN's and the translations panel: not examined.
- Upstream `origin/main` has the same file.
- Fix: add `locationspecific="true"` to `<menupopup id="blockedPopupOptions">` in `browser/base/content/main-popupset.inc.xhtml`, which closes it when the document changes. Not tested. Or keep the principal from `onPopupShowing` on the menu item and use that.

## Weak leads

- [CP] `MessageHandlerFrameChild:messageHandlerEvent` lets a content process send any event, with any content, to a WebDriver BiDi client. By design, and only while one is connected.
- `FormAutofillParent.#FIELDS_FILLED_WHEN_SAME_ORIGIN` (1534) lists the card number and security code, but not the passport number, which is now stored too. So a passport number is also filled into the top-level page when the user chose it in a frame of another origin. Passport autofill is off by default (`extensions.formautofill.passports.supported` is "off").
- `LookupURIWithoutProxy` reads `mWorkerProxy` and `gDbBackgroundThread` on the worker thread while `Shutdown()` clears them on the main thread. `gShuttingDownThread` is set long before, so it is practically unreachable.
- `editor.js` 3298, `addContentMarker`, assigns `marker.innerHTML = content`; it has no caller left in devtools/client, so it can be removed.
- Known before, still there: `LoadPrefixes` multiplies a size from a local file without an overflow check; `inactive-css-tooltip-helper.js` `getTemplate`; U+FF02 in "Copy as cURL (Windows)", if curl.exe converts its arguments to the ANSI code page.

## All bugs

| Bug | What it was | Result |
|---|---|---|
| 2025170 | blocked pop-up menu opened another pop-up than the one shown | variant: see 1; read and tested |
| 2021695 | "Copy as Fetch" didn't quote page data | complete, no variants found; read the fetch, cURL and PowerShell generators |
| 2023753 | file names became markup in the debugger's Quick Open | complete, no variants found; listed every HTML sink in devtools, browser, toolkit, services and remote |
| 2022419 | FormAutofill messages that only tests need | complete, no variants found; listed the messages of all registered actors |
| 2022421 | the password sidebar's view model skipped re-authentication | complete, no variants found; as above |
| 1963301 | autofill without a real user event | complete; the original check has since been replaced upstream by `IsFocusedByUser` (bug 2079227). Weak lead |
| 2024428 | extension API kept a borrowed string | complete, no variants found; checked all users of `SetKnownLive*` in dom and layout |
| 2027331 | URL classifier: iterator incremented twice, past the end of the host | complete; read the lookup caches, the prefix sets, the V4 and V5 parsers and most of `nsUrlClassifierDBService.cpp`. Not examined: the V2 parser, most of `HashStore.cpp`, the update functions of `Classifier.cpp`, and `ContentClassifier` |
| 2027332 | URL classifier: tables changed while another thread reads | complete; as above, weak lead |
| 2027762 | BiDi commands from content to the parent | complete, no variants found; tested with `bidi-forward.py`: commands for another tab are refused, in the parent or in the other tab's process |
| 2028663 | wrong error checks in `WinRegistry.cpp` | read only the diff; covered by earlier audits |
| 2029978 | WebDriver client without system access reached privileged pages | complete, no variants found; read the diff and the message handler. The Marionette driver: only searched for uses of `skipPrivilegeCheck` |
