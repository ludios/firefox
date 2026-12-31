# frontend-extensions

HEAD is d126de8347ce. All 46 commits of the group are landed (the last action for each bug is a landing, not a backout). None of the fork's own commits weakens one of these fixes; the ones that touch neighbouring code are 5b1c35b17983 (ConduitsParent), aae69a559178, bf48a1ff645b, ece1f8c75937 and 2e1b9a997130 (session store), 544fab1eeda4, 126c9f370bbe and the context-menu commits.

Reproductions: `/tmp/secvar/work/frontend-extensions/t1.py` to `t8.py`, run as `timeout 100 python3 tN.py ~/tmp/ffperf/bin/b9/firefox` (headless 164.0a1 build of the fork over Marionette, temporary profile). "Compromised process" is simulated by a frame script (t8: a system sandbox in the iframe) that runs in the page's own web content process and sends actor messages; nothing in the parent is changed unless it is said below.

## Findings

### 1. A web content process can take every saved card and address by "selecting" an autofill entry itself

- Rating: CONFIRMED (reproduced, t3.py). Severity guess: high. From a compromised web process, with no click, no form and no prompt in the default configuration.
- Original fixes: bug 2084535 (f955bc15642b) and bug 2068223 (d04445b3b8c5) limit which card fields go to which frame; bug 2100317 (c19366f75139) stops trusting images in the child's popup results. They leave the choice itself with the child.
- Variant: `toolkit/actors/AutoCompleteParent.sys.mjs`, `receiveMessage`, "AutoComplete:MaybeOpenPopup" / "AutoComplete:SetSelectedIndex" (728) / "AutoComplete:SelectEntry" (721), then `selectAutoCompleteEntry` (1030): `const parsedComment = JSON.parse(result.comment || "{}"); ... const { fillMessageName, fillMessageData } = entry;` (1071). `result.comment` was written by the child. `toolkit/components/formautofill/FormAutofillParent.sys.mjs`, `onAutoCompleteEntrySelected` (1362): `case "FormAutofill:FillForm": { this.autofillFields(data.focusElementId, data.profile);` (1379).
- Path: the process sends "FormAutofill:OnFieldsDetected" with invented field details, then "AutoComplete:StartSearch", which returns all addresses in the clear and all cards with a masked number and the ciphertext. It opens a popup with one result whose comment names "FormAutofill:FillForm" and the card record, and sends "AutoComplete:SelectEntry". `autofillFields` (1590) calls `prepareFillingProfile` in `shared/FormAutofillSection.sys.mjs`, which decrypts `CreditCardRecord.SECRET_FIELDS` (number, and the security code if it is stored) of the record that the child supplied, and "FormAutofill:FillFields" sends the result back.
- Result: on a page without a form, the script got the address, email and phone number, then `4111111111111111`, name and expiry.
- Refutation tried: `FORM_AUTOFILL_MESSAGES` refuses "GetRecords" from content, but StartSearch gives the same data. The lookup by section field name (2084535) uses the child's own field details. The reauthentication prompt depends on `extensions.formautofill.creditCards.os-auth.locked.enabled`, which is false by default, and isn't available on Linux; the test saw `reauth=false`. The one thing stubbed in the test is OSKeyStore's encrypt and decrypt (base64), because the headless profile has no keyring. A primary password or an enabled OS prompt does stop the card part, not the addresses.
- Same root cause, other providers reached through `fillMessageName`: "PasswordManager:HandleImportable" (starts an import), "PasswordManager:generateRelayUsername"; "SmartFormFill:Start" shows a review dialog. `LoginManagerParent`'s comment on `#findRemovableLogin` already treats `fillMessageData` as forged input.
- Fix: keep the records that the parent offered in the parent, send only a guid and display text, and fill only a guid that was offered for this popup. Accept "SelectEntry" only if the parent has just seen the choice: a click on the row, or Enter/Tab passing through the parent. Don't send all addresses in the clear to the child before a choice.

### 2. A web page's process can put another site's address in the URL bar with an HTTP-auth prompt and receive the password

- Rating: CONFIRMED (reproduced, t1.py; screenshot `a.png` beside it). Severity guess: moderate to high, a full address bar spoof with credential entry, from a compromised web process.
- Original fixes: bug 2038777 (f9fb5793814a, 786675946ce7) on which tab a prompt belongs to; same class as 2090796 and 2100317 (trusting what the child sends).
- Variant: `browser/actors/PromptParent.sys.mjs`, `receiveMessage`, "Prompt:Open" (131): `return this.openPromptWithTabDialogBox(message.data);` after a check of `isActiveInTab` only. Then (about 243-260) `if (args.isTopLevelCrossDomainAuth && targetTab) { ... browser.currentAuthPromptURI = args.channel.URI; ... win.gURLBar.setURI(); ... win.gBrowser.setTabLabelForAuthPrompts(...)`.
- Path: the process sends "Prompt:Open" with `isTopLevelCrossDomainAuth: true`, a `channel` that is any serializable object with a `URI` (a principal works), `authOrigin` and `promptPrincipal`. From a page on 127.0.0.1 the URL bar showed `bank.example` as valid, the tab label and dialog title said `bank.example`, the page was hidden, and the typed user name and password were returned to the page's process.
- Refutation tried: `Prompter.sys.mjs` in the child never sends a channel; real auth prompts are opened in the parent, which calls `receiveMessage` on the actor directly. So nothing needs these fields over IPC, but nothing removes them either. `privacy.authPromptSpoofingProtection` doesn't stop it.
- Also: `promptPrincipal` from the child sets the dialog title (including that of a system prompt) and the origin of the "allow this site to focus its tab" permission.
- Fix: let the parent's own caller use `openPromptWithTabDialogBox` directly. In "Prompt:Open", delete `channel`, `authOrigin`, `isTopLevelCrossDomainAuth`, `isInsecureAuth` and `headerIconCSSValue`, and set `promptPrincipal = this.manager.documentPrincipal`.

### 3. A cross-origin iframe can use the top site's stored camera permission although the camera wasn't delegated to it

- Rating: CONFIRMED (parent side reproduced, t8.py; the last step, the capture, read only). Severity guess: moderate to high, silent camera access from the compromised process of e.g. an ad frame, on sites where the user chose "remember".
- Original fix: bug 2088329 (76cb34096da9): `allow="camera *"` in SVG and XHTML documents didn't count as unsafe delegation, so the frame got the top site's permission without a prompt that names both.
- Variant: `browser/actors/WebRTCParent.sys.mjs`, "webrtc:Request" (95-105): the principal is always the top one, `data.origin = this.manager.topWindowContext.documentPrincipal.origin;`. `checkRequestAllowed` (354): `if (!aRequest.secure) return false; ... let limited = aRequest.secondOrigin;` (404) and `isAllowed` grants if the top principal has camera ALLOW and `!limited`. `secure`, `secondOrigin` and the device list come from the child, and whether the camera is delegated at all is checked only in the child.
- Path: the iframe's process sends "webrtc:Request" without `secondOrigin`. The parent adds `MediaManagerVideo` for the top principal and answers "webrtc:Allow". `HasCameraPermission` in `dom/media/systemservices/CamerasParent.cpp` (1236) goes from the frame's window id to the top window's principal, finds `MediaManagerVideo`, and `RecvAllocateCapture` allows the capture.
- Result: with 127.0.0.1 as top page with stored camera permission and an `evil.test` iframe without `allow`, the message with `secondOrigin` gave a prompt; the same message without it gave "webrtc:Allow", `MediaManagerVideo` = 1 for the top origin, and no prompt.
- Refutation tried: `CamerasParent` checks that the window belongs to the sending process, which it does. The parent computes `isThirdPartyOrigin` two lines earlier, but only for telemetry. The sharing indicator is driven by "webrtc:UpdateIndicators" from the same process.
- Fix: in the parent, if `isThirdPartyOrigin`, treat the request as limited unless the parent's own container policy for the frame (`CanonicalBrowsingContext::GetContainerPermissionsPolicy`) delegates the feature to that origin. `ContentParent::RecvSetContainerPermissionsPolicy` first needs a check that the sender embeds the frame (see weak leads). Take `secure` from the parent's principals. The same check belongs in `HasCameraPermission`.

### 4. Any web process can read, change and delete content preferences of all sites, also those of private windows

- Rating: CONFIRMED (reproduced, t5.py). Severity guess: moderate: cross-site data, local paths, and traces of private browsing.
- Original fixes in the group: none exactly; same class as 2088065 (a0b04574b7d8, a method exposed to a process that doesn't need it) and 2101783 (private data in shared state).
- Variant: `toolkit/components/contentprefs/ContentPrefServiceParent.sys.mjs`, `receiveMessage`, "ContentPrefs:FunctionCall" (76), which allows everything in `_methodsCallableFromChild` (`ContentPrefUtils.sys.mjs` 38-53: `getByName`, `getByDomainAndName`, `set`, `removeAllDomains`, ...) with the child's domain, name and context. The actor is a JSProcessActor with `safeForUntrustedWebProcess`.
- Path and result: from `evil.test`, `getByName` returned the zoom entry of `bank.test` and its `browser.upload.lastDir` with a local path; with `{usePrivateBrowsing: true}` it returned the entry of a site that was open only in a private window. "ContentPrefs:AddObserverForName" (45) reports later changes of all sites.
- Refutation tried: looked for a check of the process's remote type or of the domain; there is none, and the context is rebuilt from the child's flag.
- Fix: allow content only the few names it uses (upload directory, spellcheck language), only for the domain of a principal that the process may have, and derive private browsing from the parent. Remove the `remove*`, `*Global` and `getByName` methods from the list.

### 5. A web process can show its own article in reader view under another site's address

- Rating: CONFIRMED (reproduced, t2.py; screenshot `b.png`). Severity guess: moderate: spoofing plus a history oracle.
- Original fixes: same class as 2090796 (c6ff22ed4075) and 2057691 (da6faab560f7).
- Variant: `browser/actors/AboutReaderParent.sys.mjs`: "RedirectTo" (134) `gCachedArticles.set(message.data.newURL, message.data.article);`, "Reader:EnterReaderMode" (84) `gCachedArticles.set(message.data.url, message.data);`, "Reader:FaviconRequest" (98) `getFaviconForPage(uri, ...)` for any URL, "Reader:GetCachedArticle" (93) returns and deletes the article of any URL.
- Path: the process stores an article under `http://bank.test/news` and navigates to `about:reader?url=<that>`. That load is allowed and happens in bank.test's process, whose reader asks for the cached article and gets the planted one. The URL bar and the domain line showed bank.test with the planted title, text and link.
- Second effect: "Reader:FaviconRequest" returned an icon for visited pages and null for others, for any URL.
- Refutation tried: the article's HTML is sanitized before it is shown, so this is spoofing and not script in bank.test. No handler compares the URL with the sender.
- Fix: for "Reader:EnterReaderMode", require the URL to be `this.manager.documentURI`; for the others, require an about:reader document and compare with `ReaderMode.getOriginalUrl(documentURI)`; accept "RedirectTo" only from an about:reader document, and make the redirect target load its article again if it is of another origin.

### 6. The Windows installers delete files outside the install directory that `precomplete` names

- Rating: CONFIRMED by reading (not run, Windows only). Severity guess: low to moderate, the same as the original: arbitrary file deletion by the elevated installer if an unprivileged user can write to the install directory.
- Original fix: bug 2104208 (6efed21a654d): `OnInstallUninstall` deleted `$INSTDIR` + entry of `uninstall.log`, and entries with `..` are now dropped.
- Variant: `toolkit/mozapps/installer/windows/nsis/common.nsh`, `RemovePrecompleteEntries` (4453): it reads `$INSTDIR\precomplete`, and for a line `remove "PATH"` does `${If} ${FileExists} "$INSTDIR\$R6"` ... `Delete "$INSTDIR\$R6"`, or renames the file into the "tobedeleted" directory, which is then removed; for `rmdir "PATH/"` it does `RmDir "$INSTDIR\$R6"`. There is no check for `..`, and `/` is turned into `\` first.
- Callers: `browser/installer/windows/nsis/installer.nsi` (333), `stub.nsh` (730), `uninstaller.nsi` (684).
- This is the path that matters for Firefox: `installer.nsi` runs `RmDir /r "$INSTDIR\uninstall"` before `InstallStartCleanupCommon` calls the fixed macro, so there `uninstall.log` is normally gone already, while `precomplete` is always parsed.
- Refutation tried: the updater rejects the same file's entries with `..` (`get_valid_path` in `toolkit/mozapps/update/updater/updater.cpp`, 612), so the format never needs them. Program Files isn't writable for users; the precondition is a custom directory, as for the original bug.
- Related: `un.ParseUninstallLog` (4612) has neither the new filter nor the check for a leading `\` that the install version has, and also unregisters DLLs by absolute path from "DLLReg:" lines, but no Firefox script calls it.
- Fix: skip an entry that contains `..` (the same `WordFind` test) in `RemovePrecompleteEntries`, both variants.

### 7. The cookies API ignores restricted, quarantined and guarded domains

- Rating: CONFIRMED (reproduced, t4.py). Severity guess: moderate to low; needs an extension with "cookies" and access to all sites. Possibly known upstream as a design gap.
- Original fixes: bug 1840319 (23866aae85ae) and bug 2047767 (c6db388a79dc) replaced checks of host permissions alone by `canAccessDocument`; bug 2092345 (2011304d5dde) added guards to the Host header.
- Variant: `toolkit/components/extensions/parent/ext-cookies.js`: 190 `if (!extension.allowedOrigins.matches(uri)) {` (set, remove), 497 `if (!context.extension.allowedOrigins.matchesCookie(cookie)) {` (get, getAll), 552 (onChanged).
- Result: on a quarantined domain where `tabs.executeScript` was refused, `cookies.getAll` returned an HttpOnly session cookie, and `cookies.set` worked for `addons.mozilla.org` and `accounts.firefox.com`.
- Refutation tried: looked for a check in the schema or in `Services.cookies`; there is none. `allowedOrigins` doesn't include restricted domains, quarantine or guards.
- Fix: also require `extension.policy.canAccessURI(uri)` for the cookie's host (https and http form), in the three places.

### 8. `menus.onShown` gives an extension the page's data on quarantined and guarded sites

- Rating: CONFIRMED (reproduced, t4.py). Severity guess: low to moderate.
- Original fixes: 2047767 and 1840319, as above.
- Variant: `browser/components/extensions/parent/ext-menus.js`, `onShown` (1300-1305): `extension.tabManager.hasActiveTabPermission(nativeTab)) || (contextUrl && extension.allowedOrigins.matches(contextUrl));`
- Result: a right click on a quarantined page gave the extension the link URL with its token, the link text, the selection, the page URL and `targetElementId`, without the user touching the extension.
- Refutation tried: the comment there says that permissions are required before sensitive data is exposed; `canAccessURI` is what does this elsewhere.
- Fix: `extension.policy.canAccessURI(Services.io.newURI(contextUrl))` for the second condition, and the same for the frame with activeTab.

### 9. A page can replace other sites' icons in history and bookmarks

- Rating: CONFIRMED (reproduced, t2.py). Severity guess: low to moderate, spoofing that persists, from a compromised process.
- Original fix: bug 2057691 (da6faab560f7) hardened "Link:SetIcon" (sizes, decoding, schemes) but not the icon's own URL.
- Variant: `browser/actors/LinkHandlerParent.sys.mjs`, `setIconFromLink` (276): `.setFaviconForPage(this.manager.documentURI, Services.io.newURI(originalURL), iconURI, ...)`. `originalURL` and `canStoreIcon` come from the child, and Places stores an icon once per icon URL.
- Result: `evil.test` replaced the stored icon of `bank.test` (`/favicon.ico`) and `other.test` (`/icon.png`) for pages visited earlier.
- Refutation tried: a page may use a cross-origin icon URL, so a same-site check alone breaks CDN icons.
- Fix: if `originalURL` isn't same-site with `documentURI`, don't overwrite an existing icon for that URL. Take `canStoreIcon` as a hint only, and check private browsing in the parent.

### 10. Image data from a web process is still decoded in the parent if it is labelled as SVG

- Rating: CONFIRMED (t6.py; the last step was simulated). Severity guess: low to moderate: it reopens raster decoders in the parent to a compromised process.
- Original fixes: bug 2056460 (e93b7709d1a8) sniffs icon data, but only in Places; bug 2057691 made the child send decoded pixels ("The content process should send decoded images for all schemes except for trusted schemes and SVGs").
- Variant: `browser/actors/LinkHandlerParent.sys.mjs` (250-260) lets every URL through that starts with `SVG_DATA_URI_PREFIX`, without looking at the bytes, and `gBrowser.setIcon` keeps it in `browser.mIconURL`. The image loader sniffs content before it believes the type.
- Path: tab strip icons go through moz-remote-image and are safe. The session store saves `mIconURL` as `image`; `RecentlyClosedTabsAndWindowsMenuUtils.sys.mjs` (537) uses `PlacesUIUtils.getImageURL(aClosedTab.image)`, and `getFaviconLinkForIcon` returns data: URLs unchanged.
- Result: a PNG labelled `image/svg+xml` was the `image` attribute of the closed tab's menu item; an `<img>` in the browser window with that URL decoded it as `image/png` in the parent (that stands in for opening the menu).
- Other users of the raw value: `PermissionUI.sys.mjs` `#resolveLogoUrl`, `TaskbarTabsChrome.sys.mjs` `updateCornerIcon`, `AutoTabGroupingSuggestions` `_faviconUrl`.
- Fix: in `LinkHandlerParent`, decode the base64 and refuse data that the image sniffer recognizes as a raster format; or let `getImageURL` return a moz-remote-image URL.

### 11. The PDF viewer's parent actor saves any URL with the system principal, and gives stored signatures to any page

- Rating: CONFIRMED by reading for saving, reproduced (t5.py) for signatures. Severity guess: low; saving always needs the file picker.
- Original fixes: class of 2090796.
- Variant: `toolkit/components/pdfjs/content/PdfJsParent.sys.mjs`, `_saveURL` (787): `const { blobUrl, originalUrl, filename, isModified } = aMsg.data; this.browser.documentGlobal.saveURL(blobUrl, originalUrl, ...` with the system principal, and no check of the scheme or of the sender. `_handleSignature` (430), "get" returns all stored signatures.
- Path: any web process can offer the user a "save" of file:, chrome: or an intranet URL with cookies. With `isModified` and a file: `originalUrl`, `getLocalSourceDirectory` in `contentAreaUtils.js` looks at a directory of the child's choice before any prompt; whether a UNC path there makes Windows connect isn't verified.
- Refutation tried: the actor's registration doesn't limit it to PDF documents, and the signature request worked from a normal web page.
- Fix: return early unless `this.manager.documentPrincipal` is the viewer's (`resource://pdf.js`); require `blob:` for `blobUrl`; take `originalUrl` from the actor's document.

### 12. Host header rewrites are still allowed to quarantined domains

- Rating: CONFIRMED by reading. Severity guess: low.
- Original fix: bug 2092345 (2011304d5dde) added `checkGuarded` beside `isRestrictedURI`.
- Variant: `toolkit/components/extensions/ExtensionDNR.sys.mjs`, `#checkHostHeader` (778), and `webrequest/WebRequest.sys.mjs`, `checkRestrictedHeaderValue` (221): host permission, restricted and guarded are checked, quarantined isn't.
- Refutation tried: `canAccessURI` checks all of them for the request's own URL, but not for the header's value.
- Fix: `policy.canAccessURI(uri)` in place of the separate checks.

### 13. Container isolation of extensions doesn't cover declarativeNetRequest and cookies

- Rating: CONFIRMED by reading, but `extensions.userContextIsolation.enabled` is off by default. Severity guess: low.
- `WebRequest.sys.mjs` (911), `ProxyChannelFilter.sys.mjs` (398) and `ext-tabs-base.js` (2604) check `canAccessContainer`; `ExtensionDNR.sys.mjs`, `ext-cookies.js` (303), `ext-contextualIdentities.js`, `ext-browsingData.js` (353) and `ext-contentScripts.js` (28) don't.
- Fix: check it in `getContainerForCookieStoreId`'s callers, or in one helper, and at the start of the DNR evaluation.

## Weak leads

- `ContentParent::RecvSetContainerPermissionsPolicy`: any process can set the container policy of a frame that it doesn't embed; `LNAPermissionRequest.cpp` (173) relies on that policy in the parent.
- `ext-tabs-base.js` `capture` (140): the blur of 1840319 depends on the top document only; quarantined or guarded cross-origin iframes are captured sharp.
- `ParentAPIManager.recvCreateProxyContext` (ExtensionParent.sys.mjs, 1122): `content_parent` contexts take extension id and principal from any content process; `allowedContexts` and function-level permissions are enforced only in the child.
- `ext-identity.js` `launchWebAuthFlowInParent`: URL and redirect URI are validated only in the extension's process.
- webRequest and DNR skip the initiator check if the loading principal is a null principal.
- `ClickHandlerParent`: `globalHistoryOptions` and `policyContainer` come from the child; `hasValidUserGestureActivation: true` always.
- `LinkHandlerParent` "Link:AddSearch": `engine.href` isn't checked in the parent (the user has to add the engine).
- `TaskbarTabs.moveTabIntoTaskbarTab` skips the parent-side manifest processing that the public `findOrCreateTaskbarTab` does, so `scope` and `name` are what the content process sent.
- `TaskbarTabsPin.sys.mjs` `kShortcutUrlAllowedChars` (2058806) allows `%`, and `createLinuxDesktopEntry` doesn't double it: `/a/%c` as start URL becomes the app's name when the entry is launched. Argument injection through this was tried with `gio launch` (t7.py) and failed; wrong URL only, and the feature is off by default on Linux.
- `ext-clipboard.js` `setImageData` (32) and `SearchUtils.sys.mjs` `rescaleIcon` and `decodeSize` (662, 696) decode extension or remote image bytes in the parent, which 2061693 avoided for canvases.
- `DecoderDoctorParent`: the id check `/^\w+$/im` accepts multi-line strings; the documentation URL comes from the child.
- `LoginManagerParent` `showDoorhanger`: `browsingContextId` and `autoFilledLoginGuid` come from the child.
- `FormAutofillParent` "FieldsUpdatedDuringAutofill": the child's profile is filled into other frames (integrity only).
- `PageDataParent` uses the child's URL.
- devtools `onNavigated` gives the URL without `canAccessDocument`; `tabs.detectLanguage` has no permission check.

## Bugs of the group

| Bug | What it was | Result |
| --- | --- | --- |
| 1840319 | Tab capture showed restricted pages | variant: see 7, 8, weak lead on iframes; all ext-*.js tab and frame APIs checked except those named at the end |
| 1929096 | Thumbnails of logged-in pages stored on disk | complete, no variants found; no caller of `captureAndStore` is left, `BackgroundPageThumbs` uses its own container |
| 1993817 | Autocomplete popup stayed when the window moved | complete, no variants found (read the diff and the actor) |
| 2038777 | Prompt could attach to the wrong tab; privilegedabout without COOP | variant: see 2 |
| 2047767 | find API searched restricted pages | variant: see 7, 8 |
| 2054747 | Newtab content could set any newtab pref | complete, no variants found; `openLink` checks the scheme, other actions only surveyed by search |
| 2056460 | Favicon type wasn't sniffed properly | variant: see 10 |
| 2057691 | Favicon data from the child wasn't validated | variant: see 9, 10 |
| 2058271 | An API module lacked its permission | complete, no variants found (all modules compared by script) |
| 2058804 | Backups contained session cookies and storage | complete, no variants found; the fork's session store commits don't change what is filtered; other backup resources only searched |
| 2058806 | Taskbar Tab start URL reached a command line unescaped | complete for Windows and Linux quoting; weak leads on `%` and on the raw manifest |
| 2061693 | Canvas image decoded in the parent for the clipboard | weak lead only |
| 2065709 | Autocomplete opened on input that wasn't the user's | read the diff and the function at HEAD; no variant found, but see 1 for the parent's side |
| 2068201 | Smart cursor text sent to the chatbot without marking | read only the diff |
| 2068223 | Ineligible card fields sent to frames | variant: see 1 |
| 2081891 | Link preview request ignored container and private window | complete, no variants found among `createNullPrincipal({})` callers |
| 2084535 | Autocomplete records looked up by the child's field name | variant: see 1 |
| 2087163 | Update configuration for beta | not security |
| 2087372 | Speculative connection ignored attributes on tab hover | complete, no variants found (other callers checked) |
| 2088065 | Clipboard text method exposed to about:newtab | variant of the class: see 4; the fix itself is complete |
| 2088329 | Unsafe permission delegation missed in SVG and XHTML | variant: see 3 |
| 2088543 | Wrong node casts in Places history results | complete, no variants found (all casts in the file checked) |
| 2090796 | Link clicks from the child weren't checked | variant of the class: see 2, 5, 11 |
| 2090928 | Untrusted clicks handled in ClickHandlerChild | complete, no variants found (read the diff and the file) |
| 2091125 | Extension message sender not marked as verified | complete, no variants found; the fork's 5b1c35b17983 keeps it |
| 2092144 | Wallpaper category for partner builds | not security |
| 2092345 | Host header rewrite to guarded domains | variant: see 12, 7 |
| 2092877 | Identity API reacted to unrelated requests | complete, no variants found |
| 2093847 | Message targeting exposed paths and windows | read only the diff |
| 2095592 | Partner codes in the search configuration | not security |
| 2097887 | URL bar could hide the registrable domain | complete, no variants found in the formatter (IP, port, trailing dot, IDN, RTL, too-long domain read through); other places that show hosts not surveyed |
| 2098527 | Identity API opened the URL string in a form that could be split | complete, no variants found (read the diff and the file) |
| 2100040 | ML library could fetch by itself | complete, no variants found (other backends searched for fetch) |
| 2100317 | Popup images chosen by the child | variant: see 1, 2 |
| 2101783 | Private visits marked in a shared cache | complete, no variants found in the file; class: see 4 |
| 2102090 | Missing await in message targeting | not security (read only the diff) |
| 2103232 | Card number stored before fields were computed | complete, no variants found |
| 2104208 | Uninstall log could name files outside the directory | variant: see 6 |
| 2105344 | media-src missing in browser.xhtml's CSP | complete; CSPs of other chrome documents not examined |
| 2106892 | Lifetime problem in ConcurrentConnection | read only the diff |
| 2107546 | Comment in UrlbarParent | complete, no variants found |

Named in the task but outside the group: 1436464 (devtools API) complete for eval, reload and netmonitor; 2090797 complete, no other about: page has the flag; 2091909 is Android only, read only the diff; 2079227 is covered by 1.

Not examined or only searched: `UrlbarParentController`, `ReportBrokenSiteParent`, `CaptchaDetectionParent`, `ContentSearchParent`, `PageExtractorParent` and `TranslationsParent` beyond a search of their messages; `ext-pageAction.js`, `ext-search.js`, `ext-downloads.js`, `ext-browsingData.js` and `ext-userScripts` beyond a search for access checks; host display outside the URL bar; `nsContextMenu` use of child data.
