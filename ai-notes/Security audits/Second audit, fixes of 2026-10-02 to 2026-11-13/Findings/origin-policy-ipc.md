# Origin, policy and IPC: variants of the fixes of 2026-10-02 to 2026-11-13

Paths and lines are for `/home/at/tmp/secvar2-src`. "Upstream" is `origin/main` at 878c1c96d855 (2026-12-24). [CP] means that the attacker needs a compromised content process. Findings 1 and 5 were run in the optimized test build of `prime` (without the 211 pending commits); the code they depend on is the same in the tree. The other findings come from reading, with every link read.

## Summary

| # | Finding | Rating | Severity | Upstream |
|---|---|---|---|---|
| 1 | Captured media isn't tainted after a cross-origin redirect that comes back | CONFIRMED, reproduced with a web page | low to moderate | yes |
| 2 | Any process can overwrite the form state, cache key and flags of any session history entry [CP] | CONFIRMED by reading | low to moderate | yes |
| 3 | `SessionHistoryEntry*` messages reach the previous site's entry after a process switch [CP] | CONFIRMED by reading | low | yes |
| 4 | Any process of the group can set `OpenerPolicy` [CP] | CONFIRMED by reading | low | yes |
| 5 | Inline event handlers of `<svg:use>` clones run once the clone is detached | CONFIRMED, reproduced | low | yes |

## 1. Captured audio and video of a media element isn't tainted after a same-origin, cross-origin, same-origin redirect

**CONFIRMED, reproduced with web content only.** Low to moderate: the same class as bugs 2050626 and 2061794, but for media only.

**Original fixes.** Bug 2050626 (27a3a8689a00: `imgRequest` lost the redirect taint after the load) and bug 2061794 (3a34ba4f1072: opaque responses passed through a service worker). Their tests are in this group as bug 2078979 (5ab82e13e943, 693ca666f298).

**Variant.** `dom/media/mediaelement/HTMLMediaElement.cpp:6832`:

```cpp
bool HTMLMediaElement::IsCORSSameOrigin() {
  bool subsumes;
  RefPtr<nsIPrincipal> principal = GetCurrentPrincipal();
  return (NS_SUCCEEDED(NodePrincipal()->Subsumes(principal, &subsumes)) &&
          subsumes) ||
         ShouldCheckAllowOrigin();
}
```

It never asks `HadCrossOriginRedirects()` (line 7504). Its callers:

- `NotifyDecoderPrincipalChanged()` (7526): `if (isSameOrigin) { principal = NodePrincipal(); }`, then `entry->SetPrincipal(principal)` for each output track and `mDecoder->SetOutputTracksPrincipal(principal)`.
- `UpdateOutputTrackSources()` (4354): the principal of new captured tracks.
- `DispatchEncrypted()` (8391): whether the page gets the EME init data.
- The decode error path (6567): whether the page gets the detailed error message.

**Path.** A no-cors `<video>` loads a URL of the page's origin, which redirects to another site, which redirects back to a media file of the page's origin. The final principal is same-origin, so the captured tracks get the page's principal and are readable. The page learns which of its own origin's files the other site chose, and that choice can depend on the user's cookies there. Canvas (`nsLayoutUtils::SurfaceFromElement`), `ImageBitmap`, `VideoFrame`, WebGL and WebGPU all refuse such an element, because they do check the redirects.

**Reproduction.** `/tmp/secvar2/work/origin-policy-ipc/t/run1.py`, page `www/media.html`, server `srv.py 29951 29952` (start it first).

| | direct cross-origin | bounced |
|---|---|---|
| canvas from the video | SecurityError | SecurityError |
| `VideoFrame` | SecurityError | SecurityError |
| canvas from the `mozCaptureStream()` stream | SecurityError | **readable: 255,255,255,255** |
| `MediaRecorder` on that stream | SecurityError | **records data** |

**Refutation attempts.** The direct cross-origin load is refused in all four, so the test measures the taint. `ChannelMediaResource.cpp:957` records the redirects for exactly this purpose. `mozCaptureStream()` has no pref in `HTMLMediaElement.webidl`; `captureStream()` is behind `media.captureStream.enabled`. `createMediaElementSource()` uses the same track principal, but I couldn't run it: the headless run has no audio device, and the WebAudio steps timed out for every kind of load.

**Upstream.** Same code.

**Fix.** In `IsCORSSameOrigin()`, return `ShouldCheckAllowOrigin()` when `HadCrossOriginRedirects()`. That isn't enough alone: in `NotifyDecoderPrincipalChanged()` and `UpdateOutputTrackSources()`, `GetCurrentPrincipal()` is itself same-origin then, so use a new null principal for the tracks in that case.

## 2. Any process can overwrite the form state, cache key and flags of any session history entry [CP]

**CONFIRMED by reading.** Low to moderate: it writes into another site's state, but needs a compromised process and a guessed ID.

**Original fix.** Bug 2046558 (584721263603): the parent ignores the principals that a child sends with a session history entry, and validates the rest.

**Variant.** `docshell/shistory/SessionHistoryEntry.cpp`, `ParamTraits<SessionHistoryInfo>::Read` (lookup at 1663, writes at 1696):

```cpp
    sharedState = mozilla::dom::SHEntrySharedParentState::Lookup(sharedId);
  ...
    aResult->mSharedState.Set(sharedState);
  ...
  if (!ReadParam(aReader, &aResult->mSharedState.Get()->mLayoutHistoryState) ||
      !ReadParam(aReader, &aResult->mSharedState.Get()->mCacheKey) ||
      !ReadParam(aReader, &aResult->mSharedState.Get()->mIsFrameNavigation) ||
      !ReadParam(aReader, &aResult->mSharedState.Get()->mSaveLayoutState) ||
```

In the parent, these four reads write into the live shared state of whatever entry `sharedId` names, while the message is being deserialized. The principals are deliberately ignored in the same branch; these fields aren't.

**Path.** A child sends `SetActiveSessionHistoryEntry` or `ReplaceActiveSessionHistoryEntry` with the shared ID of another site's entry. The write happens before `ContentParent::RecvSetActiveSessionHistoryEntry` (ContentParent.cpp:8036) calls `CanonicalBrowsingContext::ValidateSessionHistoryInfo`, and a refusal there returns `IPC_OK()` and undoes nothing. `DocShellLoadStateInit::loadingSessionHistoryInfo` (LoadURI, InternalLoad, PDocumentChannel) reaches the same reader. IDs are a per-process counter (`GenerateProcessSpecificId`), so they can be guessed, and the registry covers all tabs. When the user goes back to or reloads the victim's entry, the parent sends the planted layout state to the victim's process, which restores it (nsDocShell.cpp 3109, 8379, 12072): form control values and scroll positions chosen by the attacker.

**Refutation attempts.** I looked for an ownership check between the lookup and the writes and found none. `RecvSynchronizeLayoutHistoryState`, the message meant for this, does check the owner.

**Upstream.** Same code.

**Fix.** In the parent, when `sharedState` was found, read the four values into locals and drop them. Honest updates have their own ways: `SynchronizeLayoutHistoryState`, `SessionHistoryEntryCacheKey`, the `aUpdatedCacheKey` argument.

## 3. `SessionHistoryEntry*` messages reach the previous site's entry between the process switch and the history commit [CP]

**CONFIRMED by reading.** Low.

**Original fix.** Bug 2046558 again: it made the Set and Replace messages name a WindowContext, but not the smaller ones.

**Variant.** `dom/ipc/ContentParent.cpp`: `RecvSynchronizeLayoutHistoryState` (7822), `RecvSessionHistoryEntryTitle` (7840), `...ScrollRestorationIsManual`, `...ScrollPosition`, `...CacheKey` (7923), `...Wireframe` (7942) and `RecvSynchronizeNavigationAPIState` (7979). Each only checks the owner of the browsing context and then writes to its active entry:

```cpp
  if (!aContext.get_canonical()->IsOwnedByProcess(ChildID())) {
    return IPC_OK();
  }
  SessionHistoryEntry* entry =
      aContext.get_canonical()->GetActiveSessionHistoryEntry();
```

**Path.** On a navigation from victim.example to evil.example with a process switch, `CanonicalBrowsingContext.cpp:2758` (`target->SetOwnerProcessId(...)`) makes the new process the owner. `mActiveEntry` stays the victim's until `SessionHistoryCommit`, which the new process triggers. If that process is compromised it can delay the commit and first write the form state, title, cache key or `navigation` state of the victim's entry.

**Refutation attempts.** `...StoreWindowNameInContiguousEntries` (7897) is meant to work this way (its comment says so), so I don't count it.

**Upstream.** Same code.

**Fix.** Send the WindowContext as Set and Replace do, and ignore the message if `entry->SharedInfo()->InnerWindowId()` isn't that window.

## 4. Any process of the browsing context group can set `OpenerPolicy` [CP]

**CONFIRMED by reading.** Low: a bypass of the `COOP: same-origin` group switch in one arrangement.

**Original fix.** Bug 2076816 (65224b7a2765) made the `HistoryID` field parent-only. This is a sibling field, like the ones in bug 2090762 and items 18 and 37 of `known.md`.

**Variant.** `docshell/base/BrowsingContext.cpp:3891`:

```cpp
bool BrowsingContext::CanSet(FieldIndex<IDX_OpenerPolicy>,
                             nsILoadInfo::CrossOriginOpenerPolicy aPolicy,
                             ContentParent* /*aSource*/) {
```

It ignores the source and only refuses changes from or to `SAME_ORIGIN_EMBEDDER_POLICY_REQUIRE_CORP`.

**Path.** `HttpBaseChannel::ComputeCrossOriginOpenerPolicyMismatch` (`netwerk/protocol/http/HttpBaseChannel.cpp:2925`) takes the policy of the current document from this field: `documentPolicy = ctx->GetOpenerPolicy()`. A compromised opener sets `same-origin` on a popup that shows a page of the victim without COOP. When the popup then goes to a page of the same origin that has `COOP: same-origin`, the policies match, there is no group switch, and the attacker's opener keeps its reference.

**Refutation attempts.** The policies must match and both pages must be same-origin, which limits this to sites that use COOP on some pages only. The honest writers are the context's creation (`ComputeInitialFields`), its own document (`Document.cpp:3866`) and the clone for printing, whose viewer is in the same process (`nsGlobalWindowOuter.cpp:5215`), so none of them needs another process to be allowed.

**Upstream.** Same code.

**Fix.** Make this `CanSet` return a `CanSetResult`: `Deny` when the existing condition fails, else `LegacyRevertIfNotOwningOrParentProcess(aSource)`.

## 5. Inline event handlers of `<svg:use>` clones run once the clone is detached

**CONFIRMED, reproduced.** Low: it defeats a hardening, not the same-origin policy.

**Original fix.** Bug 2080652 (09fd7b70aa95, 34184ccdb968, 0fa1c9cb8fb7): scripts in `<use>` are inert and `foreignObject` is forbidden. Its companion, bug 2082327 (8fc3285e0495), blocks inline event handlers when `svg.use-element.block-inline-event-handlers` is on, which is the default in Nightly builds only.

**Variant.** `dom/events/EventListenerManager.cpp:1184`, `CompileEventHandlerInternal`:

```cpp
    if (element->IsInSVGUseShadowTree()) {
      doc->WarnOnceAbout(DeprecatedOperations::eSVGUseInlineEventHandler);
      if (StaticPrefs::svg_use_element_block_inline_event_handlers()) {
        return NS_ERROR_DOM_SECURITY_ERR;
      }
    }
```

This is decided when the handler first runs, not when the element is cloned. By then the clone may have left the shadow tree.

**Path.** `SVGUseElement::UpdateShadowTree` removes all children of the shadow root whenever `href` changes, also when SMIL changes it. If the removed clone has an `<image>` that is still loading, its `error` or `load` event arrives at the detached element, `IsInSVGUseShadowTree()` is false, and the handler runs in the embedding page. The `<use>` may name another SVG file of the same origin; `<image>` is a graphics element, so the strict mode of `RemoveForbiddenNodes` keeps it. That file's own CSP, `sandbox` or `Content-Disposition` headers don't apply, though the page's CSP does. This matters for a site that lets users upload SVG files and relies on those headers.

**Reproduction.** `/tmp/secvar2/work/origin-policy-ipc/t/run2.py` with the pref on: `use.html` (static `<use href="ext.svg#g">`) runs nothing, `use2.html` (a `<set attributeName="href">` moves it to `#g` and back) runs the handler, and `this.getRootNode()` is the detached `<g>`. The test build has the later fix of bug 2072527 (126859059b5f), which doesn't help, because the clone's image loads for the page's document.

**Also.** The pref's comment in `StaticPrefList.yaml` says that `onload` and `onerror` "are always blocked". They aren't: with the pref off (`run2b.py`), the `onerror` of the static case runs too.

**Upstream.** Same code.

**Fix.** Don't register inline handlers on an element that is being cloned for `<use>`: with the pref on, skip `SetEventHandler` in `SVGElement`/`Element` while `OwnerDoc()->CloningForSVGUse()`. The check at compile time can stay for the deprecation warning. Correct the pref's comment.

## Weak leads

- `docshell/base/BrowsingContext.cpp:4132`: any process of the group may clear `IDX_CurrentInnerWindowId` to 0 for any context. [CP]
- `docshell/base/WindowContext.cpp:219`, `CheckOnlyOwningProcessCanSet`: returns true for `IsInProcess()` before it looks at `aSource`.
- `dom/ipc/BrowserParent.cpp:2798`, `RecvReplyKeyEvent`: doesn't compare `mMessage`, `mKeyValue`, `mCodeValue`, `mIsRepeat`, `mLocation`, `mPseudoKeyCode` or `mFlags` with the event that was sent. `IsValidMessageForIPC` limits the combinations. [CP]
- `dom/ipc/BrowserParent.cpp:2125`, `RecvSetNativePointerLockMode`: the mode comes from the child, with no check that the pointer is locked. [CP]
- `dom/ipc/ContentParent.cpp:5986`, `RecvUnstoreAndBroadcastBlobURLUnregistration`: for `blob:null/...`, any null principal of the sender passes, so a process can revoke a URL of another opaque origin that it knows. [CP]
- `BlobURL::Deserialize`: `nullOriginPrincipal` from a child isn't validated. I found no use of it that matters.
- `netwerk/ipc/DocumentLoadListener.cpp`, `ValidateHistoryLoad`: doesn't compare policy container, post data and referrer for child entries. [CP]
- `GVAudibleAutoplayRequestStatus` and `GVInaudibleAutoplayRequestStatus` (GeckoView only) can be set without a check.
- `docshell/shistory/nsSHistory.cpp` 557 and ~1333 compare URIs rather than principals, so the process of a CSP-sandboxed document gets entries of its URL's origin. Content can't see them. [CP]
- Permission to push from a nested frame with storage access: a worker there has an empty partition key, so `IsNotificationForbiddenFor` treats it as first-party. Policy only.
- In-memory cache: turning tracking protection back on for one site (`browser-siteProtections.js:2510`) doesn't clear it, so a tracker's script that was loaded meanwhile might run from memory. Privacy only, not tested.
- `ScriptLoader::FillCompileOptionsForRequest` (3332) looks only at the final principal, so a script that bounced through another site gets unmuted errors. Exposes little.
- IndexedDB, after bug 2075431: operations wait for each other by a case-sensitive file name, but Windows and macOS file systems usually ignore case, and the name's hash is easy to collide. Opening and deleting both check the stored database name in the same IO-thread step, so I found no harm.
- Not security: `dom/file/MutableBlobStorage.cpp`, `MaybeCreateTemporaryFile`: a runnable that holds `mMutex` calls `ErrorPropagated()`, which locks it again. Deadlock at shutdown if PBackground is gone.

## Every bug in the group

"Code" means that I read the surrounding code and the callers or siblings. "Diff" means that I read little more than the diff.

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 2025197 | `AddSecurityState` moved to PWindowGlobal | complete, no variants found | code |
| 2025335 | BoundStorageKeyChild listener cleared too late | complete, no variants found | diff |
| 2025386 | weak memory reporters of blobs | complete, no variants found | diff and the new reporter |
| 2038777 | privileged about pages are implicitly COOP | complete, no variants found | code: ProcessIsolation.cpp in full |
| 2042021 | push permission in nested frames | complete, no variants found (weak lead) | code; other permission-gated APIs only skimmed |
| 2046558 | session history updates from content | variant: see 2 and 3 | code |
| 2053674 | state kept in the ORB validation process | complete, no variants found | code of the validator |
| 2056107 | `RecvCreateBrowsingContext` didn't check known contexts | complete, no variants found | code |
| 2056134 | in-memory script cache ignored the encoding | complete, no variants found | code: key and lookup |
| 2058620 | MutableBlobStorage and XHR | complete, no variants found (weak lead, not security) | code |
| 2060230 | triggering remote type in process isolation | complete, no variants found | code: ProcessIsolation.cpp in full |
| 2068014 | cumulative size limit of CORS-safelisted headers | complete, no variants found | code: all callers |
| 2072078 | redirected scripts in the in-memory cache | complete, no variants found | code; for stylesheets the fork's `mImportPolicy` covers it, upstream lacks that |
| 2072096 | principals of `blob:null` URLs | complete, no variants found (weak leads) | code |
| 2074218 | BrowserId map key | complete, no variants found | code |
| 2075431 | IndexedDB file names that collide | complete, no variants found (weak lead) | code: open, delete, waiting |
| 2075976 | more than one RespondWith per fetch event | complete, no variants found | diff |
| 2076399 | print job actor used after a failed constructor | complete, no variants found | code: the other constructor messages sent by the parent; child side only listed |
| 2076410 | JSStreamConsumer closed its stream on the wrong thread | complete, no variants found | diff |
| 2076816 | `HistoryID` field settable by content | variant: see 4 | code |
| 2077355 | about:blank without a policy container | complete, no variants found | code: all users of `PolicyContainer::GetCSP` listed, the unclear ones read |
| 2077842 | previous entry sent cross-origin | complete, no variants found (weak lead) | code |
| 2078979 | tests for 2050626 and 2061794 | variant: see 1 | code and test |
| 2079896 | `javascript:` URIs from session restore | complete, no variants found | code |
| 2080652 | what stays inert in `<svg:use>` | variant: see 5 | code and test |
| 2080757 | opener window ID when creating a context | complete, no variants found | code |
| 2081087 | devtools connection prompt in Nightly | not security (a default was changed) | diff |
| 2081184 | `mAlternativeCharCodes` from the child | complete, no variants found (weak lead) | code |
| 2081969 | CoalescedInputFlusher without a strong reference | complete, no variants found | code: other raw `BrowserChild*` listed |
| 2082192 | response body streams extracted on the wrong thread | complete, no variants found | diff; other streams shared across threads not searched |
| 2082994 | input dispatch marked as able to run script | complete, no variants found | code |
| 2084649 | embedding frameloader of BrowserParent | complete, no variants found | code |
| 2084673 | mojo dead proxies | complete, no variants found | code: node controller messages |
| 2085528 | page swap entry sent to the wrong process | complete, no variants found | code |
| 2085992 | caches not cleared on tracking protection changes | complete, no variants found (weak lead) | code |
| 2086254 | cancel-content epoch without a BrowserChild | complete, no variants found | diff |
| 2087997 | preloads used for something else | complete, no variants found | code: all consumers |
| 2090900 | document viewer set up twice | complete, no variants found | code of `SetupNewViewer` |
| 2091272 | Sanitizer name hash | complete, no variants found | diff |
