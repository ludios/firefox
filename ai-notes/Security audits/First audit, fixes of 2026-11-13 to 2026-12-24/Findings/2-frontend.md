# Second pass: front end, extension APIs, prompts

HEAD 8c8fbd5f298c. Scripts: /tmp/secvar/work/2-frontend/ (run as `python3 X.py ~/tmp/ffperf/bin/b9/firefox`, headless build of the fork). "Simulated" below means that a frame script in the web or extension process sent the message that a compromised process could send; nothing was exploited to get there.

Threat models: a compromised web content process (WP); code running in the extension process (EP: all extensions share it, and schemas, `allowedContexts` and argument normalization run only in the child); an ordinary extension; a web page that spoofs what browser UI shows.

The fork's own commits touch some of these files (931566b84100 and 22fb41577381 in ConduitsParent / extension messaging, 628d6f4ff426 tabs.query, 88b54192392b AI sidebar). None of them causes or weakens anything below: all findings are upstream's.

## Findings

### 1. Any web process can act as any extension's content script, and read and change all of its storage

**CONFIRMED** (a1.py, a2.py). Severity: moderate to high. It needs a compromised web process, but then Fission doesn't protect extension data at all, including `storage.session`, where password managers keep unlocked keys because content scripts aren't supposed to see it. The first pass had one weak line on `recvCreateProxyContext`; this is the reproduction and the reach.

Class: the parent trusts `extensionId` and `envType` from the child.

Code:
- `toolkit/components/extensions/ConduitsParent.sys.mjs`, `Hub.verifyEnv`, 181-184: `if (!extensionId || !ADDON_ENV.has(envType)) { return false; }`. For a content conduit it returns false instead of throwing, and `fillInAddress` (223) keeps the claimed `extensionId`.
- `toolkit/components/extensions/ExtensionParent.sys.mjs`, `ParentAPIManager.recvCreateProxyContext`, 1123 and 1210-1218: `let { envType, extensionId, childId, principal } = data;` ... `else if (envType == "content_parent") { context = new ContentScriptContextParent(envType, extension, data, actor, principal)`. No check of `sender.verified`, of whether the extension has a content script or host permission there, or of `principal`.
- `toolkit/components/extensions/parent/ext-storage.js`, `getAPI`: `callMethodInParentProcess(method, args)` (275) calls any method name; `session: {...}` (345-373) and `"session.onChanged"` (176) have no `envType` check, although `onChanged` in the same file has one (134-141, "Session storage is not exposed to content scripts"). The only guard is `allowedContexts` in schemas/storage.json, read in the child.
- `toolkit/components/extensions/parent/ext-runtime.js`: `getContexts` (226), `reload` (324), `openOptionsPage` (345), `setUninstallURL` (356), `internalWakeupBackground` (379) are served to `content_parent` contexts too. In the parent, `_checkGetAPI` checks scope (`content_parent` is listed for the whole `runtime` and `storage` modules in ext-toolkit.json) and permissions, not the function.
- `ConduitsParent.sys.mjs`, the `tab` and `frame` broadcast filters in `_cast` (about 427-442), sends `tabs.sendMessage` to every conduit with that `extensionId` in the tab, verified or not.

Path: WP → "Conduits" JSWindowActor (allFrames, safeForUntrustedWebProcess, no `matches`) → `ConduitOpened {envType: "content_child", extensionId}` → `CreateProxyContext {envType: "content_parent"}` → `APICall`.

Results, from the process `webIsolated=http://evil.test`, with a victim extension that has only `storage` and `search`, no content scripts and no host permission: read `storage.local`, `.sync` and `.session`; overwrote local and session (seen from the extension's side); `runtime.getContexts` gave the background page's URL (so the extension's UUID); `setUninstallURL` stored the page's URL; `runtime.reload` reloaded the extension; a message arrived in the background's `runtime.onMessage` with `sender.id == "victim@test"`, and the reply came back. An evil.test iframe inside a bank.test tab received what the extension sent with `tabs.sendMessage(tabId)` to its content script in bank.test.

Tried to refute: native messaging and extension-page contexts do need `sender.verified`; `sender.url`, `sender.tab` and `sender.origin` are filled in by the parent and are right, so an extension that checks them isn't fooled by messages. Storage has no such defence.

Fix:
1. In ext-storage.js, leave `session` (and the `session.onChanged` event) out when `context.envType == "content_parent"`, and accept only the known names in `callMethodInParentProcess`. In ext-runtime.js, give `content_parent` contexts only what content scripts may call (`onMessage`/`onConnect` plumbing, `openOptionsPage` isn't one of them). Better in one place: enforce `allowedContexts` in `ParentAPIManager` as well.
2. In `recvConduitOpened`/`recvCreateProxyContext`, for content contexts, take the principal from `actor.manager` and refuse extensions that can't run in that window. `matchesWindowGlobal` exists only for WindowGlobalChild; a parent version can use `policy.contentScripts` + `matchesURI` + `canAccessURI(documentPrincipal.URI)`, activeTab, and a note of each `scripting.executeScript`/`tabs.executeScript` target. That leaves local/sync readable from the sites where the extension really runs, which is how content script storage access works.

### 2. "Use Saved Password" in the context menu sends another site's password to the page's process

**CONFIRMED** (p1.py). Severity: moderate. It needs a compromised web process and two clicks by the user (right-click on a field, choose the login), but the result is the plain password of any site, across site isolation, and in an iframe the address bar still shows the innocent top-level site.

Class: the parent picks an origin from `browsingContext.currentURI`, which the child sets, and leaves the check to the child.

Code:
- `browser/actors/ContextMenuParent.sys.mjs`, 169: `let documentURIObject = wgp.browsingContext.currentURI;` (chosen on purpose, to have the failed URI on error pages), although `principal: wgp.documentPrincipal` is passed next to it.
- `browser/base/content/nsContextMenu.sys.mjs`, `initPasswordManagerItems`, 1278-1279: `let documentURI = this.contentData?.documentURIObject; let formOrigin = lazy.LoginHelper.getLoginOrigin(documentURI?.spec);` → `LoginManagerContextMenu.addLoginsToMenu` lists the logins of `formOrigin`.
- `toolkit/components/passwordmgr/LoginManagerParent.sys.mjs`, `fillForm`, 607-631: sends `logins: jsLogins` (with the password) to its actor whatever the document's principal is. `originMatches` compares `formOrigin` with `browser.currentURI`, also from the child, and the only other comparison is in `LoginManagerChild.fillForm`, after the password has arrived.
- `dom/ipc/BrowserParent.cpp`, `RecvOnLocationChange`, 3055: `browsingContext->SetCurrentRemoteURI(aLocation);` without a check.

Path: WP → `OnLocationChange` with https://bank.test/ → the user right-clicks a field and picks the login → `_fillTargetField` → `LoginManagerParent.fillForm` → "PasswordManager:fillForm" in the evil process.

Results, simulated from the process `webIsolated=http://evil.test` with a login saved for https://bank.test: without the false location the menu has no logins (top level and iframe). With it, the menu offers "alice", although `contentData.principal` is http://evil.test:29812, and choosing it delivered `{origin: "https://bank.test", username: "alice", password: "bank-password"}` to the evil.test process: once in a top-level page (the address bar then says bank.test) and once in an evil.test iframe in an other.test tab (the address bar still says other.test).

Tried to refute: no principal check between the menu and the message; the autocomplete and autofill paths are fine, because they use `LoginManagerParent.origin` (258-261), which comes from `documentPrincipal`.

Fix: at the start of `LoginManagerParent.fillForm`, `if (loginFormOrigin != this.origin) { return; }` (that also covers a navigation while the menu is open). In nsContextMenu, take `formOrigin` for the login and Relay items (1279, 1306, 1492) from `contentData.principal.originNoSuffix`, so that the wrong logins aren't even listed.

### 3. `identity.launchWebAuthFlow`: the redirect URL and the start URL are checked only in the extension's process

**CONFIRMED** (k1.py). Severity: moderate. Any code in the extension process gets the OAuth code or token of any site where the user is logged in, through any installed extension with only the `identity` permission, and can open about: and file: pages with the system principal. The first pass had one line on this.

Class: the parent trusts a URL that the child was supposed to check.

Code: `toolkit/components/extensions/parent/ext-identity.js`
- 131-134: `launchWebAuthFlowInParent: function (details, redirectURI) { ... checkRedirected(details.url, redirectURI)`.
- 11-12 and 31-33: `new XMLHttpRequest({ mozAnon: false }); xhr.open("GET", url)` (system principal, with cookies), then `if (responseURL.startsWith(redirectURI)) { resolve(responseURL);`.
- 51-61: `openOAuthWindow` passes only the URL to `Services.ww.openWindow(... BROWSER_CHROME_URL ...)`, so the load gets the system principal.

`redirectURI` must be `https://<hash>.extensions.allizom.org/` or `http://127.0.0.1/mozoauth2/<hash>`, but only child/ext-identity.js says so; that `url` is http(s) is only in the schema.

Path: EP → `APICall identity.launchWebAuthFlowInParent` with `[{url, interactive}, anyRedirectURI]`.

Results: `{url: "http://bank.test:29812/oauth", interactive: false}` with redirect `http://bank.test:29812/cb` returned `http://bank.test:29812/cb?code=CODE-FOR-sid=USER1`; the site's HttpOnly, SameSite=Strict cookie had been sent, and the extension had no host permission. With `interactive: true`, `file:///etc/os-release` opened in a file process, and `about:config` in the parent process with the system principal (compare finding 11 in devtools-settings.md).

Tried to refute: no other check in the parent (`context.checkLoadURL` isn't called; `_checkGetAPI` checks only the permission).

Fix: in the parent, compute the two allowed redirect prefixes from `context.extension.id` and refuse others; require http(s) for `details.url`; give the window `context.principal` as triggering principal. Separately: the XHR sends SameSite=Strict cookies for ordinary extensions as well, because it runs as system.

### 4. The error page actor changes settings, turns off protections and starts searches on the child's word

**CONFIRMED** (b1.py, n1.py) for DoH, TLS and search; the VPN part only by reading. Severity: low, moderate for the VPN part (shows the user's real IP address to a site).

Class: a parent actor acts without a user gesture and on `browsingContext.currentURI`, which the child sets.

Code: `toolkit/actors/NetErrorParent.sys.mjs`, `receiveMessage`
- 655-667: `case "Browser:AddTRRExcludedDomain": { let uri = this.browsingContext.currentURI; ... excludedDomains += \`, ${uri.asciiHost}\`; Services.prefs.setStringPref("network.trr.excluded-domains", excludedDomains)`: permanent, repeated without limit.
- 612-621 `Browser:ResetSSLPreferences`; 608-611 `Browser:ResetEnterpriseRootsPref`; 597-601 `Browser:EnableOnlineMode`; 690 `SearchCTA:Search` (`message.data.query`).
- 684-685 `IPP:ContinueWithoutVPN` → `toolkit/components/ipprotection/IPPNetErrorUtils.sys.mjs`, `continueWithoutVPN`, 94-104: sets an EXCLUDED rule for `createContentPrincipal(browsingContext.currentURI, ...)` (38-41) in this tab and reloads, without calling `isVPNError` (64) first.
- `dom/ipc/BrowserParent.cpp`, `RecvOnLocationChange`, 3055: `browsingContext->SetCurrentRemoteURI(aLocation);` takes the child's URI as it is.

Path: WP → a real network error page (it runs in the site's own process), or any page after a forged `about:neterror` document URI (`WindowGlobalParent::RecvUpdateDocumentURI` rejects only cross-origin http(s)) → NetError actor.

Results, all without a click, from the process `webIsolated=http://evil.test`: `security.tls.version.min` went from 4 to its default 3; the search opened in a new foreground tab; after the child reported a location change to `https://bank.test/`, `network.trr.excluded-domains` became `, bank.test`, so bank.test is looked up without DoH from then on.

Tried to refute: the actor's `matches` are checked in the parent, but against the document URI above; no handler checks a gesture or that the parent saw such a failure.

Fix: take the host from the failed load, which the parent has to remember (the error page's own `documentPrincipal` is `about:neterror`, so it doesn't help), not from `currentURI`; return early in `continueWithoutVPN` unless `isVPNError`, and exclude only that host; don't append a host twice; have the child check for user activation before it sends any of these (`document.hasValidTransientUserGestureActivation`; only a second line, because a compromised child skips it, and `WindowContext` doesn't expose the state to parent JS).

### 5. Page Info gives permissions to the principal that the page's process sends

**CONFIRMED** (c1.py). Severity: low (the user must open Page Info on that page and change a permission).

Class: the parent trusts a principal from the child.

Code: `browser/actors/PageInfoChild.sys.mjs`, 98: `docInfo.principal = document.nodePrincipal;`; `browser/base/content/pageinfo/pageInfo.js`, `onNonMediaPageInfoLoad`, 496-497 and 526: `let uri = Services.io.newURI(docInfo.documentURIObject.spec); let principal = docInfo.principal; ... onLoadPermission(uri, principal);`. The same `gDocInfo.principal` goes to `internalSave` (884, 917), `checkLoadURIWithPrincipal` (1056) and as `triggeringPrincipal` of the media preview (1120).

Path: WP → answer to "PageInfo:getData" → Page Info window.

Result: with the answer's principal set to bank.test, the window's title was "http://evil.test:29812/", and "Allow" for notifications was saved for bank.test, not evil.test. A system principal was accepted too.

Tried to refute: nothing between the actor's answer and `SitePermissions` compares the two.

Fix: use `browsingContext.currentWindowGlobal.documentPrincipal` and `.documentURI` in pageInfo.js, and drop `principal` from the child's answer.

### 6. `downloads.download` takes file: URLs from the extension process

**CONFIRMED** (k1.py). Severity: low (EP; copies a file, doesn't return its content; `downloads.search` gives existence and size).

Class: scheme check only in the child.

Code: `toolkit/components/extensions/parent/ext-downloads.js`, 1002-1013: `const uri = Services.io.newURI(options.url); ... const source = { url: options.url, ..., loadingPrincipal: context.principal`. `DownloadCore.sys.mjs` loads with the system principal as `triggeringPrincipal` (about 2694-2712), and `nsContentSecurityManager`'s `DoCheckLoadURIChecks` looks only at that one. `file:` is refused only by the schema's `"format": "url"`. For `blob:`, 1028-1031 delete `loadingPrincipal`, so any origin's blob URL downloads.

Result: `downloads.download({url: "file:///etc/os-release", filename: "copied.txt"})` from an extension with `identity` and `downloads` completed: 514 bytes in Downloads.

Tried to refute: the normal API refuses it (schema), and no check in the parent or in necko does.

Fix: `if (!context.checkLoadURL(options.url)) throw new ExtensionError(...)` before 1002, and for `blob:` check that the URL's origin is the extension's.

### 7. `search.query` and `search.search` navigate private tabs for extensions without private browsing access

**CONFIRMED** (c1.py). Severity: low (an ordinary extension; tab ids are small integers and easy to guess; the private tab loses its page, the extension reads nothing).

Class: missing `canAccessTab`, which every other user of `tabTracker.getTab` in the extension APIs has.

Code: `browser/components/extensions/parent/ext-search.js`, `getTarget`, 30: `tab = tabTracker.getTab(tabId);`. Also 92 and 112: `window: windowTracker.topWindow` with disposition "current" can be a private window (this second part only read).

Result: the extension (`privateBrowsingAllowed` false) got "Invalid tab ID: 5" from `tabs.get(5)`; `search.query({text, tabId: 5})` succeeded and the private tab went to the search engine.

Fix: `tab = context.extension.tabManager.get(tabId).nativeTab;`, and use a window that `context.canAccessWindow` accepts instead of `topWindow`.

### 8. The link preview shows a name that the linked page chose instead of its domain

**CONFIRMED** (n1.py). Severity: low (spoofing; on by default, `browser.ml.linkPreview.enabled` and `.longPress` are true, and the card appears without the AI opt-in).

Class: browser UI shows a site identity from untrusted metadata.

Code: `browser/components/genai/content/link-preview-card.mjs`, `render`, 473-474: `const siteName = articleData.siteName || this.pageData?.urlComponents?.domain || "";`, shown at 534 as `<span class="site-name">${siteName}</span>`. `siteName` is the target's own `og:site_name` or JSON-LD publisher (`Readability.js`, 1736 and 1845).

Path: a page links to https://evil.test/; the user long-presses the link → `LinkPreview.renderLinkPreviewPanel` → `LinkPreviewChild.fetchPageData` → card.

Result: the same page previewed with `site-name` "evil.test" without the tag, and "bank.com" with `<meta property="og:site_name" content="bank.com">`; in the second case the host appears nowhere on the card. (The HTML was handed in instead of fetched, because the preview only fetches https.)

Fix: always show `urlComponents.domain`; show the site name at most in addition to it.

### 9. The Smart Page actor picks the page by the child's `currentURI`

**LIKELY** (read only). Not verified: a web process that claims `about:smartpage` as its document URI and gets an answer. Severity: low (`browser.smartwindow.enabled` is false by default; needs a WP and the page's slug, which is made from its title).

Code: `browser/components/aiwindow/ui/actors/AITabParent.sys.mjs`, `#currentPage`, 209-223: `const url = this.browsingContext?.currentURI?.spec; ... else { pageName = getSmartPageName(URL.parse(url)); }`. For `ai:` documents the slug does come from `documentPrincipal`. "AITab:GetPage" then returns the stored page, "AITab:DeletePage" is on the same actor, and "AITab:OpenLink" opens http(s) tabs without a gesture.

Path: WP → document URI `about:smartpage?page=SLUG` (see `RecvUpdateDocumentURI` in 4) → actor → `currentURI` set through `RecvOnLocationChange` (that link is tested, see 2 and 4) → page content.

Fix: serve the non-`ai:` case only when `this.manager.documentPrincipal` is about:smartpage's own, or `remoteType` is privilegedabout.

## Common root of 2, 4 and 9

`BrowsingContext.currentURI` in the parent is whatever the child last said. Parent code that uses it for a decision: ContextMenuParent (2), NetErrorParent and IPPNetErrorUtils (4), AITabParent (9), BlockedSiteParent (weak lead); found by searching `*Parent*.mjs` in browser/ and toolkit/ for `browsingContext.currentURI`, so uses of `browser.currentURI` elsewhere in the front end weren't all looked at. Rejecting, in `BrowserParent::RecvOnLocationChange`, an http(s) location that is cross-origin to the window's principal, as `WindowGlobalParent::RecvUpdateDocumentURI` does, would close 2 and most of 4. Error pages need an exception, for which the parent could keep the failed URI itself. The local fixes are still worth having.

## Weak leads

- `toolkit/components/viewsource/content/viewSourceUtils.js`, `viewPartialSourceInBrowser` (171-181): relays the child's URL into a system-principal load in the web process; about:, file:, chrome: and view-source:file: fail with NS_ERROR_DOM_BAD_URI (tested), only top-level `data:` and http(s) load. Accept only `view-source:data:`.
- `browser/actors/BlockedSiteParent.sys.mjs`, "Browser:SiteBlockedError" with `ignore_warning_link` (176): session-wide safe browsing exception for the child's `currentURI`, without a click.
- `LoginManagerParent`, "PasswordManager:findLogins" with a `guid`: the storage modules drop the other fields, so the origin isn't checked. Missing link: a guid is a random UUID that other origins don't get. Check `isOriginMatching` as `#findRemovableLogin` does.
- `FormHistoryParent`: any web process can read all form history except the search bar's, and delete entries. By design (form history isn't per origin), but worth knowing.
- `nsContextMenu.setDesktopBackground`: the child's `dataURL` is decoded as an image in browser.xhtml. The fork hides the menu item (974dc674803a), so only upstream is affected.
- `LinkPreviewChild` runs in browser.xhtml, so arbitrary pages' HTML is parsed (DOMParser, Readability) in the parent process; image decoding is remote. Hardening: do it in a content process.
- `UrlbarParent` "LoadURL": `params` and URL from the child go to a trusted load; reachable only from parent and privilegedabout processes.
- `GenAI.handleShortcutsMessage`, "GenAI:ShowShortcuts": doesn't check that the browser is the selected tab; position and selected text are the child's.
- ReportBrokenSite: the whole `webcompatInfo` goes to the webcompat.com tab's process and is filtered there.
- ext-menus: `webExtContextData` (overrideContext, tabId, showDefaults) is the child's.
- `pageAction.openPopup` (`ext-pageAction.js`, 406-407) uses `topWindow` without `canAccessWindow`: a popup in a private window; not tested.
- CaptchaDetectionParent `#arkoseLabsInit`: repeatable, one leaked observer each time. ViewSourcePageParent and PrintingParent: modal prompts at the child's request. ScreenshotsComponentParent: Copy and Download can come from the page's process while the UI is open. EyeDropper and ColorPicker: no activation check in the parent. LoginManagerParent "OpenPreferences": opens about:logins without a click.
- `HelperAppDlg` tooltip shows `prePath` with userinfo; the mailto handler picker shows no host.
- Permission prompts name an extension where a site's host would be, and an extension can be called "bank.com"; known upstream.

## Functional bugs seen on the way (not security)

- `toolkit/components/extensions/WebNavigation.sys.mjs`, `getAndForgetRecentTabTransitionData`: `data.time - Date.now() > RECENT_DATA_THRESHOLD` has its operands swapped and is never true, so old transition data never expires.
- `browser/modules/PermissionUI.sys.mjs`, 2312, `prettifyHostPort`: splits at ":", so IPv6 hosts are garbled in the storage access prompt.
- `NewTabAttributionParent.didDestroy`: removes the global RemoteSettings sync handler when the first actor goes away.
- `sessions.restore()` without an id can pick a private tab's closedId and then fail.
- `FormHistoryParent`/`FormHistoryAutoComplete` `canSearchIncrementally` ignores the field name.
- ReportBrokenSite sends its report to `tabbrowser.selectedBrowser`, not to the tab that it opened, so it is lost if the user switches tabs.

## Components

"Read" means every message handler or API function of the component at HEAD was read together with its registration and callers; "skimmed" means the handler list and the suspicious ones only.

| Component | Result | Depth |
|---|---|---|
| UrlbarParent / UrlbarParentController | weak lead | read; not reachable from web processes |
| ReportBrokenSiteParent | weak lead, functional bug | read |
| CaptchaDetectionParent | weak lead | read |
| ContentSearchParent | complete, no variants found | skimmed; privilegedabout only |
| AboutNewTabParent, AboutPrivateBrowsing, AboutWelcome, ASRouter | no variants found in the actors | skimmed; privilegedabout only; ASRouterParentProcessMessageHandler, SpecialMessageActions and the newtab feeds not examined |
| NewTabAttributionParent, AttributionParent, MozNewTabRemoteRenderer | complete, functional bug | read |
| PageExtractorParent | complete, no variants found | read |
| TranslationsParent, TranslationsEngineParent | complete, no variants found | read |
| Smart Window / genai actors | variants: see 8, 9; weak lead | AITab, AIChatContent, SmartFormFill, PageAssist, LinkPreview, GenAI read; SmartWindowTasks, AgentMonitorItem, SmartFormFillReview skimmed; ResearchAgent and MonitorUIUtils not examined |
| ScreenshotsComponentParent | weak lead | read |
| LoginManagerParent, LoginManagerContextMenu | variant: see 2; weak lead | read, tested; the autocomplete, capture and breach paths use the document principal |
| FormHistoryParent | weak lead | read |
| ViewSourceParent, ViewSourcePageParent | weak lead | read, tested |
| PrintingParent | weak lead | read |
| PictureInPictureParent | complete, no variants found | read |
| AboutReader | not examined again | only the first pass's result |
| UnselectedTabHover, ContentMeta, CanonicalURL, SearchSERPTelemetry, MiniWindow, Select | complete, no variants found | read |
| NetErrorParent, BlockedSiteParent, PageInfo (not on the list) | variants: see 4, 5; weak lead | read, tested |
| WebAuthn prompts | complete, no variants found | read; rpId and origin are validated in WebAuthnTransactionParent.cpp |
| Payment-like prompts, FedCM | no variants found | FedCM's host display read; card autofill only in the first pass |
| ExtensionParent / ParentAPIManager / Conduits | variant: see 1 | read, tested |
| storage, runtime, identity | variants: see 1, 3 | read, tested |
| search | variant: see 7 | read, tested |
| downloads | variant: see 6 | `download` read and tested, the rest skimmed |
| browsingData | complete, no variants found | read |
| userScripts, contentScripts, scripting | complete, no variants found | read; `matches` checked in the parent |
| pageAction | weak lead | read |
| sidebarAction, browserAction | complete, no variants found | read |
| nativeMessaging, NativeManifests | complete, no variants found | read; `sender.verified` is required on desktop, Android not examined |
| management | complete, no variants found | read |
| webNavigation | functional bug | read |
| sessions | functional bug | read |
| tabs, windows, tabGroups | complete, no variants found | read; `tabs.create`/`update` and `windows.create` call `context.checkLoadURL` in the parent, which refuses about: and file: |
| other extension APIs (devtools panels, theme, menus, proxy, geckoview) | not examined | not on the list; menus only for `webExtContextData` |
| nsContextMenu, ContextMenuParent | variant: see 2; weak lead | read, tested; link and media loads use principals from the parent |
| Host display: permission, WebRTC, WebAuthn, storage access prompts | functional bug (IPv6) | read; punycode host, wraps, no truncation |
| Host display: downloads, external protocols, HTTP auth, fullscreen, trust panel | complete, weak lead (tooltip) | read; crops at the start, falls back to the precursor for null principals; not looked at on screen with long or RTL hosts |
| Host display: add-on install prompt | complete, no variants found | read; for web installs the host is `aInstallingPrincipal.URI`, which must subsume the tab's `contentPrincipal` |
