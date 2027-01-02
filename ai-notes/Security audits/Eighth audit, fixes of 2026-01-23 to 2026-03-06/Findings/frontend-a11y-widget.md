# frontend-a11y-widget

Two findings: one that any page can use after a click of the user, one low for a compromised content process.

## Findings

### 1. The trust panel loads the page's favicon from the network in the parent process, with the system principal

- **CONFIRMED** by running it (optimized browser of this tree, Linux, headless).
- Who: **[WEB]**, any https page, plus one click of the user on the shield icon in the URL bar. Desktop, all platforms. `browser.urlbar.trustPanel.featureGate` is true by default (browser/app/profile/firefox.js).
- Severity guess: moderate (sec-moderate upstream for its twins). Bytes of the attacker's choice reach the image decoders (raster and SVG) of the parent process, where the two fixes of this group wanted them gone; and the request leaves the tab's container.
- Original fixes: bug 2011412 (7a3abab9f02b: icons of synced tabs go through moz-remote-image:) and bug 2012436 (d325250b7c6e: icons of URL bar suggestions, same). Both missed this one, because it isn't a remote URL by its looks: it asks the favicon service, and takes the wrong property of the answer.
- Variant: `browser/base/content/browser-trustPanel.js`, `#updateMainView()` (l.1044-1046):

      if (this.#uri) {
        let favicon = await PlacesUtils.favicons.getFaviconForPage(this.#uri);
        this.#getElement("trustpanel-popup-icon").src = favicon?.uri.spec ?? "";
      }

  `nsIFavicon.uri` is the address that the icon was once loaded from (`https://site/icon.png`); `nsIFavicon.dataURI` is the stored icon. The element is a XUL `<image>` in browser.xhtml (`browser/components/controlcenter/content/trustPanel.inc.xhtml`, `trustpanel-popup-icon` and its `-redesign` twin).
- Path: page with `<link rel=icon href=/icon.png>` -> the content process loads the icon, `LinkHandlerParent` stores it in Places -> user clicks the shield -> `showPopup` -> `#updatePopup` -> `#updateMainView` -> `image.src = "https://site/icon.png"` -> `nsImageFrame`/`nsImageLoadingContent` loads it with the document's principal, i.e. the system principal -> `nsContentSecurityManager::CheckAllowLoadInSystemPrivilegedContext` lets TYPE_IMAGE through, and the CSP of browser.xhtml has no `img-src` -> HTTP request from the parent -> imagelib decodes in the parent.
- What the test saw (tab in container 3): request 1 by the content process with `Cookie: c=container`; then, when the panel opened, request 2 from the parent: content policy type 3, triggering principal = system, `userContextId` 0, `privateBrowsingId` 0, no Referer, `Sec-Fetch-Site: none`, without the container's cookie. The server can tell the two apart and answers the second one with another image (the test sends a 777x333 PNG).
- Consequences: (a) attacker-controlled image data decoded in the parent; (b) a request in the default container from a page that the user keeps in another container, with the default container's cookies and as if the user had typed the address (SameSite=Strict cookies are sent): links the two identities, and passes by per-container proxies; (c) tells the site that the user opened the panel. In a private window the icon is only known if a normal window stored it earlier; then the request is made there too (tested: with the private window's cookies, channel private).
- Tried to refute: Places data instead of network? No, `uri` is the original address (`nsFaviconService`/`Favicon.cpp`), and the request was seen on the wire. Blocked by CSP? No. http: pages: the chrome document upgrades the request to https:, so it only works if the host also has https. Popup closed: `onContentBlockingEvent` -> `#updatePopup()` sets `src` for later pages too, but no request was seen without a frame.
- Upstream: same line in `origin/main`; came with bug 1967512 (6ece4f06a262). Not in known.md nor in the earlier audits.
- Fix: show the stored icon, as the permission prompts do:

      icon.src = favicon ? "page-icon:" + this.#uri.spec : "";

  That ends the request, so (b) and (c), but the parent still decodes the stored icon, as it does for every `page-icon:`. To end (a) as well: `favicon.dataURI` through `getMozRemoteImageURL`, which decodes in a content process.
- Reproducer: `cd /home/at/tmp/secaudit8/work/frontend-a11y-widget; timeout 120 python3 -I t-trustpanel.py [firefox binary]` (ports 30900 and 30901; prints the server's log and the parent's `http-on-opening-request`).

### 2. UITour sends the answers for a tour page to the page that has replaced it

- **CONFIRMED** by running it, with the answer held back by the test until the page was replaced (the content process of the second site logged the message).
- Who: **[CP]**. The tab showed a page that may use UITour (www.mozilla.org, support.mozilla.org, www.firefox.com; `browser/app/permissions`), which asked for a configuration, and goes to another site before the answer is ready. A page alone gains nothing: `UITourChild.sendPageEvent` checks the origin again, but by then the data is in the process. Desktop, all platforms.
- Severity guess: low. The window is as long as the answer takes: `fxaConnections` waits for two requests to the accounts server, `appinfo` for disk reads and ASRouter.
- Kind of bug: the one of "Found while fixing" in known.md; d9ad2243c8d9 fixed it for WebChannel, 71eb99038d20 for the actors that used `currentWindowGlobal`. UITour isn't in either.
- Variant: `browser/components/uitour/UITour.sys.mjs`, `sendPageCallback()` (l.1003):

      let contextToVisit = aBrowser.browsingContext;
      let global = contextToVisit.currentWindowGlobal;
      let actor = global.getActor("UITour");
      actor.sendAsyncMessage("UITour:SendPageCallback", detail);

- Path: page -> `UITourParent.receiveMessage` (checks `ensureTrustedOrigin(this.manager)`) -> `UITour.onPageEvent(message.data, browser)`, which only keeps the `<browser>` -> `getConfiguration` -> `getFxAConnections` / `getFxA` / `getAppInfo` / `getAvailableTargets` / "search", all with awaits -> the tab commits a page of another site -> `sendPageCallback` -> the UITour actor of the new page (the actor is registered for every page, `safeForUntrustedWebProcess: true`).
- What it gives away: signed in to a Mozilla account or not, number and types of the other devices, the account's attached services with the week of last use, Sync set up or not; default browser, age of the profile, end of the previous session, distribution; default search engine.
- Tried to refute: `notify()` (`FxA:SignedInStateChange` to every browser in `tourBrowsersByWindow`) has the same shape, but isn't a problem: on a change of process the old message manager closes, `message-manager-close` removes the browser from the set (checked in the test), and the message isn't sent. Actors limited by `remoteTypes` (about:logins and so on) don't have the problem either, because `getActor` throws in another kind of process.
- Upstream: same code in `origin/main`.
- Fix: have `UITourParent` hand over its `manager`, and answer to that (`if (!global.isClosed) global.getActor("UITour")...`). Shorter: in `sendPageCallback`, return unless `UITourUtils.ensureTrustedOrigin(global)`; then a later page that is itself trusted may still get an answer that it didn't ask for, which is harmless.
- Reproducer: `cd /home/at/tmp/secaudit8/work/frontend-a11y-widget; timeout 120 python3 -I t-uitour.py [firefox binary]` (ports 30900 and 30901). The first line of output lists what reached which process: after "-- navigating", the process of b.test gets `UITour:SendPageCallback` with the appinfo. The second half tests finding 1 in a private window.

## Weak leads

- `OSKeyStore.ensureLoggedIn` (toolkit/modules/OSKeyStore.sys.mjs) hands `_pendingUnlockPromise` to every caller: a request for re-authentication that arrives while a call without one is pending (`encrypt()` on saving a card) is granted without a prompt, and a prompt shown for one purpose authorises another. Windows and macOS; local access and a window of milliseconds. Fix: a promise of its own for calls that prompt.
- `LinkHandlerParent` "Link:SetIcon": no `isCurrentGlobal` check, and `browser.contentPrincipal` is used. [CP] An old top-level window of a compromised process can set the tab icon of the page that replaced it. Only the icon.
- `PopupAndRedirectBlockingParent`: a message of an old actor is attributed to `this.browsingContext.currentWindowGlobal`, i.e. to the new page. [CP] Only a wrong notification bar.
- `FormHandlerParent` "NotifyNavigatedSubtree": the browsing context in the message isn't checked to lie below the sender. [CP] By reading: it can make the pages of another tab report a form submission, so at most a save-password prompt in that tab.
- `ReportBrokenSite` preview: `img.src = value` for any string that starts with `data:image/`; some values come from the child. [CP] and the user opens the preview. Decoding in the parent.
- `SmartFormFillAutocomplete.autocompleteItemsAsync` (browser/components/aiwindow/ui/modules) takes `browsingContext.currentWindowGlobal.getActor("SmartFormFill")`; FormHistoryParent, FormAutofillParent and LoginManagerParent call it. [CP] The process of the replaced page gets the entry made for the new page's focused form (number of open tabs, whether addresses are saved). Left over by 71eb99038d20. Off by default (`browser.smartwindow.enabled`). Fix: pass the window global.
- `UITour`: icons given by the (trusted, https) tour page are loaded in the parent.

## Ordinary bugs

- `DocAccessibleParent::AttachChild` (accessible/ipc/DocAccessibleParent.cpp) invalidates `CachedTableAccessible` only when a row or cell is attached. A row group with more than `kMaxAccsPerMessage` (1000) accessibles arrives in several messages, and is attached at the end: a table that was cached before lacks the new rows.
- `TextLeafPoint::ToDOMPoint` (accessible/base/TextLeafRange.cpp): for a text leaf made by CSS `content` with alt text, `generatedElement` is the host element and not the pseudo-element, so it ends in `MOZ_ASSERT_UNREACHABLE("Unknown generated content type!")` and returns the element with an offset in the text.
- `parseFormData` (devtools/client/netmonitor/src/utils/request-utils.js), made by the fix of bug 2010743 itself (9fd39d416d93): `URLSearchParams` decodes, then `getUnicodeUrlPath` decodes again. A form value sent as `%2541` is shown as `A` instead of `%41` (checked in node).
- `WebRTCParent.checkRequestAllowed` (browser/actors/WebRTCParent.sys.mjs): `!SitePermissions.getForPrincipal(...).state == SitePermissions.ALLOW` compares a boolean with a number. A BLOCK stored for `speaker^id` would count as allowed; nothing stores one today. Upstream too.
- `RequestListContextMenu`, "Copy as Fetch" (DevTools netmonitor): looks header names up in plain objects, so a request header called `constructor` is dropped and turns on `credentials: "include"`. By reading; trivial.

## Checked without a finding

- accessible/ipc: DocAccessibleParent.cpp, RemoteAccessible.cpp, the PDocAccessible constructors, BrowserBridgeParent: read fully.
- widget/nsGUIEventIPC.h, ContentCacheInParent, the IME and event handlers of BrowserParent: read fully.
- Actor registrations (DesktopActorRegistry, ActorManagerParent, listed by script): every actor of an about: page with any power is limited by `remoteTypes`, AboutMessagePreview included. What a web process can create are those with `safeForUntrustedWebProcess`.
- Parents of those, read: Translations, GenAI, SmartFormFill, FormAutofill, LoginManager and its context menu, passkey autocomplete, AutoComplete, FormHistory, PictureInPicture, Screenshots, WebRTC, WebChannel, ContentPrefs, CaptchaDetection, UserCharacteristics, EncryptedMedia, Plugin, DecoderDoctor, SpeechDispatcher, FindBar, UnselectedTabHover, InlineSpellChecker, AgentMonitorItem, SmartWindowTasks, AISmartBar, SmartFormFillReview, AboutRestricted, AudioPlayback, BrowserElement, Controllers, Printing, RefreshBlocker, AsyncPrefs, AboutNewTab; the subscribers of about:logins; the other users of `currentWindowGlobal.getActor` in browser/ and toolkit/ (by a list; the smart window ones only by name).
- Remote images: every user of `getFaviconForPage`; icons of URL bar results, web notifications, extension notifications, search engines, taskbar tabs, profiles; history thumbnails.
- Extensions: `allow_executeScript_in_moz_extension` is false on all channels; the matching in `MozDocumentMatcher` for about:blank, srcdoc, blob:, data:, sandboxed pages, activeTab and user scripts ends in the check of the moz-extension scheme; `devtools.inspectedWindow.eval` refuses pages of other extensions; `IsSandboxPage` with the fork's 3435a3cac1c9.
- DevTools: RequestPanel, UrlPreview, CookiesPanel, the object actors and the storage sidebar use `Object.create(null)`; the plain objects that are left only take strings, so a `__proto__` key is dropped and pollutes nothing.
- Profiler: `IsSourceFileWithinGreDir` (chrome:, resource:, moz-src:, nested URIs, `..`) agrees with what `ReadSourceFromFilename` opens.

## Not looked at

- TextInputProcessor, and the native consumers of widget events and IME data on GTK, Windows and macOS.
- Parents that only the privileged content process reaches (ASRouter, AboutWelcome, Profiles, BackupUI, MigrationWizard, CustomKeys) or the inference process (TranslationsEngine, MLEngine): only their registrations.
- Android front end (mobile/), apart from the image of media notifications, which is known.

## Bugs of the group

In history.txt the last action of each is a landing.

| Bug | Phrase | Result | Depth |
|---|---|---|---|
| 2010743 | form data keyed `__proto__` in the netmonitor (9fd39d416d93) | complete, no variants found; the fix made an ordinary bug | diff and sibling panels read |
| 2011234 | executeScript in moz-extension pages (2a23653e7c4e, 508c9ea781b7, eb46c1133614, 3d72fa8cd4a4, 539c7f9ea52a) | complete, no variants found | diffs and current matching code read |
| 2011412 | icons of synced tabs (7a3abab9f02b) | variant: see 1 | all favicon users listed, panel run |
| 2011862 | webcompat script for one site (10fa2734349e) | not security | diff read |
| 2012012 | OS authentication settings (611ebe23e36f) | complete; weak lead in OSKeyStore | diff and callers read |
| 2012436 | icons of URL bar suggestions (d325250b7c6e) | variant: see 1 | as 2011412 |
| 2015305 | AboutMessagePreview without remoteTypes (35c67d91b9a1) | complete, no variants found | all registrations listed |
| 2016373 | child documents in accessible/ipc (72320bf4bc0f) | complete, no variants found | current code read fully |
| 2016591 | accessible types from the child (a99785efc7f1) | complete, no variants found | current code read fully |
| 2016602 | text leaf of generated content (9de3ba86f900, test a67a76597e71) | complete; ordinary bug in a sibling | diff and sibling read |
| 2019287 | EventClassID enum (fb73c4f508f5) | complete, no variants found | nsGUIEventIPC.h read fully |
| 2019547 | IME enums (57daabe7f5e9) | complete, no variants found | part of the diff, all current serializers |
| 2019916 | profiler reads local files (282c0070e270, backed out ac15fb210057, landed again 32cfa080aeaf) | complete, no variants found | current code read |
| 2020275 | mouse and wheel enums (343024107e44) | complete, no variants found | nsGUIEventIPC.h read fully |
