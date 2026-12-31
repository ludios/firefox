# dom-core

File and line references are for `/home/at/tmp/secvar2-src`. "Upstream" is `origin/main` at 878c1c96d855 (2026-12-24). Three findings, all reproduced; none of them is in `known.md` or in the first audit.

## 1. Use-after-free in `EventListenerManager::GetListenerInfo`: a syntax error in an inline handler runs `window.onerror` while the listener arrays are iterated

**CONFIRMED (reproduced: content process crash, 2 of 2 runs).** Severity guess: moderate. It is a use-after-free in the content process and the page controls the timing and what gets allocated in between, but the DevTools Inspector must be open on the page.

- Original fix: bug 2068362 (244b5a637f79, "Eagerly compile event handlers only when IsSafeToRunScript"), later replaced by 88eb03cc0c88 (bug 2079998), which keeps the source and compiles it lazily. Both deal with compile errors that run script at a bad moment. `GetListenerInfo` is a caller that forces the compile and wasn't changed.
- Variant: `dom/events/EventListenerManager.cpp:1910`

  ```cpp
  for (const auto& entry : mListenerMap.mEntries) {
    for (const Listener& listener : entry.mListeners->ForwardRange()) {
      if (listener.mListenerType == Listener::eJSEventListener &&
          listener.mHandlerIsString) {
        CompileEventHandlerInternal(const_cast<Listener*>(&listener),
                                    entry.mTypeAtom);
      }
      nsAutoString eventType;
      if (listener.mAllEvents) {
  ```

- Path:
  1. The page has `<div onclick="}">` and a `window.onerror` handler.
  2. The Inspector shows the node: `devtools/server/actors/inspector/node.js:239` (`form.hasEventListeners`) → `event-collector.js:272` (`Services.els.getListenerInfoFor`) → `EventListenerService::GetListenerInfoFor` → `GetListenerInfo`. `walker.js:342` does it again when listeners change.
  3. `CompileEventHandlerInternal` fails to compile. The destructor of its `AutoJSAPI` (line 1156) calls `ReportException` (`dom/script/ScriptSettings.cpp:513`), which calls `DispatchScriptErrorEvent` (`dom/base/nsJSEnvironment.cpp:395`), so `window.onerror` runs synchronously.
  4. `onerror` does `d.onclick = null`. That removes the entry and drops the only reference to its `ListenerArray`, which is freed at once (it isn't cycle-collected). Adding listeners also reallocates `mEntries` under `entry`.
  5. The loop goes on reading `listener`, `entry` and the array, and the iterator's destructor writes to the array.
- Reproduction: `/tmp/secvar2/work/dom-core/els/t.py PAGE`.
  - `/control` (onerror changes nothing): `{n:1, ran:1}`, so `onerror` ran inside the call; no crash.
  - `/free` (onerror sets `onclick` to null): general protection fault at line 1916, in the iterator's `HasMore`, on the freed array.
  - `/bad` (also adds 300 listeners): no crash, but a wrong result, `n:2`.
  - The script calls `getListenerInfoFor` from a frame script in the content process, which is what the DevTools server does. The real Inspector UI was not tried.
- Tried to refute: no caller blocks scripts; `target` only keeps the target alive, not the arrays. The other users of the lazy compile are safe: `HandleEventSingleListener` holds the listener and doesn't use `aListener` after the compile, and `GetTypedEventHandler` pins the `JSEventHandler`.
- Upstream: has the same code (since 7b93a1e9945f, 2023, or earlier). Not specific to the fork.
- Fix: an `nsAutoScriptBlocker` at the top of `GetListenerInfo`, after `target`, so that the error events wait until the loops are done. The event is dispatched with `nsContentUtils::AddScriptRunner`, so a blocker defers it and doesn't lose it. Declare the blocker after `target`, so that `target` outlives it. The alternative is to compile all string handlers from a copied list of strong references first, then iterate.

## 2. `XRSession::StartFrame` uses a raw `XRWebGLLayer*` after the page's frame callbacks

**CONFIRMED (reproduced: content process crash).** Severity guess: low, because `dom.vr.webxr.enabled` is false by default on all platforms. It would be high with the pref on.

- Original fix: bug 2079054 (db80f141134c): `ScreenOrientation::MaybeChanged` used raw pointers after it had fired an event.
- Variant: `dom/vr/XRSession.cpp:315`

  ```cpp
  XRWebGLLayer* baseLayer = mActiveRenderState->GetBaseLayer();
  ...
  for (auto& callback : callbacks) {
    callback.Call(timeStamp, *frame);
  }

  baseLayer->EndAnimationFrame();
  ```

- Path: the callback calls `session.end()` → `ExitPresentInternal` → `XRRenderState::SessionEnded` sets `mBaseLayer = nullptr`. That was the last reference if the JS wrapper of the layer has been collected. A synchronous XHR in the same callback spins the event loop, so the layer is really deleted. `EndAnimationFrame` then reads `mFramebuffer` and `mWebGL` from freed memory.
- Reproduction: `/tmp/secvar2/work/dom-core/xr/t.py end` (inline session, software WebGL, pref on, GC and CC forced from outside before the last frame): general protection fault in `ClientWebGLContext::SetFramebufferIsInOpaqueRAF`, called from `EndAnimationFrame`. With `noend` there is no crash.
- Tried to refute: if the layer were still alive, `SessionEnded` would have cleared `mFramebuffer` and `EndAnimationFrame` would do nothing, so the crash can't come from a live layer. No other strong reference is on the stack.
- Upstream: same code.
- Fix: `RefPtr<XRWebGLLayer> baseLayer = …`.

## 3. The shared script, stylesheet and image caches ignore `Vary` again, because the fix of bug 2072070 was backed out and never relanded

**CONFIRMED (reproduced for stylesheets).** Severity guess: low; a page only gets a wrong copy of a response that its own origin already loaded.

- Original fix: bug 2072070 (895a259b4c4b, 2026-10-06): revalidate if the response has any `Vary` header. d7786761e0f1 (2026-10-09) reverted it for causing bug 2080070. Nothing relanded in `origin/main` or in the 211 pending commits.
- Code: `dom/base/nsContentUtils.cpp:14320`, `GetSubresourceCacheValidationInfo`: only the tokens `*` and `cookie` set `mMustRevalidate`. Scripts, stylesheets and images (`image/imgRequest.cpp:594`) all use it.
- What is still exposed: responses that vary on something that isn't in the cache key: `Referer` (the key has only the policy), `Accept-Language`, `User-Agent`, `Sec-Fetch-Storage-Access`, custom headers set by an extension.
- What is not exposed: all three keys contain the partitioned principal, so a copy is never shared between origins or partitions. An image from the same site but another origin with `Vary: Sec-Fetch-Site` did get its own request (and its 403).
- Reproduction: `/tmp/secvar2/work/dom-core/vary/t.py`. A stylesheet with `Vary: Referer`, loaded by `/one` and then by `/three`: the second page got the copy that was made for `/one`, without a request. With `Vary: Referer, Cookie` it made its own request. The script sets the process count per site to 1. With the default of 4 the two tabs were in different processes and shared nothing.
- Upstream: same.
- Fix: set `mMustRevalidate` for every token except those that can't differ between two users of one key (`accept-encoding`, perhaps `origin`). That should avoid most of the performance problem of the first version, which revalidated for the very common `Vary: Accept-Encoding`. I inferred that this was the problem; I didn't read bug 2080070.

## Weak leads

[CP] = needs a compromised content process.

- `ScrollContainerFrame::UpdateScrollbarActivity` calls `ScrollbarActivity::UpdateScrollbar` (`SetAttr` with notification) for both scrollbars without a script blocker or weak frame; I found no way to run script from there.
- `ContainerTimingRecordMap` (`dom/performance`) is keyed by raw `Element*`, and `DropRecordForContainerRoot` finds the map through `OwnerDoc()->GetInnerWindow()`, which is null for a document that was removed from its docshell, so a stale key could stay. `dom.enable_container_timing` is off.
- [CP] `ClientSourceParent::ActorDestroy` → `ClientManagerService::RemoveSource` looks up by UUID only, so a second source with a duplicate UUID removes the entry of the real one.
- [CP] `ClientSourceParent::RecvInheritController` doesn't validate the scope and id (same origin only).
- [CP] `ServiceWorkerRegistrationParent::RecvUpdate` trusts the newest worker's script URL, and the registration's IP address space comes from the child's policy container.
- [CP] WebAuthn: the permissions policy, the user activation for a cross-origin create and the active-tab check are only in the child (`CredentialsContainer.cpp:274`, `:329`).
- WebAuthn on Android: the origin goes to the platform without the cross-origin bit or top origin, so where the platform builds its own client data (the FIDO2 path) the site can't see that it was an iframe. I didn't read which client data that path returns.
- [CP] FedCM, pref off: `RecvSetLoginStatus` and `RecvPreventSilentAccess` lack the pref check that bug 2084004 added elsewhere; user activation and same-origin-with-ancestors are only checked in the child; `GetTokenFromPopup` takes any browsing context from the child.
- FedCM, pref off: `PromptUserToSelectProvider` compares with `>` instead of `>=`, so an index equal to the length passes; the value comes from our own prompt and the array access is bounds-checked.
- [CP] Accessibility, parent crash only: `DocAccessibleParent::ProcessHideEvent` can dereference a null parent; `ParamTraits<AccAttributes*>::Read` recurses without a limit; `RetrieveCachedBounds` with a null `UniquePtr<nsRect>`; `PruneRelationsOnShutdown` with null cached fields after an id is reused; `CachedTableAccessible` with a huge row or column span.
- `FetchCompleteRunnable::RunOnWorkletThread`: null dereference if the request isn't found.
- `MIDIPort::FireStateChangeEvent`: `Port()` can be null after the promise resolution ran script (sync XHR while the actor goes away): null dereference only.
- Not security, but a bug: the reply handler in `WebTransport::Close` resolves the promises in `mPendingGetStatsPromises` while `mClosePending` is still true. A `getStats()` call from an `Object.prototype.then` getter is appended during the loop and then dropped by `Clear()`, so it never settles. Move the array out and reset `mClosePending` first.

## Candidates that I refuted

- `WebTransport::Close` above as a use-after-free: `nsTArray` iterators are an index plus a bounds check, and the reference into the array isn't used after the call that runs script.
- `MIDIPortChild::RecvReceive` calls `Receive` on a raw `MIDIPort*` that dispatches several events: each dispatch holds the port, and a port without references is only deleted when the event loop runs, which happens only during a dispatch. A `RefPtr`, as in `RecvUpdateStatus`, would still be better.
- `MIDIAccessManager::Update`: the manager isn't cycle-collected and drops itself with the last observer, but the observer being notified stays registered during its own notification.
- `hal` observer lists: the managers are never deleted now.
- `Animation`: resolving `ready` and `finished` runs script synchronously, also during `AnimationTimeline::Tick`; every loop above it copies strong references, the mutation batch holds its nodes, and `nsAnimationManager` blocks scripts.

## All bugs in the group

"Read" means that I read the fix, the surrounding code and the siblings that I could think of. "Diff" means only the diff and its nearest context.

| Bug | What | Result |
|---|---|---|
| 2027309 | accessibility text bounds | complete, no variants found (shared and IPC code read; platform code not) |
| 2029511 | accessibility selection, Windows | complete in the shared code; Windows code not examined |
| 2053587 | table cache in the parent | complete, no variants found; weak leads (only the test found by bug number, current code read) |
| 2053637 | accessibility text offsets | complete, no variants found |
| 2054633 | RemoteWorkerDebugger registration | complete, no variants found (seen in the first audit) |
| 2058659 | Nimbus metadata dictionary | not security |
| 2061323 | import maps and preloaded modules | complete, no variants found; release assertions leave only a safe crash |
| 2063099 | WebAuthn related origins, anonymous | complete, no variants found |
| 2064175 | WebAuthn related origins, redirects | complete, no variants found |
| 2066934 | worker principal on permission changes | complete, no variants found |
| 2067292 | inherited controller principal | complete; weak leads |
| 2068362 | eager compile of event handlers | variant: see 1 |
| 2068455 | table caption | not security |
| 2069681 | WebAuthn cross-origin ancestors | complete; weak leads |
| 2070804 | Trusted Types telemetry | not security |
| 2072070 | `Vary` in the shared cache | backed out: see 3 |
| 2072077 | navigation cache only for HTTPS | complete, no variants found |
| 2072379 | fullscreen with several iframes | complete, no variants found |
| 2073660 | service worker console errors | complete, no variants found |
| 2073685 | compartment of transformer values | complete, no variants found (all stream controllers, readers, tee, pipeTo read) |
| 2074179 | internal nsresults from IPC | complete, no variants found |
| 2074190 | mutation batch strong references | complete, no variants found |
| 2074220 | popover across documents | complete, no variants found (diff) |
| 2074556 | `EditingStateChanged` | complete, no variants found (diff) |
| 2075930 | `is` attribute in the sanitizer | complete, no variants found |
| 2075981 | custom elements in static clones | not examined again, because the first audit did |
| 2076227 | `RecvRequestAckMutationEvents` | complete, no variants found |
| 2076267 | NodeIterator strong pointers | complete, no variants found |
| 2076271 | XHR and the stream parser | complete, no variants found |
| 2076423 | worklet module MIME type | complete, no variants found |
| 2077077 | worker memory reporter | complete, no variants found |
| 2077728 | compartment of stream errors | complete, no variants found |
| 2077770 | `aria-owns` relocation | complete, no variants found |
| 2078903 | container timing root | complete; weak lead |
| 2078941 | PDF ids in accessibility | complete, no variants found (diff) |
| 2078994 | fullscreen state | complete, no variants found |
| 2079054 | ScreenOrientation after the event | variant: see 2 |
| 2079196 | `pushManager` SameObject | complete, no variants found (script over the WebIDL files; direct calls only) |
| 2079258 | WebGPU `Buffer::Cleanup` | complete, no variants found |
| 2079681 | suspended notifications | complete, no variants found |
| 2079709 | SVG image documents | complete, no variants found (tested: a preconnect link in an SVG image opens no connection) |
| 2079712 | `SetNodeTextContent` on scripts | complete, no variants found |
| 2079786 | pointer lock release | complete, no variants found |
| 2079922 | fullscreen, pointer lock | complete, no variants found |
| 2080097 | UDPSocketParent release thread | complete, no variants found |
| 2080132 | serialized stencil | complete, no variants found |
| 2081937 | worklet requests by module type | complete, no variants found |
| 2081953 | realm principal swap | complete, no variants found (only two callers) |
| 2081966 | documents in the CC graph | complete, no variants found |
| 2081998 | flush in `scrollingElement` | complete, no variants found (diff) |
| 2082000 | failed wrapper initialization | complete, no variants found |
| 2082039 | ImageListener strong reference | complete, no variants found |
| 2082072 | `window.screen` annotation | complete, no variants found |
| 2082086 | radio group containers | complete, no variants found (mostly from the first audit) |
| 2082097 | load info of nested workers | complete, no variants found |
| 2082109 | SessionStorageManager | complete, no variants found (LocalStorageManager is a service, its caches aren't removed while iterating) |
| 2082119 | import map parse errors | complete, no variants found (diff; seen in the first audit) |
| 2082127 | `AddToIdTable` | complete, no variants found |
| 2082130 | WindowProxy clearing | complete, no variants found |
| 2082327 | inline handlers in `<svg:use>` | see finding 5 of the first audit's `origin-policy-ipc.md` |
| 2082798 | nested fullscreen iframes | complete, no variants found |
| 2083909 | WindowProxy of an unlinked inner | complete, no variants found |
| 2084004 | FedCM pref checks | complete; weak leads |
| 2084492 | TextEncoderStream BOM | not examined again, because the first audit did |
| 2084532 | FuzzingFunctions | not security |
| 2085914 | TCPSocket upgrade to TLS | complete, no variants found |
| 2087311 | `AllowWebGPU` | complete, no variants found |
| 2088670 | node weak references on unlink | complete, no variants found |
| 2089582 | `EditingStateChanged` | complete, no variants found (diff) |
| 2089704 | `ownerNode` addref | complete, no variants found |
| 2089815 | speculation rules errors | complete, no variants found (diff; other `AutoJSAPI` users: see 1) |
| 2089997 | Trusted Types telemetry | not security |
| 2090118 | external resource loads | complete, no variants found (diff) |
| 2090172 | XHR in workers | complete, no variants found |
| 2091273 | wheel and scrollbar code | complete; weak lead |
