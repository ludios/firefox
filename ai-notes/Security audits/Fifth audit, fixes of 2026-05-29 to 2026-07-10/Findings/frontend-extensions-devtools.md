# frontend-extensions-devtools (fifth audit)

Reproducers: `/home/at/tmp/secaudit5/work/frontend-extensions-devtools/` (`timeout 170 python3 tN-….py` in that directory; `mnc.py` is a launcher like `bin/mn.py` but without system access, `bidi.py` a small WebDriver BiDi client; port 30410-30412).

## 1. The fix of 2027519 is bypassed: a page can still make DevTools read `file:` URLs, with ` -> file:///` in the `data:` URL of a script

- Rating: CONFIRMED (reproduced, `t5-sourcemap-arrow.py`; needs `ffdbg`). All desktop platforms; upstream e98bc733c15b is identical.
- Who: [WEB], when the user opens the Debugger (or another panel that resolves source maps) on the page. No click on a source is needed for the `sourceMappingURL` itself.
- Severity: moderate, as the original (sec-moderate, csectype-disclosure): on Windows a `file:////host/share/x.map` makes the parent process connect to an SMB server of the page's choice, which sends the user's NTLM response; on all platforms local files, `chrome:` and `moz-extension:` files are fetched and shown as sources of the page. The page doesn't get the content.
- Original fix: bug 2027519 (d08a58588da7). `//# sourceURL=file:///…` of an eval was used as `sourceMapBaseURL`, and `networkRequest()` allows `file:`, `chrome:` and `moz-extension:` if `sourceMapBaseURL` has that scheme. Now `getRealSourceURL()` is used, "ignoring any `//# sourceURL` pragma".
- Variant: `devtools/server/actors/source.js` `getRealSourceURL()` (119-125):

      let url = getDebuggerSourceURL(source) || "";
      // Strip out eventual stack trace stored in Source's url.
      // (not clear if that still happens)
      url = url.split(" -> ").pop();

  A `data:` URL has an opaque path, in which the URL parser keeps spaces, so the page chooses what follows the last ` -> `.
- Path: `<script src="data:text/javascript,/* -> file:///x.js */console.log(1);%0A//%23 sourceMappingURL=file:///…/proof.map">` on an http page -> `Debugger.Source.url` = that URL, introduction type `srcScript` -> `getRealSourceURL` = `file:///x.js%20*/…` -> `getSourcemapBaseURL` -> `sourceMapBaseURL: "file:///x.js…"` -> `fetchSourceMap` -> `networkRequest(url, {sourceMapBaseURL})` (`client/shared/source-map-loader/utils/network-request.js` 13) adds `file:` to the supported protocols -> `fetch()` in the parent process.
- Seen: with the panel only opened, the source tree lists `read-without-a-click.js`, a name that is only in the local file `proof.map`; `getOriginalSourceText` for `sources: ["file:///…/secret.txt"]` returned the text of the file. The control scripts (a plain `data:` script; the eval with `sourceURL` of the original report) are refused, "unsupported protocol for sourcemap request".
- Refutation tried: `getDebuggerSourceURL` drops eval, Function, `javascript:`, event handlers and timers, but not `srcScript`, workers or `importScripts`. http(s) and blob: URLs can't contain a space. The prefix is still made by mozJSSubScriptLoader (`XPCJSRuntime.cpp` 3085), but only for scripts that chrome loads.
- Fix: don't split a URL that is itself of a scheme that web content can use, e.g. `if (!url.startsWith("data:")) { url = url.split(" -> ").pop(); }`. More robust: let `SourceActor.form()` give `sourceMapBaseURL` a `file:`, `chrome:` or `moz-extension:` scheme only if the target's document (or worker) principal has it too, as the first patch of 1756763 did (comment 21 of 2027519). `mainThreadFetch` (`devtools/shared/DevToolsUtils.js` 577) has the same split; it runs with the page's principal, so it is harmless.

## 2. Style Editor: after the user saves an original source, DevTools reads a second file, whose path the page chose, and puts it into the page's live style sheet

- Rating: CONFIRMED (reproduced, `t6-styleeditor-linked.py`; needs `ffdbg`; the save picker is replaced by passing its result). All desktop platforms; upstream has it too.
- Who: [WEB], when the user saves a source-mapped style sheet in the Style Editor (one click on Save and a folder).
- Severity: low to moderate. Unlike 2038133 and 2027519, here content of a local file does reach the page, but only what survives the CSS parser (`cssRules`), and the page has to guess the path relative to the folder in which the user saves. For any other file it learns that it exists.
- Original fix: bug 2038133 (c406de81099c), which removed the implicit save to the `file:` URL that a source map names. The read half of the same feature stayed.
- Variant: `devtools/client/styleeditor/StyleSheetEditor.sys.mjs` `linkCSSFile()` (236-275) and `updateLinkedStyleSheet()` (922):

      path = findLinkedFilePath(uri, origUri, this.savedFile);

  `uri` is the URL of the style sheet and `origUri` the URL from the source map's `sources`, both the page's. `findUnsharedBranches`/`findProjectPath` walk up from the saved file as long as its folder names agree with `origUri`, then append the path of `uri`.
- Path: style sheet `http://evil/private/settings.txt` with `sources: ["/Downloads/foo.scss"]` -> the editor shows `foo.scss` -> the user saves it, with the suggested name, as `~/Downloads/foo.scss` -> `savedFile` setter -> `linkedCSSFile = ~/private/settings.txt` -> `onFileSaved` starts `checkLinkedFileForChanges`, which after `MAX_CHECK_COUNT` (10 x 500 ms) calls `updateLinkedStyleSheet()` even if the file didn't change -> `IOUtils.read(linkedCSSFile)` -> `styleSheetsFront.update(resourceId, text)` -> the page reads `document.styleSheets[0].cssRules`. In the test it got `#token { --value: s3cret-from-disk; }`.
- Refutation tried: dot segments in the URLs are resolved by the URL parser, so the path can't go up further than the folder names that match; one level needs a right guess of one name ("Downloads", "Desktop", "css"), none if the target is below the folder itself. No prompt and no check that the page is a `file:` page.
- Fix: only link when the generated sheet is a `file:` URL (the first branch), or on the first save ask or show "watch PATH"; at least don't update when the file is unchanged (`MAX_CHECK_COUNT` reached means that no compiler wrote it).

## 3. Marionette: `sandbox: "system"` runs a client's script with the system principal although the browser was started without system access

- Rating: CONFIRMED (reproduced, `t1-system-sandbox.py`). All desktop platforms and Android. Upstream e98bc733c15b has it too (the fork doesn't touch remote/).
- Who: a client of the Marionette port (any program on the machine that can connect to it while the browser is automated; Marionette has no authentication). geckodriver's sources (testing/geckodriver, `rg sandbox`) never send `sandbox`, so a plain WebDriver HTTP client doesn't reach it.
- Severity: low to moderate. The system-access switch is the boundary that 1579790 and 2048198 (and 2035996, 2054887, 2055034) defend: without `--remote-allow-system-access` a client must not get privileged script. Here it gets it in the content process of an ordinary page, so it holds what a compromised content process holds (every JSWindowActor of the page, `Services`, `Components`), not the parent process.
- Original fixes: bug 1579790 (6655b563ea72) navigations only to safe URLs; bug 2048198 (3d319a3c3b6c, 274b8d0ad73c) the same for back, forward, reload; bug 2035996 (12e70a0e1864) commands refused in privileged contexts. All look at the page, none at the sandbox that the script asks for.
- Variant: `remote/marionette/driver.sys.mjs` `#execute()` (4427) only does `lazy.assert.string(sandboxName, …)` and hands it on; `remote/marionette/evaluate.sys.mjs` `Sandboxes.get()` (342):

      if (name == "system") {
        sb = sandbox.createSystemPrincipal(this.window_);

- Path: `WebDriver:ExecuteScript {script, sandbox: "system"}` -> `GeckoDriver.executeScript` -> `#execute` -> `MarionetteCommandsParent.executeScript` -> `MarionetteCommandsChild.executeScript` -> `this.sandboxes.get("system")` -> `new Cu.Sandbox(systemPrincipal, {wantComponents: true, …})`.
- Refutation tried: `Marionette:SetContext chrome` is refused in the same session ("System access is required"), `rg hasSystemAccess remote/` shows no check on this path. Output for a `data:` page: default sandbox `typeof Services` = undefined; sandbox "system": `Services.appinfo.version` = 164.0a1, `Cu.getObjectPrincipal(this).isSystemPrincipal` = true, process type 2 (content).
- Fix: in `#execute`, `if (sandboxName === "system") { lazy.assert.hasSystemAccess(); }`.

## 4. Remote control in a container: a classic WebDriver session isn't restricted to its container at all

- Rating: CONFIRMED (reproduced, `t2-container-classic.py`, with the test pref `remote.experimental.dynamicstart.force-container`, which sets the same `userContext` that a dynamic start sets). Upstream has it too. Nothing in the 2026-05-29..07-10 window; it is the newest boundary of the same code (1a9d395eaca6, bug 2096809, 2026-12-02).
- Who: the AI assistant or other program that the user allowed to connect through the Remote Control panel (so also web content that steers it by prompt injection).
- Severity: low today, because `remote.experimental.dynamicstart.enabled` is off by default; moderate for somebody who turns it on, because the isolation is then what keeps the assistant away from the user's logged-in tabs.
- What it is: `modules/libpref/init/all.js` says "Restrict dynamically started WebDriver sessions to a single container" (`…containerisolation.enabled`, on). `RootBiDiModule.sys.mjs` enforces that with an allow list of commands and `_getNavigable()`. `remote/marionette/driver.sys.mjs` never looks at `currentSession.userContext`, although `newSession` creates the session with `useDedicatedContainer` (2700, and through `WebDriverBiDi.createSession`), and `RemoteControlServers.start()` always starts Marionette together with the Remote Agent.
- Path: start remote control -> `WebDriver:NewSession` (the capabilities announce `moz:userContext`) -> `WebDriver:GetWindowHandles` (2082) lists all tabs of all windows; the session even starts out attached to the user's selected tab (`this.#curBrowser.tab`); `WebDriver:ExecuteScript`, `GetCookies`, `Navigate`, `TakeScreenshot` work there with the user's cookies, and `WebDriver:NewWindow` opens tabs in the default container.
- Refutation tried: in one session with both protocols, BiDi `getTree` returns no contexts, `create` with user context "default" and `script.evaluate` in the user's tab are refused ("no such frame"), while the classic commands list that tab and run script in it.
- Fix: until the driver knows containers, refuse classic commands other than session management in such a session (`if (this.currentSession.userContext !== null && containerIsolationEnabled) throw UnsupportedOperationError` where `GeckoDriver` dispatches), or filter `getBrowsers()` in `getWindowHandles`/`#findWindowByHandle`, start with a new tab in the container and pass `userContextId` in `openTab`/`openBrowserWindow`.

## 5. BiDi `moz:profiler`: a client without system access gets pictures of privileged pages and of the browser window

- Rating: CONFIRMED (reproduced, `t8-profiler-screenshots.py`). Desktop; upstream has it too (bug 1869522, 4f5371ca38ec, landed in this window).
- Who: a WebDriver BiDi client of a browser started without system access. (A session that is restricted to a container is not affected: `moz:profiler` isn't in its allow list.)
- Severity: low. It is what 1579790, 2048198 and the check in `browsingContext.captureScreenshot` refuse to such a client: a view of about: pages, the tab strip and the address bar, of all windows, in thumbnails 350 pixels wide. The profile also has the URLs of the other tabs and the JS stacks of the parent process.
- Variant: `remote/webdriver-bidi/modules/root/moz/profiler.sys.mjs` `start()`: `features` and `threads` come from the client and go to `Services.profiler.StartProfiler(entries, interval, features, threads, …)`; there is no `hasSystemAccess` in the module. `activeContext` goes through `_getNavigable`, but is optional and doesn't restrict anything ("the profiler always samples globally").
- Path: about:support in the first tab; `browsingContext.captureScreenshot` is refused ("System access is required"); `moz:profiler.start {features: ["screenshots", "js"], threads: ["GeckoMain", "Renderer", "Compositor"], …}`, open and close a background tab, `moz:profiler.stop` -> the file that it names has a `CompositorScreenshot` marker with a readable JPEG of the window with about:support.
- Refutation tried: `stop` returns only the path of the file, in the download folder, so a client on another machine needs one more step; `file:` is one of the `webdriverSafeSchemes`, so `browsingContext.navigate` to the file isn't refused (read, not run). The module's documentation doesn't mention system access.
- Fix: without system access, refuse the feature "screenshots" (also in presets), or `lazy.assert.hasSystemAccess()` in `start()` if a profile of the whole browser is too much for such a client anyway.

## 6. Marionette: `reftest:run` loads and screenshots privileged pages without system access

- Rating: CONFIRMED (reproduced, `t3-reftest-privileged.py`: after `WebDriver:Navigate about:support` was refused, `reftest:run` returned a PNG of about:logins). Desktop. Upstream has it too (`reftest.sys.mjs` is identical).
- Who: a client of the Marionette port, as in 3 (geckodriver has no reftest command).
- Severity: low. It gives a picture of the page (the list of sites and user names in about:logins, about:protections, about:newtab, …) and runs what the page does on load; script in it stays refused.
- Original fix: bug 1579790 (6655b563ea72). It changed `reftest.sys.mjs` only for the new `nsIURI` parameter of `navigateTo`, and 2035996 (12e70a0e1864) then put `skipPrivilegeCheck: true` there ("The reftest harness controls the window and the content it loads").
- Variant: `remote/marionette/reftest.sys.mjs` `loadTestUrl()` (664-689): `url` comes straight from `cmd.parameters.test`/`references`, `updateBrowserRemotenessByURL(win.gBrowser, url)` even picks the privileged process for it, and `lazy.navigate.navigateTo(browsingContext, Services.io.newURI(url))` loads it with the system principal; `extra.reftest_screenshots` returns the picture.
- Path: `reftest:setup {screenshot: "always"}`, `reftest:run {test: "about:logins", references: [["data:text/html,x", [], "=="]], …}`.
- Limits seen: only pages of the privileged about: process (about:logins, home, newtab, protections, certificate, pdf, …). For pages of the parent process (about:support, about:config, chrome:) the changed remoteness gives the browser element a new browsing context, and the load goes to the old one, so it times out. That is luck, not a check. (Afterwards `abort()` -> `closeChromeWindow()` throws without system access, so every reftest timeout breaks the session; a plain bug.)
- Fix: `lazy.assert.hasSystemAccess()` in `setupReftest` (wptrunner always passes it), or `isWebdriverSafeNavigationURL` in `loadTestUrl`.

## 7. `menus.onShown` tells an extension with only the "menus" permission which URLs its patterns match, also on restricted, quarantined and guarded sites

- Rating: CONFIRMED (reproduced, `t4-menus-oracle.py`; it needs `ffdbg`, see the note at the end). All desktop platforms. Upstream has it too.
- Who: an extension with the permission "menus" ("contextMenus"), which has no install warning, and no host permission. The user opens a context menu; the extension's items needn't be clicked.
- Severity: low (disclosure of browsing: which site, which path or query matches, and what a link points to), but it is what the fork closed for `pageUrl`, `linkUrl`, … in ce8ac029a83c and 7cab6cd6835d, and the same class as 1420800 (an API that forgets canAccess).
- Variant: `browser/components/extensions/parent/ext-menus.js`, `onShown` (1308-1345): `let info = { menuIds, contexts: … }` is sent always; only `addMenuEventInfo(…, includeSensitiveData)` is gated. `menuIds` (537, from `gShownMenuItems`) are the items for which `MenuItem.enabledForContext()` (915) returned true, and that compares `documentUrlPatterns` with the page or frame URL and `targetUrlPatterns` with the link, image or media URL without asking `isRestrictedDocument`, `canAccessURI` or a host permission.
- Path: `menus.create({id: "page:?account=17*", documentUrlPatterns: ["*://*/*account=17*"]})` a few thousand times, `menus.onShown.addListener(info => …)`. On `http://localhost:30412/secret.html?account=1734` with localhost quarantined (`canAccessURI` false) the extension gets `menuIds: ["page:secret.html","page:?account=17*","link:/reset?token=ab*"]` for the link `/reset?token=abc123`, while `tab.url` and `pageUrl` are left out.
- Refutation tried: `canAccessContext` (529) only looks at private windows. The documentation says that `menuIds` is always sent, but it also says that the URLs need a host permission.
- Fix: if `!includeSensitiveData`, leave out of `menuIds` the items whose own or whose ancestors' `documentUrlMatchPattern`/`targetUrlMatchPattern` is set (or send an empty list). Items stay visible, as the patterns are meant to work without a permission.

## 8. manifest.json `sandbox`: a page listed there is loaded without its sandbox if a character of its path is percent-encoded

- Rating: CONFIRMED (reproduced, `t7-sandbox-escape-spelling.py`, with an XPI and with an unpacked directory; needs `ffdbg`). All platforms (shared code; run on Linux only). Upstream has it too (bug 1685123, bfa5336c0905, landed in this window).
- Who: a web page that may embed the extension's page, that is, the page is also in `web_accessible_resources` through a wildcard (`pages/*`).
- Severity: low. The author lists a page there because it handles untrusted code or HTML; with the other spelling it runs with the extension's origin (its storage, `browser.runtime`, …). It then has the normal CSP of extension pages instead of the sandbox's one, so `eval` in it fails unless the extension (MV2) allows it for all its pages.
- Variant: `toolkit/components/extensions/WebExtensionPolicy.cpp` `IsSandboxPage()` (289): `mSandboxPages.Value().Matches(urlInfo.FilePath())` compares the undecoded path, but `nsJARChannel` decodes it when it looks for the file (`NS_UnescapeURL(mJarEntry)`, 291). The same comparison in `SourceMayAccessPath` is an allow list and fails closed; this one is a list of pages to restrict and fails open: `Document::InitCSP` (4222) then takes the branch with `BaseCSP`/`ExtensionPageCSP`.
- Path: web page with `<iframe src="moz-extension://UUID/pages/%73andbox.html">`. Seen: `pages/sandbox.html` has a null principal and no `browser`; `pages/%73andbox.html` has the principal `moz-extension://UUID` and `browser`. `pages//sandbox.html` does the same for an unpacked extension (not for an XPI). `%2e` is harmless, because the URL parser decodes it.
- Refutation tried: a page can't use the spelling if only the exact file name is web accessible, and the sandboxed page itself can't navigate there (`CheckLoadURIWithPrincipal` with its null principal ends in the same web accessible check; read, not run).
- Fix: decode the path before matching, as `nsJARChannel` does: `nsAutoCString path(urlInfo.FilePath()); NS_UnescapeURL(path);`, and merge repeated slashes; or refuse in `ExtensionProtocolHandler` a path that isn't in its normal form.

## Note on the reproducers

`/home/at/tmp/secaudit5/ff` has no `modules/addons` (AddonManager doesn't start) and lacks Fluent strings, so t4 to t7 use `ffdbg`; t1 to t3 and t8 use `ff`. t2 and t8 set test prefs or a start page through the profile's `user.js` (`MNC(prefs=…)`). Every script removes its profile.

## Weak leads

- `devtools.network.getHAR`: `log.pages[].title` gives an extension the page URL (with `devtools.netmonitor.har.multiple-pages` all navigation URLs) of restricted, quarantined and guarded pages; same class as the known lead on `devtools.network.onNavigated`.
- `WindowGlobalChild::RecvDrawSnapshot` paints the browsing context's current document, which might not be the one for which `TabBase.capture()` decided about the blur (1420800); not verified.
- `tabs.captureTab`/`captureVisibleTab` decide by the top document only, so a frame of a quarantined or restricted site in an allowed page stays sharp (known from an earlier audit).
- `devtools.inspectedWindow.eval`: `$0` can be a node of a same-process frame that the extension may not access.
- `menus.overrideContext` checks the permissions "tabs" and "bookmarks" only in the child; `maybeOverrideContextData` in the parent takes any tab id (needs a compromised extension process).
- `windows.create` with an array of URLs loads them with the system principal, after `checkLoadURL` (upstream's TODO, bug 1780583).
- Extension notification ids are used as alert names without the extension's id; a collision between extensions wasn't verified.
- BiDi `browsingContext.startScreencast` looks at the page only when it starts; the recording goes on when the user takes the tab to a privileged page.
- BiDi `moz:debugging.setDebuggerEnabled` without contexts, plus breakpoints, probably also works in pages of the privilegedabout process and sends their variables in `moz:debugging.paused`: same cause as the known A5 (2055034), so a fix in `isBrowsingContextCompatible` covers it and one in `_ConfigurationModule.observe` alone doesn't.
- Marionette goBack/goForward check the entry at `index ± 1`; the traversal may start from a pending requested index. The page would only be shown, commands in it stay refused. Not verified.
- Netmonitor's response preview (`HtmlPreview.js`) loads a page's HTML in a `browser` without `usercontextid`, so its images and frames are requested with the cookies of the default container when the inspected tab is in another one (read, not run). Private windows are fine.
- WebsiteFilter: an IPv4 host that is blocked by its address is reachable as `http://[::ffff:a.b.c.d]/`; negligible.
- Content analysis: `GetURIForBrowsingContext` returns `moz-nullprincipal:…` for a page with `CSP: sandbox`, so the policy's deny list of URLs doesn't match there; the agent is still asked.
- `reps/error.mjs` and `SmartTrace.js` also split at " -> ", so a page can make a stack frame show another URL (display only).

## Bugs of the group

| Bug | What it was | Result |
| --- | --- | --- |
| 1420800 | captureTab showed internal pages to extensions | diff, bug text and current code read; complete for the top document (a5f3cdbf64fc, improved by 23866aae85ae); same class: see 7; weak leads |
| 1579790 | WebDriver could navigate to privileged pages without system access | variant: see 3, 5 and 6 (and A5) |
| 2048198 | the same through back, forward, refresh, reload, traverseHistory | the five commands are complete; variants: see 3, 5 and 6 |
| 2027519 | `sourceURL=file:` made DevTools read a `file:` source map | incomplete: see 1 |
| 2038133 | Style Editor saved to a path that a source map names | saving is complete; variant: see 2 |
| 2044527 | WebsiteFilter missed a host with a trailing dot | part of the bug text and the current code read; complete, no variants found (one negligible lead) |
| 2009375 | web compatibility user agent override | not security |
| 2043670 | web compatibility user agent override | not security |

## What was looked at, and how deeply

- Read closely: the Marionette and BiDi commands named in the task; extension APIs tabs, find, windows, tabGroups, sessions, history, topSites, theme, menus, omnibox, proxy, dns, notifications, devtools.inspectedWindow and devtools.network; the source map loader, Style Editor, network overrides, resend, open in new tab, copy as fetch and PowerShell, HAR file names, Local Mode; WebsiteFilter, SitePolicies, ExtensionSettings, Cookies.Block, content analysis URL lists.
- Wider pass: from the upstream commits of 2026-05-29 to 2026-07-10 in the front-end directories I went through the subjects and read about 45 diffs (code without tests, long ones cut), among them 1685123, 2034168, 1904061, 2033102, 1805205, 1891478 (messaging, scripting, webNavigation), 2048964, 2040758, 1966584, 2037770, 2050364, 2044313, 2049681, 2040297, 2048851, 2053139, 2034914, 2030415, 2036123, 1888477, 2041232, 2034982, 1924027, 2042820, 2036376, 2044464. For 1869522 and 2024832 I read the current modules instead. 5 and 8 come from there; the others gave nothing.
- Only skimmed: Smart Window (`PageContent.sys.mjs`, `PageExtractorParent.sys.mjs`), the policies Handlers, HttpAllowlist, LocalFileLinks, WebRTC, Permissions, ManagedBookmarks and DownloadDirectory (believed fine through `addPolicyPermission`, not traced one by one), devtools panels, webNavigation.
- Not read: the extension APIs management, bookmarks, pkcs11, commands, captivePortal, activityLog, browserSettings, privacy, clipboard, declarativeNetRequest and webRequest beyond their access checks, and the Android versions; DevTools memory snapshots, screenshots, and the file and URL requests of the remote debugging protocol outside of source maps; container policy on redirects.
