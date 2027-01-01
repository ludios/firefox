# frontend-extensions-devtools

Tree: /home/at/tmp/secaudit6-src (e3174bbb2a0b). Scripts: /home/at/tmp/secaudit6/work/frontend-extensions-devtools/, each run as `timeout 120 python3 tN-….py` (Marionette on port 30710, local server `srv.py` on 30711, optimized browser; the profile is deleted at the end).

14 bugs (15 commits). No fix was found to be wrong. Six siblings with the same mistake: 1 to 4 reproduced, 5 and 6 only read. All six are in upstream main too; the fork hasn't changed the code in question (`git diff origin/main e3174bbb2a0b` over the files is empty apart from unrelated parts of LinkPreview.sys.mjs, WindowGlobalParent.cpp and RequestListContextMenu.js). None is in known.md, the fork's notes, or the earlier findings, except where said.

## 1. DevTools decodes images of the inspected site in the parent process, and the Application panel loads manifest icons with the system principal and the default container's cookies

**CONFIRMED**, reproduced (t1 network tooltip, t4 Application panel; the response preview and the Inspector tooltip read only). [WEB], user has DevTools open; all desktop. Severity: low-moderate: a bug in an image decoder or in SVG would run in the parent process instead of a content process, and for the manifest a container is crossed.

Original fixes: 2004308 (6e86fcdc2983, sec-moderate), 2033411 (d149ca13c0e9, sec-moderate). The fork's rule is that images of websites in the browser's own interface go through `moz-remote-image:`.

The toolbox document is `about:devtools-toolbox` / `chrome://devtools/...`, in the parent, with the system principal. Four places give it a site's image:

- a. Network panel, hovering the file name of an image request. devtools/client/netmonitor/src/components/request-list/RequestListContent.js, `onHover`, 262-270: `const src = formDataURI(mimeType, encoding, text); … await getImageDimensions(tooltip.doc, src); … setImageTooltip(tooltip, tooltip.doc, src, options);` (devtools/client/shared/widgets/tooltip/ImageTooltipHelper.js, `imgObj.src = imageUrl`, `img.src = encodeURI(imageUrl)`). These are the raw bytes of the response.
- b. Network panel, Response tab. devtools/client/netmonitor/src/components/previews/ImagePreview.js, `render`, 69: `src: formDataURI(mimeType, encoding, text),`. The user selects an image request and its Response tab.
- c. Inspector, hovering a URL in the rules view or an image in the markup. devtools/client/inspector/shared/tooltips-overlay.js, `#setImagePreviewTooltip`, 591-593: `if (imageUrl.startsWith("data:")) { // If the imageUrl already is a data-url, save ourselves a round-trip … getImageDimensions(doc, imageUrl)`. http(s) images are safe here, because the server re-encodes them on a canvas in the content process, but devtools/server/actors/inspector/utils.js, `imageToImageData`, 358-359 makes the same shortcut for `data:` images that need no resizing.
- d. Application panel, Manifest. devtools/client/application/src/components/manifest/ManifestIconItem.js, `render`, 79: `img({ … src …})` with the http(s) URL from the manifest; devtools/client/application/index.html allows it with `img-src http: https: data: chrome: resource:`.

Results:
- t1: for a PNG and an SVG, an `img` in `about:devtools-toolbox` (system principal, process type 0) had a `data:` URL with the original bytes (a marker in a PNG text chunk and in an SVG comment was still there) and had been decoded.
- t4: with the inspected tab in container 2, the icon request came from `chrome://devtools/content/application/index.html` (system principal, process 0) with `Cookie: who=default-container`, `Sec-Fetch-Site: none` and no Referer. The page's own requests had no cookie. So the site can link the container tab to the default container (a private tab wasn't tried), and the request passes checks that look at `Sec-Fetch-Site`.

Tried to refute: netmonitor's CSP (`img-src chrome: resource: data:`) allows `data:`; no other component re-encodes; image decoding for a document in the parent happens in the parent (only `moz-remote-image:` and `ChromeUtils.fetchDecodedImage` with a content browser move it). SVG as an image can't run scripts, so this is only about memory safety bugs in decoders, fonts and SVG layout.

Fix: give the `img` elements `FaviconUtils.getMozRemoteImageURL(src, …)` (add `moz-remote-image:` to the three CSPs and drop `http: https:` from the Application panel's), with the inspected document's origin attributes for the manifest icon; or let the manifest actor send the icon as a re-encoded PNG from the content process. In c, always ask the server, and drop the shortcut in `imageToImageData`.

Related: the fifth audit's weak lead that HtmlPreview.js has no `usercontextid`.

## 2. Icons of OpenSearch engines are downloaded, parsed and decoded in the parent process, and then shown there as the site's own bytes

**CONFIRMED**, reproduced (t2). [WEB] and the user adds the site's search engine (address bar or search bar, one or two clicks); all desktop. Severity: low-moderate (as 1, but stored: the icon is decoded again at each start).

Original fix: 2004308 (6e86fcdc2983).

Code: toolkit/components/search/SearchEngine.sys.mjs, `_downloadAndRescaleIcon`, 828-849: `let [byteArray, contentType] = await lazy.SearchUtils.fetchIcon(…)`, `lazy.SearchUtils.rescaleIcon(byteArray, contentType, 32)`, `lazy.SearchUtils.decodeSize(byteArray, contentType, 16)`, `let dataURL = "data:" + contentType + ";base64," + byteArray.toBase64();`. In SearchUtils.sys.mjs, `decodeSize` (635-674) uses `parser.parseFromString(svgString, contentType)` and `imageTools.decodeImageFromArrayBuffer(…)`; `rescaleIcon` (690-710) decodes too.

Path: page with `<link rel=search>` → user adds the engine → `OpenSearchEngine` constructor (72, the page's favicon) and its parser of `<Image>` (270) → `_setIcon` → `_downloadAndRescaleIcon`. Afterwards the data URL is used as an image in browser.xhtml (search mode switcher, one-off buttons, results) and in about:preferences.

Result: `decodeSize` ran in process type 0 on the site's SVG and `rescaleIcon` on a PNG of 60 KB; then `--icon-url` in browser.xhtml was `url(data:image/svg+xml;base64,…)` with the site's original SVG, marker included.

Known so far only as a weak lead that was put aside because it "needs a way to decode bytes in a web process; not small" (~/tmp/secvar-2026-12-25/fixes/fe.md:28). 2004308 had already shown the way, in browser/components/taskbartabs/TaskbarTabsUtils.sys.mjs, `_remoteDecodeImageFromURI`.

Fix: after `fetchIcon`, load the data URL with `ChromeUtils.fetchDecodedImage` through `moz-remote-image:`, take the size from the result, and store only the PNG encoded from it (for SVG too). That replaces `decodeSize` and `rescaleIcon`. Icons already stored by OpenSearch engines need the same once, at load.

## 3. The selection menu of a page in the background opens over another site's tab

**CONFIRMED**, reproduced (t5). [WEB], one drag or double click on the page; all desktop. Severity: low (csectype-spoof, as 2033234).

Original fix: 2033234 (a91851cbc2da, pickers only for the active page), also 1962625 (64df09b1aa26).

Code: browser/components/genai/GenAI.sys.mjs, `handleShortcutsMessage`, 1495-1513 and 1553-1650. It checks that the browser is in a `.browserStack`, the kind of page, and prefs, then `shortcutPanel.openPopupAtScreenRect(…)`. Nothing checks that `browser` is the selected one. The `TabSelect` listener (1067) hides only a menu that is open already, and the panel (`selection-shortcut-action-panel` in browser/base/content/main-popupset.inc.xhtml, 253) is neither `tabspecific` nor `locationspecific`.

Path: GenAIChild.sys.mjs, `mouseup` → `this.contentWindow.setTimeout(…, lazy.shortcutsDebounce)` (200 ms, line 382) → `showShortcuts` → "GenAI:ShowShortcuts". In its own `mouseup` listener the page selects any text and calls `open("https://bank…", "_blank")`; the timer fires in the background tab.

Result: `TabSelect` at 1186 ms, then "menu shown" while the selected tab was the other site and the asking page's `isActive` was false. The menu held "Copy selected text" and "Search Google for “text that evil.…”" with the page's text. With a chatbot configured it also offers to send that text as a prompt. The prefs that matter are on in this build (`browser.highlightToSearch.featureGate` is on for Nightly versions, which 164.0a1 is).

Known so far as a weak lead (~/tmp/secvar-2026-12-25/findings/2-frontend.md:174: "doesn't check that the browser is the selected tab"), there for a compromised process; an ordinary page can do it.

Fix: in the "GenAI:ShowShortcuts" case, return unless `browser.browsingContext.canOpenModalPicker` (what InputPickerParentCommon uses) and `window.gBrowser.selectedBrowser == browser`; add `tabspecific="true"` to the panel.

## 4. The link preview card opens over another site's tab

**CONFIRMED**, reproduced (t6, with `LinkPreviewChild.fetchHTML` replaced by one that answers after 600 ms, because the real one only takes https). [WEB], the user holds the mouse button on a link for a second; all desktop. Severity: low (spoof).

Original fix: 2033234; same mistake as 3, in the next file.

Code: browser/components/genai/LinkPreview.sys.mjs, `renderLinkPreviewPanel`: `const pageData = await actor.fetchPageData(url);` (waits for the linked site's server), then a check of the URL and the container only, then `panel.openPopupNearMouse();` (1202). No check that the tab is still the selected one, no `TabSelect` listener, and the panel made in `initOrResetPreviewPanel` is not `tabspecific`.

Path: long press → `_onPressEvent` timer of 1000 ms → `renderLinkPreviewPanel` → fetch. The page's `mousedown` handler opens the other site after 1200 ms (the press counts as the gesture) while the linked server, also the attacker's, delays its answer.

Result: fetch at 3043 ms with the evil page selected, `TabSelect` at 3253, "card shown; selected tab http://127.0.0.1:30711/bank" at 3681, with "Title that evil.test chose / Text that evil.test chose". The card names its host ("evil.test"), which limits the harm. Clicking it opens the attacker's page.

Fix: remember `win.gBrowser.selectedBrowser` before the fetch and return if it, or its `currentURI`, has changed afterwards; set `tabspecific` and `locationspecific` on the panel. `panel.previewUrl` then has to be cleared too: otherwise the next preview of the same link takes the shortcut at the top of the function and opens an empty panel.

## 5. `navigator.share()` of a page in the background opens Windows' share window over the page in front

**CONFIRMED** by reading; not run (Windows). [WEB], one click; Windows only. Severity: low (as 2033234).

Original fix: 2033234.

Code: dom/ipc/WindowGlobalParent.cpp, `RecvShare`, 1033-1069: no check before `sharePicker->Share(…)`. widget/windows/nsSharePicker.cpp keeps `mOpenerWindow` but never uses it; widget/windows/WindowsUIUtils.cpp, `RequestShare`, 796: `HWND hwnd = GetForegroundWindow();`, so the share window is attached to whatever is in front, even another program. The child's `Navigator::Share` (dom/base/Navigator.cpp, 1452) checks that the document is fully active, the permissions policy and `ConsumeTransientUserGestureActivation()`; a background tab is fully active, and the gesture lasts about 5 s.

Path: click on `<a target=_blank href="https://bank…">` (a link doesn't consume the gesture, `window.open` would) → the page's click handler calls `navigator.share({title, text, url})` from a timer 500 ms later → the system's share window with the page's title, text and link over the bank's tab. `dom.webshare.enabled` is `@IS_NIGHTLY_BUILD@` on Windows, so on in this fork.

Tried to refute: the pref is off elsewhere; Android has its own share picker (not checked). A compromised process needs no gesture.

Fix: in `RecvShare`, `if (!BrowsingContext()->CanOpenModalPicker()) { aResolver(NS_ERROR_DOM_NOT_ALLOWED_ERR); return IPC_OK(); }`, and give `RequestShare` the HWND of the opener's window.

## 6. The Picture of the Day wallpaper is decoded in the parent process

**CONFIRMED** by reading. Who: the image host behind Mozilla's Merino service (the pictures are user uploads to Wikimedia), and a user who has the widget (off by default, offered by region) and clicks "Set wallpaper"; desktop. Severity: low.

Original fix: 2023817 (ee6d0c5d7185) moved the same calculation for uploaded wallpapers from the parent to about:newtab. A later feature brought it back (738276a7de86, bug 2050973); 701b5a87c7eb (bug 2054203) then made it work outside of macOS.

Code: browser/extensions/newtab/lib/Widgets/PictureOfTheDayFeed.sys.mjs, `setWallpaper`, 304-318: `const response = await this.fetchImage(imageUrl); … theme = await lazy.calculateTheme(win, blob);`; browser/extensions/newtab/lib/Wallpapers/WallpaperThemeUtils.mjs, 33: `const bitmap = await win.createImageBitmap(blob);`. `win` is the browser window, a parent-process document.

Fix: let about:newtab calculate the theme, as uploads do (the widget there already shows the picture, decoded in the privileged content process), and send it with WIDGETS_PICTURE_SET_WALLPAPER; or decode the blob with `ChromeUtils.fetchDecodedImage` through `moz-remote-image:`.

## Weak leads

Popups:
- [CP] dom/ipc/BrowserParent.cpp `RecvShowTooltip` and `RecvSetLinkStatus`, browser/base/content/browser.js `XULBrowserWindow.showTooltip` (its `_browser` is unused): only the child (`ChromeTooltipListener::sTooltipCallback`) checks `IsActive()`. A background process can show a text tooltip anywhere on the screen, also over the address bar, and a link status over another tab.
- [CP] browser/actors/ContextMenuParent.sys.mjs `#openContextMenu` and "PictureInPicture:OpenToggleContextMenu" open menus for a background page (only `isCurrentGlobal` is checked).
- [CP] browser/actors/DOMFullscreenParent.sys.mjs "DOMFullscreen:UpdateKeyboardLock" → `WindowGlobalParent::UpdateFullscreenKeyboardLockStatus` doesn't check that the sender is the page in fullscreen; any frame or tab of the window can switch the lock on or off for it (a warning is shown).
- a91851cbc2da took the comparison with `selectedBrowser` out of `InputPickerParentCommon.showPicker`; nsBaseColorPicker, nsBaseFilePicker and nsBaseClipboard::RequestUserConfirmation never had it. During an asynchronous tab switch the old page is still "active" although the new tab is selected. t3 tried pickers around that moment and never got one to stay open over the new tab. AutoCompleteParent and SelectParent have the check.

Images in the parent:
- browser/components/taskbartabs/TaskbarTabsChrome.sys.mjs `updateCornerIcon` (`favicon.src = icon`, Windows) still shows a site's raw icon, next to what 2004308 fixed; also AutoTabGroupingSuggestions `_faviconUrl`. Both were listed in finding 10 of ~/tmp/secvar-2026-12-25 and are unchanged.
- [CP] browser/components/reportbrokensite/ReportBrokenSite.sys.mjs `generatePreviewMarkup`: any string from the child that starts with `data:image/` becomes an `<img>` in the parent when the user opens the preview.
- about:debugging shows tab icons as `data:` URLs (not looked at closely).

Secrets:
- FormAutofillUtils.verifyUserOSAuth and FormAutofillPreferences.openEditCreditCardDialog show card numbers without any prompt when OS authentication is off or unsupported (Linux), even with a primary password. 2027572 fixed this for logins; cards aren't documented as covered by the primary password. Needs someone at the computer.

SQL and HTML:
- PlacesUtils.sys.mjs `promiseKeywordsCache` and PlacesSyncUtils `removeTombstones` / `removeUndeletedTombstones` build `IN (…)` with `JSON.stringify` instead of bound parameters. A keyword with a double quote ends the literal, but it needs a stored URL that doesn't parse; GUIDs are validated before.
- devtools/client/shared/widgets/tooltip/inactive-css-tooltip-helper.js `getTemplate` puts `msgId`, `property` and `display` from the server into `template.innerHTML` unescaped; [CP] only, and sanitized plus CSP.

Native ML and Safe Browsing (crash or failure only):
- SpeechRecognitionParent.cpp `InitializeParakeetContext` reads `mRecognitionThread` on that thread while `ActorDestroy` clears it on the main thread: null dereference in the inference utility process.
- `LlamaBackend::Reinitialize` uses the untruncated length from `llama_model_meta_val_str` in `mModelGeneralName.SetLength(numWritten)`: uninitialized bytes in an error message for model names over 256 bytes. `LlamaBackend::CreateContext(nPromptTokens + seqLen)` can overflow int32 (fails).
- dom/onnx/InferenceSession.cpp `Run` passes the count of names, not of values; only reached by trusted script.
- nsUrlClassifierPrefixSet::LoadPrefixes `indexSize * sizeof(uint32_t)` can overflow; needs a file changed by hand.

Other:
- DevTools `openContentLink` takes the selected tab's principal, not the inspected one's, when that tab has a toolbox (upstream knows: bug 1467945).

## Table

| Bug | What | Verdict |
|---|---|---|
| 1962625 | address bar spoof with the autocomplete popup | fix complete; variant: see 3, 4. Every panel with `tabspecific`/`locationspecific` and every `openPopup` of a panel that a page can cause was listed; form validation, select, date, clipboard, translation and permission popups read |
| 2004308 | taskbar tab icons decoded in the parent | fix complete (diff and current code read); variant: see 1, 2 |
| 2015559 | executeScript in moz-extension pages | complete, no variants found. WebExtensionContentScript matching, `handleActivateScripts`, `handleActorExecute`, activeTab read; not run |
| 2023817 | wallpaper theme calculated in the parent | complete for uploads; variant: see 6 |
| 2024294 (2 commits) | dangerouslySetInnerHTML in the Debugger | complete, none left in devtools, browser, toolkit. Remaining `innerHTML`/`parseFromString`/`setHTML` in devtools/client, browser/components and shipped extensions looked through: no finding, one weak lead |
| 2024445 | LlamaRunner metadata callback UAF | fix complete; code removed since (72a25fd1f386). Its replacement (LlamaBackend, TextGeneration*, TextGenerator, HWInference child, part of the parent) read, no variants found, weak leads |
| 2030110 | concurrent LlamaRunner generation | as 2024445 |
| 2041340 | LlamaGenerateTask::IsActive | as 2024445 |
| 2027333 | Rice decoder parameters | complete, no variants found. Rice decoder, ProtocolParser V2/V4/V5, HashStore, LookupCacheV4, prefix sets, V5 cache read; no fuzzing |
| 2027572 | primary password when OS authentication is off | complete, all callers of `requestReauth` read; weak lead for cards. Backup and sync pairing not examined |
| 2032622 | fullscreen keyboard lock pref | complete; weak lead |
| 2033234 | pickers only in the active tab | complete apart from a gap that I couldn't use; variant: see 3, 4, 5 |
| 2033411 | og:image through moz-remote-image | complete; all callers of `getMozRemoteImageURL` checked; variant: see 1 |
| 2039657 | China repack code removed | not security. Leftovers looked for: nothing loads content from the old hosts |

## Not examined

Nothing was run on Windows, macOS or Android. Android's icons, share picker and prompts; extension popups (`action.openPopup`) in depth; the speech model's download prompt; FedCM and digital credentials (off by default); private browsing in 1d; access to cookies and logins through DevTools or extensions as a "secret without re-authentication".
