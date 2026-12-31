# origin-policy-ipc: variants of the upstream fixes of 2026-05-29 to 2026-07-10

(Line numbers are for /home/at/tmp/secaudit4-src. [CP] = needs a compromised content process.)

## Finding 1: a failed `<object>` load gives the page's process a trusted handle to the channel of another site; with it, it stores a certificate exception for that site or takes a whole top-level domain off DNS over HTTPS

- **Rating:** CONFIRMED (reproduced in the release build with default prefs, two of the uses; the script in the content process only does what a compromised process can do).
- **Severity guess:** moderate, as the original (2013800, csectype-priv-escalation sec-moderate) [CP]. The certificate part also needs somebody in the network who answers for the site with a bad certificate, the DNS part needs nothing else. No click, nothing visible.
- **Original fix:** bug 2013800 (eef79718ecf4). Before, the process told the parent host, port and certificate of the exception. Since the fix, `WindowGlobalParent::DoAddCertException` takes them from `GetFailedChannel()`, a channel that the parent process keeps itself; the process only names it by a `ParentProcessChannelHandle`. The fork uses the same `failedChannel` as proof in `NetErrorParent` (`getFailedURI`), `BlockedSiteParent.ignoreWarningLink` and `RecvReloadWithHttpsOnlyException`.
- **Variant:** `netwerk/ipc/DocumentLoadListener.cpp`, `DocumentLoadListener::TriggerRedirectToRealChannel`. The check that the process may have the result principal of the channel is inside `if (contentParent && !silentErrorLoad)`, "as those never process switch, and should not result in a document being loaded in the content process". But a few lines below the handle is made for every load: `mParentProcessChannelHandle = MakeRefPtr<ParentProcessChannelHandle>(expectedContext, mChannel, ...)`, and `SerializeRedirectData` sends it (`aArgs.channelHandle() = mParentProcessChannelHandle;`). `DocShellWillDisplayContent` says "silent" for every failed `<object>`/`<embed>` load, and for document loads that end with a status without an error page (e.g. a 204 answer, for which `nsDocumentOpenInfo` cancels with `NS_BINDING_ABORTED`).
- **Path:** page of evil.test -> `<object data="https://victim.test/">`, the TLS handshake fails (or the name doesn't exist, or Safe Browsing blocks it) -> `ParentProcessDocumentOpenInfo::OnObjectStartRequest` -> `DoOnStartRequest`: `silentErrorLoad`, no process switch -> `TriggerRedirectToRealChannel` -> handle with `ExpectChildOf{window of evil.test}` to evil.test's process -> the process makes an iframe in the same window and creates its `WindowGlobal` (or sends `UpdateChannels`) with this handle as `failedChannelHandle`; `ParentProcessChannelHandle::GetChannel` only compares the browsing context, not the principal -> `PWindowGlobal::AddCertException(false)` -> `RememberValidityOverride("victim.test", 443, ..., the attacker's certificate, permanent)`. Or actor `NetError` (the document URI is the process's claim) -> `Browser:AddTRRExcludedDomain` -> `network.trr.excluded-domains`.
- **Test:** `/home/at/tmp/secaudit5/work/origin-policy-ipc/handle/t.py` (`python3 t.py`). Page `http://evil.localhost`, a frame script in its process (`webIsolated=http://evil.localhost`) takes the channel of the failed `<object>` and passes it to `displayLoadError` of an empty iframe. Afterwards the parent has the permanent override `victim.localhost:30342` with the certificate of the server, and the pref is `, com` after an `<object data="https://com/x">`. `TRRService::IsExcludedFromTRR_unlocked` also matches parent domains, so this turns off DNS over HTTPS for all of .com, until the user edits the pref.
- **Other uses (read, not run):** `BlockedSiteParent.ignoreWarningLink`: `<object>` to a site on the Safe Browsing list -> status `NS_ERROR_PHISHING_URI` -> "safe-browsing" permission for it, which is hole 109 of the first audit again. As `documentChannelHandle` of a toplevel window: a navigation of the tab to an address of victim.test that answers 204 gives the process a handle with `ExpectLoadedWithin{tab}`, and `nsSecureBrowserUI` takes the security info (lock, certificate) from `GetDocumentChannel()`; together with the known hole in `RecvOnLocationChange` the forged address then has a real lock and victim.test's certificate.
- **Tried to refute:** loads that fail with an error page do go to the process of the failed site first (`MaybeTriggerProcessSwitch`), so iframes and tabs are right; only the silent ones are not. Nothing in `CreateDisconnected`, `RecvUpdateChannels` or `DoAddCertException` compares the channel with the window's principal. HSTS hosts can't be overridden (NSS code, unchanged).
- **Upstream:** `origin/main` has the same code for the handle and the exception. (Its DNS message doesn't need the handle, because it still trusts `currentURI`.)
- **Minimal fix:** in `TriggerRedirectToRealChannel`, don't make the handle for a silent error unless `contentParent->ValidatePrincipal(unsandboxedPrincipal, validationOptions)` holds; `channelHandle` is nullable. Also worth it: let `Browser:AddTRRExcludedDomain` refuse hosts that are a public suffix.


## Finding 2: Android: any content process can read, create and cancel the web push subscriptions of every site

- **Rating:** CONFIRMED by reading every link from the actor to `AutoPushFeature` (not run: Android).
- **Severity guess:** moderate, like the original (2049804, csectype-priv-escalation sec-moderate) [CP], Android (Fenix and other apps with a `WebPushDelegate`).
- **Original fix:** bug 2049804 (1a1d38737074): the actor `GeckoViewPermission` passed `aMessage.data` with the child's `uri` on to the app. The fix takes the URI from `this.manager` in the parent.
- **Variant:** `mobile/shared/actors/GeckoViewPushParent.sys.mjs`, `GeckoViewPushParent.receiveMessage`. It's a `JSProcessActor` for all processes (GeckoViewStartup.sys.mjs: `includeParent: true, safeForUntrustedWebProcess: true`, no `remoteTypes`), and hands `data` to the app unchanged: `return lazy.EventDispatcher.instance.sendRequestForResult("GeckoView:PushGetSubscription", data);`, the same for `PushSubscribe` and `PushUnsubscribe`. `data.scope` (URL of the service worker's scope plus the suffix of the origin attributes) is made in the child, by `GeckoViewPush.sys.mjs`.
- **Path:** compromised process: `domProcessChild.getActor("GeckoViewPush").sendQuery("GeckoView:PushGetSubscription", {scope: "https://victim.example/"})` -> `GeckoViewPushParent.receiveMessage` -> `WebPushController.EventListener.handleMessage` (Java) -> `GeckoWebPushDelegate.onGetSubscription` -> `WebPushEngineDelegate` (Fenix) -> `AutoPushFeature.getSubscription(scope)` -> the endpoint, `p256dh` key and `auth` secret of the other site's subscription come back to the process. `PushUnsubscribe` cancels it without the site or the user noticing. `PushSubscribe` makes a subscription for the other site's scope with an `appServerKey` of the attacker; a push to it goes through `GeckoViewPushController.onEvent`, which only checks that the *victim* may show notifications, to the victim's service worker. The suffix is also free, so this reaches private and container scopes.
- **Tried to refute:** the permission check for push (`GetPermissionState` in dom/push/PushManager.cpp) runs in the content process only; Java, the engine component and Fenix check nothing but a missing delegate. The desktop's counterpart does check: `PushServiceParent.receiveMessage` (dom/push/PushComponents.sys.mjs) calls `target.processParent.validatePrincipal(data.principal)` and `ChromeUtils.validateServiceWorkerScope(data.principal, ...)`. Not verified: what the autopush component (outside of the tree) returns from `subscribe` if the scope already has a subscription with another key. That only matters for the `PushSubscribe` part.
- **Upstream:** the same file at e98bc733c15b.
- **Minimal fix:** as on desktop: let `GeckoViewPush.sys.mjs` send `principal` and `scope`; in the parent check `this.manager.validatePrincipal(principal)` and `ChromeUtils.validateServiceWorkerScope(principal, Services.io.newURI(scope))`, and build `scope + originAttributesToSuffix(principal.originAttributes)` there. For `PushSubscribe` also check the "desktop-notification" permission of the principal.

## Finding 3: any content process can capture the mouse pointer, also from a background tab, and then gets the mouse events that the user means for another site

- **Rating:** CONFIRMED (reproduced in the release build with default prefs; a script in the content process stands in for a compromised one).
- **Severity guess:** low to moderate [CP]. The process sees the moves and clicks (position, buttons) of the user on other sites' pages, and those pages don't get them. No keyboard, wheel or touch events.
- **Original fixes:** the class of 2043820, 2039452 and 2049981: the parent does what a child asks for without looking at whether that child may ask.
- **Variant:** `dom/ipc/BrowserParent.cpp`, `BrowserParent::RecvRequestPointerCapture`: `aResolve(PointerEventHandler::SetPointerCaptureRemoteTarget(aPointerId, this));`. `SetPointerCaptureRemoteTarget` (dom/events/PointerEventHandler.cpp:551) only refuses if the pointer is locked or another remote target already has the capture. `EventStateManager::DispatchCrossProcessEvent` then sends every mouse event for a remote browser to that target: `remote = pointerCapturedRemote;`. The neighbour `RecvRequestPointerLock` does have a check (`TopLevelWebFocusSlot().get() != TopLevelBrowserParent()`). The conditions for a capture (pointer known, active, in this document) are only in the child, `Element::SetPointerCapture`.
- **Also:** `RecvReleasePointerCapture` removes the entry by pointer ID without looking at whose it is.
- **Path:** process of tab A (hidden) -> `PBrowser::RequestPointerCapture(0)` -> table entry `0 -> BrowserParent A` -> user moves and clicks in tab B -> `HandleCrossProcessEvent` -> `DispatchCrossProcessEvent` -> `A->SendRealMouseEvent`. The entry goes away only if A releases it, is deactivated (it already is) or destroyed, or if somebody locks the pointer. The same works for a cross-site iframe in the visible tab.
- **Test:** `/home/at/tmp/secaudit5/work/origin-policy-ipc/capture/t.py` (`python3 t.py`): after the request from the hidden tab `http://evil.localhost` the events mousemove, mousedown and mouseup on `http://bank.localhost` arrive in the evil process, as trusted events with coordinates, and not in the bank's. (There it ends with the mouseup, because the intact child releases the capture then.)
- **Tried to refute:** `web.py` in the same directory tries it with page script only (window.open while the button is down, then `setPointerCapture` from the background): the child has dropped the active pointer by then, so an intact process can't be used. `BrowserParent::Deactivated` releases the capture, but doesn't prevent a new request.
- **Upstream:** the same code at e98bc733c15b.
- **Minimal fix:** in `RecvRequestPointerCapture`, answer `false` unless the tab is the active one (`mBrowsingContext->Top()->IsActive()`); this ends the case of the background tab. For the iframe: the child only allows a capture while a button is down (`PointerInfo::mIsActive`), so the mouse branch of `DispatchCrossProcessEvent` can drop the entry on a mouse event without pressed buttons and on the mousedown that starts a press. In `RecvReleasePointerCapture`, only remove the entry if `GetPointerCapturingRemoteTarget(aPointerId) == this`. (Don't just require `GetLastMouseRemoteTarget() == this`: touch pointers ask for a capture, too, and don't set that; the child drops its own capture if the answer is `false`.)

## Finding 4: when the parent purges cookies, every content process is told the names, hosts and paths of the purged cookies of all sites

- **Rating:** CONFIRMED by reading every link (not run).
- **Severity guess:** low [CP]. Information only: cookie values are blanked, and the process can't choose which cookies are purged.
- **Original fix:** bugs 2022382 (bfcda2c53789) and 2034944 (d0b8a022bca3): notifications about cookies that went to somebody who may not see the cookie.
- **Variant:** `dom/ipc/ContentParent.cpp`, `ContentParent::Observe`, topics `cookie-changed` and `private-cookie-changed`. A single change is only sent if `cs->ContentProcessHasCookie(cookie)` ("do not send cookie if content process does not have similar cookie"). The branch for `COOKIES_BATCH_DELETED` comes before this check: `cs->RemoveBatchDeletedCookies(cookieList); return NS_OK;`. `CookieServiceParent::RemoveBatchDeletedCookies` (netwerk/cookie/CookieServiceParent.cpp:54) then appends every cookie to the list. It only blanks `value()` for HttpOnly cookies and for those where `InsecureCookieOrSecureOrigin` is false (which includes all cookies that the process doesn't have); name, host, path, times and flags stay, and `attrsList` has the origin attributes (container, partition, private browsing).
- **Path:** `CookieStorage::PurgeExpiredCookies` (idle-daily) or `CookieStorage::AddCookie` with more than 10% over `network.cookie.maxNumber` -> `NotifyChanged(purgedList, COOKIES_BATCH_DELETED)` -> `ContentParent::Observe` of each process that has a cookie service actor -> `PCookieService::RemoveBatchDeletedCookies`. The list contains the cookies of all sites, so a compromised process sees which other sites the user has visited (in private windows too, for the private storage), including cookie names and paths.
- **Tried to refute:** the child ignores entries that it doesn't have (`RemoveSingleCookie`), so an intact process shows nothing to web script; that is why it is [CP] only. No other filter between `NotifyChanged` and the message.
- **Upstream:** the same code at e98bc733c15b.
- **Minimal fix:** in the loop, `if (!ContentProcessHasCookie(cookie)) continue;`, and don't send an empty list.

## Weak leads

- [CP, crash of the parent only] `view-source:` load states: the constructor of `nsDocShellLoadState` accepts srcdoc data for any `view-source:X`; `nsViewSourceChannel::InitSrcdoc` then hits `MOZ_RELEASE_ASSERT(NS_IsAboutSrcdoc(...))`. Also, `view-source:about:srcdoc` with a foreign `principalToInherit` isn't compared as `about:srcdoc` is (2035756), but only source text is shown. Fix: compare the innermost URI in the constructor. (Read, not run.)
- [CP, crash of the parent only] A `DataPipe` with status `NS_OK` and an invalid port: `ParamTraits<ScopedPort>` accepts `isValid == false`, `DataPipeLink::Init` then calls `mPort.Controller()->SetPortObserver` on null (ipc/glue/DataPipe.cpp). (Read, not run.)
- [CP] `DocumentLoadListener::OpenObject`: `auto sandboxFlags = aLoadState->TriggeringSandboxFlags();` is the child's claim; no effect found beyond what the process can do with its own documents.
- [CP] `DocumentLoadListener` `ValidateHistoryLoad`: `SessionHistoryEntry::GetByLoadId` isn't tied to the browsing context that loads; needs the guess of an ID.
- [CP] `ContentParent::RecvLoadURIExternal`: any process may name the principal of an installed extension (`AllowAnyExtension`). `nsExternalHelperAppService::LoadURI` then skips the may-navigate check and `ContentDispatchChooser` uses the extension's stored "open-protocol-handler" permission, so a program can start without a prompt if the user has given an extension that permission. Related: line 101 of the third audit's report of this group.
- [CP, UI only] `ContentParent::RecvCreateWindow`: `aParent` isn't compared with the sender, so a new tab or print dialog can be attributed to another tab. Not traced to the end.
- [CP, UI only] `BrowserParent::RecvEnableDisableCommands`: `aContext` isn't compared with the sender: the state of the edit commands of another tab.
- [CP, UI only] `BrowserParent::RecvRequestFocus`: `aCanRaise` and `aCallerType` are the child's claim, so a background tab can bring itself to the front; same class as the known `RecvRaiseWindow`.
- [CP, UI only] `BrowsingContext::DidSet(IDX_ControlsDocumentPiP)`: `IsTopContent()` is only a `MOZ_ASSERT`; a subframe changes the counter of the chrome window. The same for the counter in `ContentParent::RecvUpdateActivePeerConnectionStatus`.
- [CP, scheduling only] `IdleSchedulerParent::RecvInitForIdleUse` can be sent repeatedly; each call takes another of the 1024 counters and only the last is given back.
- [extension] `SharedMap::Entry` (dom/ipc/SharedMap.h): offsets are `uint32_t`, blob offsets and counts `uint16_t`. Values that together exceed 4 GiB or 65535 blobs are read at a wrong offset, but inside the map. The fix of 2025417 limits each value only.
- [CP, Windows] toolkit/xre/dllservices/UntrustedModulesData.h:392: `static_cast<GeckoProcessType>(processType)` in `ParamTraits`. All uses have a default case. The clang checker of 2032787 doesn't look at `ParamTraits` (said publicly in its comment 5).
- [CP, Android] `GeckoView:WebAppManifest`: `start_url`, `scope` and name are the child's claim and nothing compares them with the page; the user must install the app. Not traced through Fenix.

## Bugs of the group

"Read" = diff and the fixed code in the tree, "siblings" = the search for variants. Backed out and landed again: 2006467 part 3, 2013800, 2039990 part 10, 2041902, 2045119, 2045468; for all of them the last action was a landing (checked in the log of e98bc733c15b up to that commit).

| Bug | Commit | Depth | Result |
| --- | --- | --- | --- |
| 2006467 system `blob:` URLs | f20aacedf006, 66dc534442aa, 1bcffce32926, 3d617fb2e078, 46570b8ffe7f | read, siblings (registration, principal lookup, workers) | complete, no variants found |
| 2008369 | 66e9354ea8bb | read | complete, no variants found |
| 2013800 certificate exceptions | eef79718ecf4 | read, all users of the channel handle | variant: see 1 |
| 2022253 | bea061d95a2b | read, siblings | complete, no variants found |
| 2022382 cookies | bfcda2c53789 | read, all messages of `PCookieService` and the cookie ones of `PWindowGlobal` | variant: see 4 |
| 2025417 SharedMap size | e29aad050d44 | read, `SharedMap` completely | complete for memory safety; weak lead (total size) |
| 2031768 | 6c89fbc312f8 | read, siblings | complete, no variants found |
| 2032787 enums over IPC | 51bb0352859d | read; a script listed the casts in all `ParamTraits` | weak lead (UntrustedModulesData.h) |
| 2034944 cookies | d0b8a022bca3 | as 2022382 | variant: see 4 |
| 2035756 srcdoc and `principalToInherit` | 0a35fc23e24e | read, all fields of the load state and the ways to send one | complete; weak lead (`view-source:`) |
| 2036123 actor without `remoteTypes` | 8e05156e08b7 | read, desktop registries and the parent actors open to web processes | complete, no variants found on desktop |
| 2039452 | 7f4591110004 | read, handlers of `PContent`, `PBrowser` and `PWindowGlobal` that act for the child | complete; for the class see 3 |
| 2039990 parts 1-11 | 91ea8e8fc078, ffd53797601a, 656ec917130f, 1cf1129c7c54, cff883f1f19e, d0de412fe134, b21833fbab20, dd0e10c1b367, b94f941178f0, db22ffccfc6d, fd66cdb80776 | only list of files and subject of the diffs; the actors themselves read in the tree, all constructors on PBackground | complete, no variants found |
| 2040160 srcdoc data on another URI | 54dc16d08771 | as 2035756 | complete; weak lead (`view-source:`) |
| 2040297 baseline CSP | 5ca07e9d1bb6 | read, exceptions | complete, no variants found |
| 2041902 | 6e66a7edf0d2 | read | complete, no variants found |
| 2042929 remote print job | b33aea7d9c4a | read, other promises with an actor | complete, no variants found |
| 2043001 speculative loads | 4919155043a5 | read, siblings (early hints, prefetch, preconnect) | complete, no variants found |
| 2043820 `javascript:` over PBrowserBridge | 04e4ed871c2c | read, all ways to relay a load state | complete, no variants found |
| 2045119 shared memory sizes | 1d593b02d64c, 3cf9d15118f8 (backed out; final landing 0112087d1a12 of 2026-07-28, in the tree) | read, users of shared memory that a child sends | complete; weak lead (`DataPipe`, null only) |
| 2045468 `sCurrentTopByBrowserId` | e79cb5397a33 (relanded 2026-07-09 after a backout) | read, with the fork's own changes there | complete, no variants found |
| 2046407 `CanSet` overloads | f0de644e9fd1 | read, all `CanSet` and `DidSet` | complete; weak lead (`ControlsDocumentPiP`) |
| 2048110 actors | b2b7d1e3e045 | as 2036123 | complete, no variants found |
| 2049804 GeckoView permission | 1a1d38737074 | read, all GeckoView parent actors | variant: see 2 |
| 2049981 `NewWindowGlobal` | cd3ea2c86c26 | read, siblings | complete, no variants found |
| 2051106 pref callbacks | 728750bed8d0 | read | complete, no variants found |
| 2051741 content loaded by the parent | 23ff5becab9b | read, users of `HiddenBrowserManager`, `HiddenFrame`, `DOMParser` | complete, no variants found |
| 2052565 clipboard requester | cb447ed89ad8 | read, siblings | complete, no variants found |

Also read, no mistake found: the fork's commits b3cfc5080d78, 4dbcfe9dc037, 0383ebb8928d, 880d84635bad, 1d9479ee9e1c, 12f7f92cc8df, 6190224a5303, 79c045522679, e68a93ec8d87 (read only the diffs).

Not done: nothing was run on Android, Windows or macOS; `SmartFormFillParent` only in part; findings 2 and 4 weren't run.
