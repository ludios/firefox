# origin-policy-ipc

## Findings

### 1. The newline fix for serviceworker.txt covers only one of three strings: scope and script URL can still forge a registration for another origin

- **Rating:** CONFIRMED. The parent's part is reproduced with `/home/at/tmp/secaudit7/work/origin-policy-ipc/t-sw.py` (`nice python3 t-sw.py`, also with the argument `/home/at/tmp/secaudit7/ff/firefox one` or `... control`), which calls `nsIServiceWorkerManager.registerForTest`: it passes its strings to the same `ServiceWorkerManager::Register` as the IPC message. The IPC step in front of it is read in the code. All platforms.
- **Who:** [CP], the process of any https site. It takes effect at the next start of the browser.
- **Severity guess:** moderate. The original was sec-high, but these two strings are more limited than the header was: I got a registration for a foreign origin and the loss of all registrations, not a script that runs in the foreign origin (see below).
- **Original fix:** bug 2027733, 8a62f126daf0: a child could put newlines into the navigation preload header, which `ServiceWorkerRegistrar::WriteData` writes unescaped into the line-based `serviceworker.txt`. The fix checks that header in `RecvSetNavigationPreloadHeader` and nothing else.
- **Variant:** `dom/serviceworkers/ServiceWorkerManager.cpp`, `ServiceWorkerManager::Register` (l. 881): it parses `aScopeURL` and `aScriptURL` with `NS_NewURI`, which drops every `\n`, `\r` and tab, and checks the parsed URIs, but then passes the raw strings on: `new ServiceWorkerRegisterJob(principal, aScopeURL, aType, aScriptURL, ...)`. They become `registration->Scope()` and `active->ScriptSpec()`, `PopulateRegistrationData` copies them, and `WriteData` (dom/serviceworkers/ServiceWorkerRegistrar.cpp, l. 1471 and 1474) does `buffer.Append(data.mRegistration.scope())` and `buffer.Append(data.mRegistration.currentWorkerURL())`.
- **Path:** `PServiceWorkerContainer::Register(clientInfo, scopeURL, type, scriptURL, ...)` → `ServiceWorkerContainerParent::RecvRegister` (validates only the client info) → `ServiceWorkerContainerProxy::Register` → `ServiceWorkerManager::Register` → `ServiceWorkerRegisterJob` → `StoreRegistration` → `WriteData`. At the next start `ReadData` → `CreatePrincipalInfo` makes the principal from the scope line.
- **Result of the test:**
  - A registration of `http://attacker.test:31091` whose scope starts with the lines `http://victim.test:31091` and `http:@attacker.test:31091/x` (joined, that is a URL of attacker.test with a user name) is, after the restart, a registration with the principal `http://victim.test:31091`, scope `http://victim.test:31091` and script `http:@attacker.test:31091/x`.
  - A scope with one newline at its end makes `ReadData` fail, and every registration of the profile is gone after the restart (push subscriptions stop working).
- **Limits that I found when trying to refute it:** the parent refuses a URL with a non-empty fragment, so the record terminator `#` can only be the last character of a string; the forged scope line must therefore be a bare origin, and its script line must be a URL of the attacker's host. Such a script isn't in the victim's cache, `CacheLoadHandler::ResolvedCallback` then fails the load (`mIsWorkerScript`), and network loads of a main script have to be same-origin. In the test the victim's page loaded normally from the network. I found no way around this, but it rests on the parser's details.
- **Upstream:** has it too; none of the files differ there in this respect.
- **Fix:** in `ServiceWorkerManager::Register`, use `scopeURI->GetSpec()` and `scriptURI->GetSpec()` from there on (or reject if they differ from the strings). As a second line, let `WriteData` skip a record whose scope, script URL, cache name or header contains `\r` or `\n`. The same function should be safe for every other caller then.

### 2. A compromised frame can take the whole screen without a click, without permission and without the warning

- **Rating:** CONFIRMED, reproduced with `/home/at/tmp/secaudit7/work/origin-policy-ipc/t-fs.py` (`nice python3 t-fs.py`; optimized test browser, headless Linux). Desktop, all platforms.
- **Who:** [CP], also the process of a cross-site frame that has no `allow="fullscreen"`. The tab must be the selected one in the active window.
- **Severity guess:** low to moderate. It is only spoofing and needs a compromised process, but it defeats the only thing that tells the user about fullscreen.
- **Original fix:** bug 2021080, 1cc3c53a7515: the fullscreen warning showed the origin of the frame that asked, not the site in the address bar. The warning's text is right now, but the child decides whether the warning stays.
- **Variant:** `browser/actors/DOMFullscreenParent.sys.mjs`, `receiveMessage`:
  - `"DOMFullscreen:Request"` (l. 133) calls `window.windowUtils.remoteFrameFullscreenChanged(browser, ...)` with no check of user activation or permissions policy; those checks exist only in the child (`Document::FullscreenElementReadyCheck`).
  - `"DOMFullscreen:Exited"` (l. 176) calls `this.cleanupDomFullscreen(window)`, which closes `fullscreen-warning` and removes `inDOMFullscreen`, even when the parent never asked the child to leave and the window is still in fullscreen.
  - `"DOMFullscreen:Entered"` (l. 162) calls `window.FullScreen.enterDomFullscreen(browser, this)`, which hides the toolbars again. The warning is only shown by the `MozDOMFullscreen:Entered` event, which doesn't fire a second time.
- **Path:** the process sends `Request`, `Exited`, `Entered` through its own `DOMFullscreen` actor (every frame has one) and doesn't answer the parent's `Entered` and `CleanUp` messages with `Exit`. For a cross-site frame, the parent also tells the honest process of the embedder to make the `<iframe>` its fullscreen element. Result of the test: `fs=true docfs=true inDOMFs=true warning=none browserH=768/768`; the screenshot shows only the frame's content.
- **Tried to refute:** closing the warning alone isn't enough, because the toolbars come back; the second `Entered` is what hides them. An honest child ends fullscreen when it has no pending request, so this isn't reachable from a web page. A tab in the background is refused (`gBrowser.selectedBrowser != aBrowser`). The known weak lead about this actor is only `UpdateKeyboardLock`.
- **Upstream:** has it too; the file is the same.
- **Android (read only):** `mobile/shared/actors/ContentDelegateParent.sys.mjs` handles `GeckoView:DOMFullscreenRequest` with the same unconditional `remoteFrameFullscreenChanged`; not run.
- **Fix:** both messages are only ever answers to the parent, so ignore `Entered` unless `this.waitingForChildEnterFullscreen`, and `Exited` unless `this.waitingForChildExitFullscreen`. Separately, refuse `Request` from a frame whose permissions policy, as the parent knows it, denies fullscreen.

## Weak leads

None of these was run unless it says so.

Scripts and strings:
- [PA] `ScriptCacheParent::Recv__delete__` only refuses bytecode from processes that called `SendBecomeUntrusted`; `privilegedabout` never does, so its bytecode is still decoded in the parent (what part 4 of 2022086 was meant to stop).
- [CP] `BrowserParent::RecvSetSystemFont` (dom/ipc/BrowserParent.cpp:4347) is a test-only message without the `xpc::IsInAutomation()` check that the `RecvSynthesizeNative*` and `RecvDispatch*Event` messages have. On GTK a compromised child can change `gtk-font-name`, so the font of the browser's own UI. Upstream too. Fix: the same check, one line.
- [CP] Push and Notification (`PushComponents.sys.mjs`, the notification constructor in `BackgroundParentImpl`) also check a parsed scope and keep the raw string, like finding 1. No harm found: every later use parses the string again.
- [CP] `DecoderDoctorParent`: `/^\w+$/im` has the `m` flag, so a `decoderDoctorReportId` with several lines passes and becomes part of a pref name (fixed prefix and suffix: clutter only).
- [CP] Parent crash only: `CookieJarSettings::Read` (netwerk/cookie/CookieJarSettings.cpp:675) calls the infallible `SetCapacity` with a length from the stream; `nsSimpleNestedURI::ReadPrivate` recurses without a limit.

Cookies:
- [CP] `CookieStoreParent::SetRequestOnMainThread` checks the domain of a `__Host-` cookie but not its path, and `CookieValidation::Validate` doesn't check prefixes either, so a `__Host-` cookie with a path other than `/` can be stored.
- [CP] `updateTimeInUSec` comes from the child, which gets around the 400-day cap of `CookieValidation::ValidateInternal`.

Frontend actors that believe the child (all [CP]):
- `FormHandlerParent` `onPageNavigated(message.data)`: any browsing context from the message; other frames or tabs treat their forms as submitted.
- `PointerLockParent` `Entered`/`Exited`: not tied to the locking frame or the selected tab, so another frame can close the pointer lock warning (same mistake as finding 2).
- `BrowserElementParent` `DOMWindowClose`: no check that the sender is the current window or that scripts may close it.
- `CanonicalURLParent`: the child's canonical URL selects the tab notes (`browser.tabs.notes.enabled`).
- `ClickHandlerParent`: takes `globalHistoryOptions` and `policyContainer` from the child; a middle-click paste needs no proof of a click.
- `DecoderDoctorParent`: the URLs of its report button come from the child.

Messages of the `privilegedabout` process (all [PA], same class as 2024592):
- `AboutWelcomeParent`, `AWPage:ENSURE_LANG_PACK_INSTALLED`: URL, id, hash and version of the langpack come from the child, and `LangPackMatcher._installAddon` installs it without a prompt. The type is forced to `locale` and `extensions.langpacks.signatures.required` is true, so only a signed langpack gets in. Fix: take only the locale from the message and look the langpack up in the parent.
- `AboutWelcomeParent`, `AWPage:EVALUATE_SCREEN_TARGETING` and `EVALUATE_ATTRIBUTE_TARGETING`: the parent evaluates the child's targeting expressions and answers, which reveals state of the profile bit by bit.
- `SpecialMessageActions.setPref` with `copyFromPref`: copies any pref, without an allowlist for the source, into `messaging-system-action.*`. Whether that reveals a pref that content processes don't get was not checked.

Other:
- [WEB] `StreamList::Activate` (dom/cache) calls `mContext->AddActivity(*this)` without looking at `mContext->IsCanceled()`. A match that finished its IO just before `Context::CancelAll` gets a stream list that nobody cancels; clearing the origin's storage then waits until the page drops the response. Hang only.

## Checked and dropped

- `connect-src` in a `<meta>` policy, also added by script, and inherited by srcdoc, about:blank, blob:, data:, javascript: frames and by blob: and data: workers: no request got out (fetch, keepalive, keepalive after a redirect and at pagehide, beacon, EventSource, XHR, WebSocket, ping; in workers fetch, keepalive, XHR, EventSource). Run: `nice python3 t-csp.py`; the row `none` is the control. Service workers, `report-uri` and sandboxed frames were not in the test.
- A frame with storage access can't put a cookie beside an HttpOnly one through `cookieStore.set({partitioned: true})`, although `CookieService::AddInternal` passes no browsing context to the fork's new check in `CookieStorage::AddCookie`: the cookie goes to the unpartitioned jar, where the older HttpOnly check refuses it. Run: `nice python3 t-ck.py`, with unused names as the control.
- `BrowserParent::RecvDropLinks`: the links that get the system principal were checked against the drag's own principal before (2055705).
- `SHOW_SPOTLIGHT` from `privilegedabout` renders the child's JSON in a dialog of the parent: no HTML or script sink found in the JSX sources, and the embedded browser loads with a null principal.
- Alt-Svc mappings and `cert_override.txt`: no string of a child can add a field or a line.

## Parent actors that trust something from the message

Creatable by a web process and trusting a URL, origin, element, event or browsing context id: DOMFullscreen, PointerLock, FormHandler, BrowserElement, CanonicalURL, ClickHandler, DecoderDoctor (above); WebChannel, AITab, `DOMFullscreen:UpdateKeyboardLock`, `Push:ReportError` (known from earlier audits). Not read this time: CaptchaDetectionCommunication, Translations, ScreenshotsComponent and its helper, ContentPrefs, FormHistory, Conduits, Finder and ExtFind, OpenSearchLoader; read only in part: PictureInPicture, CaptchaDetection, SmartFormFill, ReportBrokenSite. On Android seven of seventeen parent actors were read (ContentDelegate, LoadURIDelegate, GeckoViewPermissionProcess, GeckoViewPrintDelegate, GeckoViewExperimentDelegate, SelectionActionDelegate, GeckoViewContent).

## Table

| bug | what it was | result |
|---|---|---|
| 1788109 | cookie access of a process granted too widely | complete, weak leads only; diff and current code read |
| 1965430 | Origin header after cross-origin redirects | complete, no variants found; read |
| 1999257 | permissions policy lost in blob: frames | complete, no variants found; only the stat of the fix and the bug read, siblings taken from an earlier audit (`<frame>` is known) |
| 2012984 | keepalive fetch ignored the CSP | complete, no variants found; read, and siblings run (`t-csp.py`) |
| 2013178 | child chooses CookieJarSettings and principals | reverted upstream on 2026-04-16 (b043b5fc32ab, 3cdbd5ac841d, 7c0c5c4cbe64, 2456fe12751f). `RecvLoadURIExternal` validates both principals here; `WindowGlobalParent::RecvUpdateCookieJarSettings` still takes anything, known from earlier audits. No new finding; the parent's users of a window's `CookieJarSettings()` were not all checked |
| 2016923 | missing checks in `CookieStoreParent::RecvGetRequest` | complete, weak lead only; read |
| 2017643 | child could set the responsive design mode flag | complete; only the diff read, other devtools fields not searched |
| 2019783 | chat frame in the wrong process | complete, no variants found; bug and registration read, the actors were audited before |
| 2019916 | file read through profiler stack data | complete, no variants found; read |
| 2021080 | fullscreen warning showed the wrong origin | variant: see 2 |
| 2022086 | parent decodes bytecode from content | parts 1 to 3 present, part 4 reverted upstream (cb89fac6385f); web processes are refused in `Recv__delete__`, `privilegedabout` is a weak lead; bytecode in the HTTP cache is bound to remote type and principal; read |
| 2022335 | race when cache actions are cancelled | complete for the race, weak lead; read |
| 2022369 | wrong key when old cookies are evicted | complete, no variants found; read |
| 2022382 | child could get cookies of another site | complete, no variants found; read |
| 2022726 | child could choose the TRR server | complete, no variants found; `RecvCancelDNSRequest` takes one but only cancels; read |
| 2023615 | `__Host-Http-` matched as `__Host-` | complete, weak lead only; HTTP, document.cookie and CookieStore read, extensions and WebDriver only to `CookieService::AddInternal`, import not |
| 2023836 | AutoComplete search believed the child's origin | complete, no variants found in the actor; read |
| 2023943 | operation id used after it was freed | complete, no variants found; read |
| 2024239 | GPU process could notify any topic | complete, no variants found; all messages of `GPUChild` read |
| 2024343 | socket process could notify any topic | complete: the fork has no socket process |
| 2024368 | test function closes the cookie database | complete, no variants found; read |
| 2024369 | raw pointer to the cookie actor | complete, no variants found; read |
| 2024592 | `CLICK_ELEMENT` clicks anything in the browser window | complete, weak leads; `SpecialMessageActions` read for its dispatcher, prefs and add-on helpers, not every action |
| 2025526 | find bar took key events from the child | complete, no variants found; read |
| 2025609 | blocked-site page believed the child's URL | complete, no variants found; read |
| 2027340 | GIO channel opened file: URLs for a child | complete: protocol and actor are gone, no leftovers; openers in the parent: see below |
| 2027733 | newline in the navigation preload header | variant: see 1 |
| 2027973 | child could have any class deserialized; URL segment bounds | complete, weak lead only; read |
| 2029339 | child chose the origin of a WebSocket | complete, no variants found; read |
| 2030379 | plain enum serialized as bit flags | complete, no variants found; a script compared the contiguous enum serializers with their enums, but couldn't resolve many of them |

Openers read for 2027340 (no new finding): `RecvLoadURIExternal`, `RecvDropLinks`, `HttpChannelParent::DoAsyncOpen`, and in `NeckoParent.cpp` everything from line 300 on that opens something for a child. `RecvGetPageThumbStream`, `RecvGetMozNewTabWallpaperStream` and `RecvGetPageIconStream` refuse every process but `privilegedabout`, check the scheme and the content policy type, and turn the URL into a path through a storage service, through checked path components, or not into a path at all. `RecvGetAIStream` asks for the process of the URI's own site; without Fission, or with another isolation strategy, it believes the child's loading principal for everything but documents. `RecvGetExtensionStream` and `RecvGetExtensionFD`: only the message handlers read, not `ExtensionProtocolHandler::NewStream` and `NewFD`.

Left to earlier audits, which mention them (not read again here): file pickers, external helper apps, `InvokeDragSession`, `RegisterProtocolHandler`, `GetIconForExtension`, remote printing, saving pages. Mentioned by no audit and read here only on the parent's IPC side: `LookUpDictionary` (the macOS widget behind it was not read).
