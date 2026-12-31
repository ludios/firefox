# origin-policy-ipc: findings

HEAD is `d126de8347ce` (`prime`). Reproducers are in `/tmp/secvar/work/origin-policy-ipc/{pp,lna,nav,css}`; each is a `run.sh` that starts a local server and a headless Firefox with a throwaway profile. They ran `~/tmp/ffperf-dev/obj-perf`, BuildID 20261225024940. The test hosts are plain http, so `dom.securecontext.allowlist` makes them secure contexts in `pp`, `lna` and `css`; real attacks would use https.

Findings 1, 2, 3, 4, 9 and 10 need only web content. The others need a compromised content process.

## 1. A document in a `<frame>` gets no permissions policy: a denied iframe can use the camera, microphone and location that the user gave the top site

- **Rating:** CONFIRMED, reproduced with web content only.
- **Severity guess:** high. An ad or widget in a cross-origin `<iframe>` without `allow=` gets a microphone stream and a position with no prompt, if the user stored those permissions for the top site. Without a stored permission, the state is `prompt` instead of `denied` and the request waits for an answer.
- **Original fixes:** bug 2090966 (0b6b8509d434, inheritance computed for the `src` origin only), bug 2084457 (ae8a391ae645, `<object>`'s container policy not stored for same-process loads), bug 2088329 (76cb34096da9, check skipped for non-HTML documents). This gap is older than all three; none of them handles `<frame>`.
- **Variant:** `GetPermissionsPolicyFromElement`, dom/base/Document.cpp:4397:

        if (auto* iframe = HTMLIFrameElement::FromNodeOrNull(aElement)) {
          return iframe->PermissionsPolicy();
        }
        if (!HTMLObjectElement::FromNodeOrNull(aElement) &&
            !HTMLEmbedElement::FromNodeOrNull(aElement)) {
          return nullptr;
        }

  For an `HTMLFrameElement` this is null, so `Document::InitPermissionsPolicy` (4431) inherits nothing and every feature is allowed, as in a top-level document. For a `<frame>` in another process, `HTMLFrameElement` also never sends `SetContainerPermissionsPolicy`, so the load info has no policy and `InitPermissionsPolicy(AsVariant(Nothing{}))` runs (read, not tested).
- **Path:** top site embeds `<iframe src="https://ad/x">`; /x is `<frameset><frame src="/inner"></frameset>`; /inner calls `getUserMedia` or `getCurrentPosition`; `PermissionsPolicyUtils::IsFeatureAllowed` returns true; the permission is looked up for the top site, because of permission delegation, and is granted.
- **Reproducer:** `pp/run2.sh NAME 8763` (the port must match `pp/perms.txt`; permissions granted only to victim.test, attacker.test in the iframe):

        iframe-in-iframe  denied   denied   error1:User denied geolocation prompt  NotAllowedError
        frame-in-iframe   granted  granted  position                               stream

  `pp/run.sh` (nothing granted) gives `prompt` for the frame and `denied` for the others.
- **Tried to refute:** a direct iframe, a nested iframe, `<object>`, `<embed>`, blob:, about:blank child, srcdoc, `document.open`, SVG, `javascript:` and XSLT result documents are all denied correctly. Only `<frame>` escapes. `document.fullscreenEnabled` stays false, so fullscreen isn't affected.
- **Fix:** treat `HTMLFrameElement` like `<object>` in `GetPermissionsPolicyFromElement`; have it store a container policy for its BrowsingContext as `HTMLIFrameElement::BindToBrowsingContext` does; and make a content subframe that has no container policy fail closed, i.e. deny features whose default is `self` unless it is same-origin with its parent. The last also covers finding 3's parent-side check.

## 2. `navigation.activation.from.url` gives a web page the final URL of a cross-origin redirect

- **Rating:** CONFIRMED, reproduced with ordinary web content (no compromised process) in a build of this fork (`~/tmp/ffperf-dev/obj-perf`, BuildID 20261225024940).
- **Severity guess:** high. Any page can read the full URL, with query and fragment, to which another site redirects the user. Such URLs hold OAuth codes, user ids and signed storage URLs. Works in an iframe, and `ReplaceLoading...` runs before the X-Frame-Options check, so a popup or the top-level tab should work for pages that can't be framed (not tried).
- **Original fix:** bug 2080493, 6ac1c6aa3819 (2026-11-24), "Tweak navigation.activation.from initialization". It replaced a comparison of the URIs of the two entries with a comparison of the *principal of the current document* and the URI of the new entry. **The fix introduced this.** Before it, `CheckSameOriginURI(currentURI, previousURI)` failed here.
- **Variant:** two halves.
  - `PreviousSessionHistoryInfo::CreateValidatedPreviousEntry` (docshell/shistory/SessionHistoryEntry.cpp:1475) assumes that `mActiveEntry` describes the current document:

        if (isReload || (aPreviousDocumentPrincipal &&
                         aPreviousDocumentPrincipal->IsSameOrigin(currentURI))) {
          return Some(PreviousSessionHistoryInfo(aPreviousEntryForActivation->Info()));

  - `CanonicalBrowsingContext::ReplaceLoadingSessionHistoryEntryForLoad` (docshell/base/CanonicalBrowsingContext.cpp:848) breaks that: `loadingEntry->ReplaceInfo(&newInfo);` changes the entry in place. For a reload, and for a refresh to the same URL, the loading entry *is* `mActiveEntry`, and the load hasn't committed yet.
- **Path:**
  1. attacker.test/r calls `location.reload()`. `NotifyOnHistoryReload` -> `CreateLoadInfo(mActiveEntry, Reload)` puts `mActiveEntry` itself in `mLoadingEntries`.
  2. The server answers with a redirect to victim.test/go, which redirects to victim.test/secret?uid=12345.
  3. `DocumentLoadListener::DoOnStartRequest` -> `ReplaceLoadingSessionHistoryEntryForLoad` writes the final URL into `mActiveEntry`.
  4. The load doesn't commit: the response is a 204, or the page calls `window.stop()` a few ms after the reload.
  5. The page calls `location.replace('/2')`. `CreateLoadingSessionHistoryEntryForLoad` compares the current document (attacker.test) with /2 (attacker.test), and sends the info of `mActiveEntry` (victim.test).
  6. `Navigation::CreateNavigationActivationFrom` (dom/navigation/Navigation.cpp:2345) makes an entry of it because the type is `replace`. /2 reads `navigation.activation.from.url`.
- **Reproducer:** `/tmp/secvar/work/origin-policy-ipc/nav/run.sh MODE PORT`. With MODE `204`:

        REPORT {"type":"replace","from":"http://victim.test:8741/secret?uid=12345", ...}

  With MODE `race` (victim page is a normal 200 HTML page, the attacker's frame calls `window.stop()` N ms after the reload), each N from 8 to 44 that the test got to leaked the URL; 0 and 4 didn't. So the race is easy to win, and a failed attempt only costs one iframe.
- **Tried to refute:** the content side only requires type `replace`, not transient, and a non-null principal. `NavigationHistoryEntry::GetUrl` only looks at the referrer policy of the attacker's page. Nothing restores the entry when a load is cancelled (`RemoveLoadId` / `mLoadingEntries.RemoveElementAt` only drop the reference). Downloads don't take this path (`ParentProcessDocumentOpenInfo` disconnects before `DoOnStartRequest`).
- **Fix:** both of
  1. In `CreateValidatedPreviousEntry`, also require that the previous entry's own `GetURIOrInheritedForAboutBlankOrSrcdoc()` is same-origin with the previous document, or simply keep the old `CheckSameOriginURI(currentURI, previousURI)` in addition to the new check. (Small, closes the leak.)
  2. Don't change the entry of a document that is still there: in `ReplaceLoadingSessionHistoryEntryForLoad`, if `mLoadingEntries[i].mWasActiveEntry` (from bug 2099873) or `loadingEntry == mActiveEntry`, put a new `SessionHistoryEntry` with the new info in `mLoadingEntries[i]` and in the load id table, and let `SessionHistoryCommit` swap it in. This also removes the wrong "current" entry that a later reload, session restore and the back button use.


## 3. The parent-side Local Network Access check uses the policy of the iframe's `src`, not of the document that was loaded

- **Rating:** CONFIRMED, reproduced with web content only.
- **Severity guess:** moderate. A third-party document reaches `http://127.0.0.1` or the local network with the permission that the user gave the top site, or gets a prompt where it should be denied.
- **Original fix:** bug 2090966 (0b6b8509d434). It added stage 2 of the inheritance, which runs for the document that was really loaded, but only in `Document::InitPermissionsPolicy` in the content process.
- **Variant:** `LNAPermissionRequest::RequestPermission`, netwerk/base/LNAPermissionRequest.cpp:149, line 191:

        if (fpInfo->mInheritedDeniedFeatureNames.Contains(featureName)) {

  That list is stage 1, computed for the origin of `src`. Nothing in the content process checks `local-network` or `loopback-network`. If `fpInfo` is `Nothing`, the code assumes a top-level document; a `<frame>` (finding 1) gives `Nothing` too.
- **Path:** the top site has a same-origin iframe that redirects or navigates to another origin. `self` is the default, so stage 1 denies nothing; the cross-origin document's `fetch()` goes to `RequestPermission`, passes, and `CheckPromptPrefs()` finds the top site's permission. This route needs an embedder with such a same-origin iframe; the `<frame>` route needs nothing from the embedder and works from any denied third-party iframe.
- **Reproducer:** `lna/run.sh b 8773`:

        REPORT ?direct TypeError: NetworkError when attempting to fetch resource.
        REPORT ?iframe-in-denied-iframe TypeError: NetworkError when attempting to fetch resource.
        REPORT ?via-same-origin-src local secret
        REPORT ?frame-in-denied-iframe local secret

- **Fix:** in the parent, run stage 2 (`PermissionsPolicy::InheritPolicy(const PermissionsPolicyInfo&)`) for the principal of the requesting document, or have the content process compute the answer when it creates the document and store it on the WindowContext as an owner-only field. Treat a missing policy on a BrowsingContext that isn't top as denied. A document's own `Permissions-Policy` header is ignored here too (that header is behind a pref which is off).

## 4. Three fixes of this group are backed out at HEAD

- **Rating:** CONFIRMED (reverts and the code at HEAD read; the bugs themselves not reproduced).
- **Severity guess:** moderate for 2072541 and 2056124; 2087711 unknown.
- **Bug 2072541** (3d08f8c4978b, test 0fe182ffd171), both reverted by e3b001482937 on 2026-12-15. The subject of the revert names only the test, so this is easy to miss. At HEAD, `LoadInfo::LoadInfo` (netwerk/base/LoadInfo.cpp, around 277) clones the document's `CookieJarSettings` only if it has a window, and `AntiTrackingUtils::ComputeIsThirdPartyToTopWindow` doesn't set `IsInThirdPartyContext` for loads without a BrowsingContext. By its commit message and test, a third-party document that is detached can send a prefetch with *unpartitioned* cookies. That is a cookie partitioning bypass for any third-party iframe.
- **Bug 2056124** (a4513c7e4835, e849fd7b20b9, 556cabe30391, dbaaf9c45aee, c554659dd172, 40de5fc62088, e3b0831fecce), all reverted by e934da4ae286 on 2026-12-15 for wpt failures. `ScriptLoader::TryUseCache` (dom/script/ScriptLoader.cpp:1324) checks content policy but not CORP/COEP for a hit in the in-memory script cache. The cache is on in Nightly builds only (`dom.script_loader.experimental.navigation_cache`), and holds only https scripts. The backed-out patch hardcodes `requestIncludesCredentials=false` (its TODO names bug 2095687), so it doesn't cover `credentialless` even when it relands.
- **Bug 2087711** (a2b50b324e20), reverted by 796c8ea6aee2 on 2026-12-17 for wpt failures. The XHR, WebSocket and importScripts channels of workers don't carry the worker's third-party context. 2072541 would have covered some of these through the partition key, but it is out too. I didn't trace the effect on cookies.
- **Fix:** watch for the relands, or cherry-pick 3d08f8c4978b into the fork. Its revert names failures in `browser_downloads_jsonview.js`; find out first whether the fix or only its test causes them.

## 5. `SandboxFlags` and `InitialSandboxFlags` can be set by any process in the BrowsingContextGroup

- **Rating:** CONFIRMED by reading. Needs a compromised content process.
- **Severity guess:** moderate. The process of a sandboxed cross-origin frame, or of an opener, removes the sandbox of its own frame or of another site's `<iframe sandbox>` in the same group.
- **Original fix:** bug 2090762 (0e2d53af107a), which made `LanguageOverride` parent-only.
- **Variant:** docshell/base/BrowsingContext.h:170 and 173:

        FIELD(SandboxFlags, uint32_t, {.mCanSet = CanSet::Unrestricted})
        FIELD(InitialSandboxFlags, uint32_t, {.mCanSet = CanSet::Unrestricted})

- **Path:** `ContentParent::RecvCommitBrowsingContextTransaction` -> `Transaction::CommitFromIPC` -> `ValidateOne` allows it. The parent then uses the value: `CreateDocumentLoadInfo` (netwerk/ipc/DocumentLoadListener.cpp:176) puts `EffectiveSandboxFlags(aBrowsingContext->GetSandboxFlags(), ...)` into the load info, and the next document takes its flags from there. nsExternalHelperAppService, StorageAccessAPIHelper, AntiTrackingUtils and `BrowsingContext::IsSandboxedFrom` read the field too.
- **Tried to refute:** a process can't name a context outside its groups (`ParamTraits<MaybeDiscarded<BrowsingContext>>`), so this stays within one group.
- **Fix:** a custom `CanSet` that allows the parent process, the embedder's process, and the creator of a new top-level context while it is still being initialized. The legitimate writers are nsFrameLoader.cpp (embedder), nsWindowWatcher.cpp (creator) and `CanonicalBrowsingContext::ReplacedBy` (parent).

## 6. Any window can downgrade its top-level page to http

- **Rating:** CONFIRMED by reading. Needs a compromised content process.
- **Severity guess:** moderate/low. A compromised third-party iframe adds a session exception for the top page's site and reloads that page over http with a system principal, so a network attacker can read and change it. HSTS sites should still be upgraded (not checked).
- **Original fix:** bug 2102367 (4d69340b309d), missing ownership checks in WindowGlobalParent and BrowserParent.
- **Variant:** `WindowGlobalParent::RecvReloadWithHttpsOnlyException`, dom/ipc/WindowGlobalParent.cpp:1794. It takes `BrowsingContext()->Top()->GetCurrentURI()`, adds `https-only-load-insecure` for it and loads it with http. It doesn't check that the sender shows the HTTPS-Only error page. Compare `DoAddCertException`, which only works from the parent's own record of a failed load (`GetFailedChannel()`).
- **Fix:** require something the parent knows by itself, e.g. that this window's last load failed and was replaced by the HTTPS-Only error page. Requiring the top window alone may break the error page in a subframe, which the use of `Top()` seems meant for.

## 7. `HttpChannelParent::DoAsyncOpen` believes a content process that says it is the system principal

- **Rating:** CONFIRMED by reading. Needs a compromised content process.
- **Severity guess:** moderate. It undoes the check that it is part of.
- **Original fix:** bug 2045704 (c238e4215cd4, 2026-10-13; not in this group). It rejects document, subdocument and object loads over PHttpChannel, "to prevent forged navigation attacks".
- **Variant:** netwerk/protocol/http/HttpChannelParent.cpp:504:

        nsIPrincipal* loadingPrincipal = loadInfo->GetLoadingPrincipal();
        bool isSystemPrincipal =
            loadingPrincipal && loadingPrincipal->IsSystemPrincipal();

  `loadInfo` is deserialized from the content process's `LoadInfoArgs`, and nothing validates the principal, so sending a system `requestingPrincipal` skips the rejection.
- **Fix:** validate the loading principal against the process (`ValidatePrincipal` with `AllowSystemIfLoaded`) before the exemption, or drop the exemption for web remote types.

## 8. No embedder check on the container permissions policy and referrer policy messages

- **Rating:** CONFIRMED by reading. Needs a compromised content process.
- **Severity guess:** low/moderate.
- **Original fixes:** bug 2090966 (0b6b8509d434) and bug 2102367 (4d69340b309d).
- **Variant:** `ContentParent::RecvSetContainerPermissionsPolicy` (dom/ipc/ContentParent.cpp:8095) and `RecvSetReferrerPolicyForEmbedderFrame` (8124) accept any context of the group. `RecvDiscardBrowsingContext` uses `CheckBrowsingContextEmbedder` (7012).
- **Effect:** a frame gives itself the policy that its embedder denied. In the content process that gains little, as the process is compromised already; but for Local Network Access (finding 3) this is the only check. The referrer message defeats the redaction of `ancestorOrigins`.
- **Fix:** call `CheckBrowsingContextEmbedder` in both.

## 9. `@import`ed stylesheets from the in-memory cache skip the CSP of the document that reuses them

- **Rating:** CONFIRMED, reproduced with web content only.
- **Severity guess:** low. The key includes the partitioned principal, so it takes another document of the *same* origin, without that CSP, in the same process.
- **Original fix:** bug 2091703 (468125fee170), a CSP check when a module script is reused from the module map.
- **Variant:** `Loader::LoadChildSheet` (layout/style/Loader.cpp, from 2099) calls `CheckContentPolicy` for a child only while its parent is parsed. `Loader::CreateSheet` (973) clones a complete sheet from `SharedStyleSheetCache` with its children, and `SheetLoadDataHashKey::KeyEquals` (156) doesn't compare CSP.
- **Reproducer:** `css/run.sh b 8752`; /csp has `style-src` with its own origin only, and links a same-origin sheet that imports one from another site:

        /csp?k=cold1 import=false ...
        /csp?k=warm1 import=true  ...    (after a document without CSP loaded the same sheet)

- **Tried to refute:** a cross-origin sheet linked directly, a redirect to one, scripts and images are all blocked when warm.
- **Fix:** on a hit in `CreateSheet`, walk the child sheets and run `CheckContentPolicy` on each `GetSheetURI()`; on a rejection, treat it as a miss.

## 10. Stylesheets and images from the in-memory caches skip the CORP/COEP check

- **Rating:** CONFIRMED, reproduced with web content only.
- **Severity guess:** low. A `require-corp` document gets a cross-origin sheet or image without CORP if a document of the same partition and process loaded it before. Cross-origin isolated pages have their own processes, where every document has COEP, so this doesn't put such resources next to a SharedArrayBuffer timer.
- **Original fix:** bug 2056124, which covers scripts only (and is backed out, finding 4).
- **Variant:** `Loader::CreateSheet` (layout/style/Loader.cpp:973) and `ShouldLoadCachedImage` (image/imgLoader.cpp:715), which checks content policy and mixed content only. Nothing in layout/style or image mentions CORP or the embedder policy.
- **Reproducer:** same run as finding 9: `/coep?k=cold2 import=false crosscss=false img=false`, `/coep?k=warm2 import=true crosscss=true img=true`.
- **Fix:** use the static `ProcessCrossOriginResourcePolicyHeader` helper that 556cabe30391 extracts, with the response's CORP header kept in `SubResourceNetworkMetadataHolder` and `imgRequest`. Do all three caches at once.

## 11. Reloads replace the info of only one of several copies of a session history entry

- **Rating:** LIKELY. Missing link: I didn't run it; the state after the commit is from reading.
- **Severity guess:** low (wrong "same document" decision in traversal; a session history entry that describes another origin's document).
- **Original fix:** bug 2104521 (7b6ce4faf6aa), which keeps copies with the same entry ID in sync.
- **Variant:** `CanonicalBrowsingContext::ReplaceLoadingSessionHistoryEntryForLoad` (docshell/base/CanonicalBrowsingContext.cpp:848), the same line as in finding 2. If an iframe's entry was copied into several root entries, only one copy gets the new info, and committing a reload doesn't sync the others. `ReplaceActiveSessionHistoryEntry` (1844, `history.replaceState`) also updates one copy, which is only a correctness problem.
- **Fix:** finding 2's fix 2, plus `ForEachReplicatedEntryOf` when the new entry is swapped in.

## 12. Session history messages without an ownership check

- **Rating:** CONFIRMED by reading. Needs a compromised content process.
- **Severity guess:** low (deletes other sites' history and BFCache entries in the same tab; no disclosure).
- **Original fixes:** bug 2096519 (7cc1e30d889b) and bug 2102367 (4d69340b309d).
- **Variant:** dom/ipc/ContentParent.cpp: `RecvRemoveFromBFCache` (7842), `RecvRemoveDynEntriesFromActiveSessionHistoryEntry` (7926), `RecvRemoveFromSessionHistory` (7934), `RecvConsumeHistoryActivation` (7959) don't check `IsOwnedByProcess(ChildID())`.
- **Fix:** add the check; let the embedder through where a frame is being removed.

## 13. Other synced fields that any process of the group can set

- **Rating:** CONFIRMED by reading. Needs a compromised content process.
- **Severity guess:** low.
- **Original fix:** bug 2090762 (0e2d53af107a).
- **Variant:** `IsCaptivePortalTab` (docshell/base/BrowsingContext.h:159) is `Unrestricted`, and `nsHttpChannel::InitTransaction` gives such a tab Local Network Access. It should be `ParentOnly`, like the `IsAppTab` field above it. Also lax, with smaller or unknown effects: `WindowContext::EmbedderPolicy`, `UserActivationStateAndModifiers`, `OnePermittedSandboxedNavigatorId`, `ForceEnableTrackingProtection`, `IsPrinting`, `UseGlobalHistory`, `HasRestoreData`, `IsDocumentPiP`, `Closed`, `HasSessionHistory`, `TimezoneOverride`, `MediumOverride`.
- **Fix:** go through every `Unrestricted` field once and give each its narrowest writer.

## Weak leads

- `CookieStoreParent::GetRequestOnMainThread`: `aPartitionedOriginAttributes` from content isn't checked (`aOriginAttributes` is), so a compromised process may read its own site's cookies of another container or of private browsing. Related to upstream bug 2064204.
- `ValidatePrincipalCouldPotentiallyBeLoadedBy` ignores OriginAttributes (known: FIXME bug 2064204), so no principal check separates containers or private browsing.
- `BackgroundParentImpl::RecvCreateMIDIPort` / `RecvCreateMIDIManager`: no permission check in the parent; `aSysexEnabled` and the port info come from content. Compare CamerasParent, which checks.
- `SessionStorageManagerParent::RecvClearStorages` (dom/storage/StorageIPC.cpp:1432): any process can clear any origin's session storage in any tab.
- `SessionStorageCacheParent` and the legacy LocalStorage cache constructor don't tie `aOriginKey` to the principal; the fix of upstream bug 2043810 has to check the key too.
- `FetchParent::RecvFetchOp`: `interceptionTriggeringPrincipal`, `associatedBrowsingContextID` and `isThirdPartyContext` aren't validated.
- `CacheStorageParent::AllocPCacheOpParent`: an invalid op type from content reaches `MOZ_CRASH` in the parent.
- `CreateValidatedPreviousEntry` returns the entry unconditionally for reloads, so a reload that redirects to another site can hand that site's process the previous entry's info.
- `BrowserParent::RecvOnLocationChange` / `RecvOnStateChange` pass principals, document URI and policy container from content to the frontend unvalidated; `RecvUpdateDocumentURI` rejects only cross-origin http(s).
- `BrowserParent::RecvInvokeDragSession` (source window contexts), `RecvShowCanvasPermissionPrompt` (`aOrigin`), `RecvRegisterProtocolHandler` (`aDocURI`), `WindowGlobalParent::RecvSetSiteIntegrityProtected` (`aSourceURI`): values from content are used unchecked.
- `ContentParent`: `RecvNotifyMedia*`, `RecvAddOrRemovePageAwakeRequest`, `RecvUpdateRemotePrintSettings`: no ownership check; `RecvWindowClose` / `RecvWindowFocus` / `RecvRaiseWindow` take the caller type from content.
- The image cache isn't cleared when tracking protection or URL classifier settings change or Safe Browsing updates (bugs 2085992 and 2085708 do that for scripts and stylesheets).

## Every bug of the group

"Diff" means I read only the diff; "code" means I also read the code around it at HEAD and looked for siblings. The last nine rows (ten bugs, from 2054633 on) were named in the task but aren't in the group file.

| Bug | What it was | Result |
|---|---|---|
| 2042803 | macOS: disclaim inherited TCC rights for GPU/GMP processes | complete, no variants found (diff) |
| 2046233 | encoding of an encoding-switch reload could cross origins | complete, no variants found (diff) |
| 2055701 | CSP report leaked a service worker response's final URL | complete, no variants found (diff, plus other users of `GetUnfilteredURL`) |
| 2056124 | in-memory script cache skipped CORP/COEP | backed out, see 4; variant: see 10 (code) |
| 2067397 | system-principal blob URL data sent to any process | complete, no variants found (code) |
| 2072541 | windowless documents loaded with unpartitioned cookies | backed out, see 4 (code) |
| 2074773 | Cache API lost a response's credentials mode | complete, no variants found (diff, plus the other copies of `mCredentialsMode`) |
| 2078005 | odd characters in chrome: URLs | complete, no variants found (diff, plus `SubstitutingProtocolHandler::ResolveURI`) |
| 2078608 | test for bug 2075431 | not security (tests only) |
| 2080493 | `navigation.activation.from` for redirected loads | variant: see 2, introduced by this fix (code) |
| 2081952 | history accepted internal URLs that map to files, e.g. `moz-newtab-wallpaper:` | complete, no variants found (diff) |
| 2082043 | IndexedDB write operations and transaction state | complete, no variants found (code for the write ops) |
| 2083098 | process handle handling at child launch | not examined in depth: only skimmed the changed lines |
| 2083913 | worklet modules fetched through DOM Fetch objects | complete, no variants found (diff) |
| 2086440 | OriginAttributes of high-value permissions | complete, no variants found (code) |
| 2088338 | pages could move or resize mini windows | complete, no variants found (diff) |
| 2088546 | length of the randomization key from IPC | complete, no variants found (diff, plus all users of the key) |
| 2089699 | mojo ports message deserialization | complete, no variants found (code) |
| 2090122 | ServiceWorker objects kept their global after unlink | complete, no variants found (diff) |
| 2090662 | IndexedDB key extraction failures | complete, no variants found (code); fork commit a4dfeb65ab9d touches it and keeps the fix |
| 2090762 | `LanguageOverride` writable by content | variant: see 5 and 13 (code) |
| 2090797 | about: error pages could load in any process | complete, no variants found (diff) |
| 2090966 | permissions policy inherited for the wrong origin | variant: see 1, 3 and 8 (code) |
| 2091455 | flag to bypass the classifier on reload | complete, no variants found (diff) |
| 2093663 | parser-inserted script run when unsafe | complete, no variants found (diff) |
| 2094159 | fetch body stream closed on the wrong thread | complete, no variants found (diff) |
| 2094857 | script disk cache at shutdown | complete, no variants found (diff) |
| 2094861 | import maps after the module map was used | complete, no variants found (diff) |
| 2095494 | thread assertion in IndexedDB | complete, no variants found (diff) |
| 2096519 | entries of the wrong session history | variant: see 12 (code) |
| 2097449 | replace loads reused the old info | complete, no variants found (code) |
| 2097649 | secure cookie changes sent to insecure service workers | complete, no variants found (code) |
| 2098123 | telemetry for private browsing purges | not security (the diff has only a test) |
| 2098624 | strict-CSP telemetry | not security |
| 2099873 | reuse of the active entry | complete, no variants found (code) |
| 2100066 | document replaced during a load | complete, no variants found (diff) |
| 2100430 | separate type for imageset preloads | not security by itself; no missed switch in the diff |
| 2101117 | partition key of a popup's initial about:blank | complete, no variants found (code) |
| 2102005 | baseline CSP for system about:blank | complete, no variants found (diff) |
| 2102367 | ownership checks in WindowGlobalParent/BrowserParent | variant: see 6, 8 and 12 (code) |
| 2102602 | trailing dot defeated fingerprinting overrides | complete, no variants found (diff); the fork's `privacy.timezone_override` commits in nsRFPService.cpp don't weaken it |
| 2104521 | copies of an entry out of sync | variant: see 11 (code) |
| 2105253 | pending exception on AutoJSAPI init | complete, no variants found (diff) |
| 2054633 | worker debugger registration from content | complete, no variants found (diff) |
| 2072871 | Secure cookies in CookieStoreParent | complete; weak lead on partitioned attributes (code) |
| 2084457 | `<object>` container policy | variant: see 1 (code) |
| 2085708, 2085992 | script/style caches kept across classifier changes | weak lead on images (code) |
| 2087711 | workers' third-party context | backed out, see 4 (code) |
| 2088329 | policy check skipped for non-HTML documents | complete; see 1 for `<frame>` (code) |
| 2091703 | module map reuse skipped CSP | variant: see 9 (code) |
| 2096704 | WebTransport events on the wrong thread | complete, no variants found (code for the session proxy's delivery) |
| 2103045 | referrer sent when switching container | complete, no variants found (diff) |

## Checked and found adequate

SharedWorkerService, ClientManager/ClientSource/ClientHandle, ServiceWorker(Container/Registration)Parent, BroadcastChannelParent, CacheStorageParent and BoundStorageKeyParent (principals), IndexedDB factory, LSNG principal check, Quota parent, CookieServiceParent, CookieStoreSubscriptionService, WebTransport creation, LockManager, MLS, Notification, FileSystemManager; in ContentParent/WindowGlobalParent: `RecvWindowPostMessage`, blob URL registration, `RecvCreateWindow` triggering principal, `RecvLoadURIExternal`, `RecvSetCookies`, `RecvSetDocumentDomain`, `CloneDocumentTreeInto`, `RecvNewWindowGlobal`.
