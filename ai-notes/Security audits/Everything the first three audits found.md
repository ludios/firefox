# Known bugs from the three earlier audits

Nearly all of these have been fixed in the tree since; see `ai-notes/Security fixes that upstream lacks.md` in the tree ("Known holes that are left" are the exceptions) and `/home/at/tmp/secaudit4/fork-commits.txt`.

## Third audit (fixes of 2026-08-21 to 2026-10-02)

All 12 agents are done: this audit found **37 problems where a security fix was incomplete or the same mistake exists nearby**. We reproduced 18, 5 more in part, and 14 come only from reading the code. I read the code behind every finding.

It covers upstream commits from 2026-08-21 to 2026-10-02, the six weeks before the last audit's cutoff (380 security bugs, 468 commits). Upstream has all 37 weaknesses, and nothing on its main or autoland branches as of this morning fixes any. The last area, JS GC and wasm (46 bugs), had no findings. I haven't changed any code.

"Yes" below means we reproduced it.

## Reachable without a compromised process

| Severity | Problem | Where | Related bug | Reproduced |
|---|---|---|---|---|
| Moderate to high | Windows: a page and its worker change the same glyph width table without a lock (use-after-free) | [gfxDWriteFonts.cpp:638](gfx/thebes/gfxDWriteFonts.cpp#L638) | 2070264 | no |
| Moderate to high | An image map with `aria-owns` corrupts the accessibility tree; only matters with a screen reader or similar active | [HTMLImageMapAccessible.cpp:39](accessible/html/HTMLImageMapAccessible.cpp#L39) | 2061327 | crash yes, use-after-free not shown |
| High if the driver behaves as documented | macOS with Intel GPU: WebGL reads far outside a vertex buffer | [WebGLContextDraw.cpp:773](dom/canvas/WebGLContextDraw.cpp#L773) | 2061503 | only a harmless side effect |
| Moderate | Requests bypass a proxy or VPN that was just turned on, by joining an open direct connection | [nsHttpConnectionMgr.cpp:860](netwerk/protocol/http/nsHttpConnectionMgr.cpp#L860) | 2063020 | yes |
| Moderate | macOS: `blitFramebuffer` mixes stale GPU memory into the result | [WebGLFramebuffer.cpp:1680](dom/canvas/WebGLFramebuffer.cpp#L1680) | 2061499 | yes, on Linux with GL forced to 4.1 |
| Moderate upstream | Push notification icons skip the local network check. In this fork the icons never load, which hides the hole | [Declarative.cpp:173](dom/push/Declarative.cpp#L173) | 2001265 | missing icons only |
| Low to moderate | `getStats()` shows any page your local IP address, with default settings | [MediaTransportHandler.cpp:1677](dom/media/webrtc/jsapi/MediaTransportHandler.cpp#L1677) | 2059658 | yes, 10 of 10 |
| Low to moderate | A page gets around its storage quota by moving a folder | [FileSystemDatabaseManagerVersion001.cpp:1373](dom/fs/parent/datamodel/FileSystemDatabaseManagerVersion001.cpp#L1373) | 2058651 | yes |
| Low to moderate | A CSS `matrix3d` freezes all windows (software rendering on x86) | [rasterize.h:345](gfx/wr/swgl/src/rasterize.h#L345) | 2068434 | yes |
| Low to moderate | A trailing dot in the host gets an extension onto blocked sites | [WebExtensionPolicy.cpp:416](toolkit/components/extensions/WebExtensionPolicy.cpp#L416) | 2044525 | yes |
| Low to moderate | Worker canvas drawing races with texture teardown after the GPU process dies | [TextureClient.cpp:483](gfx/layers/client/TextureClient.cpp#L483) | 2068438 | no, only likely |
| Low by default | SoundTouch buffer overflow: only a tab crash with the wasm sandbox, a heap overflow in builds without it | [RateTransposer.cpp:237](media/libsoundtouch/src/RateTransposer.cpp#L237) | 2047723 | yes |

## Needs a compromised content process

| Severity | Problem | Where | Related bug | Reproduced |
|---|---|---|---|---|
| Moderate | The process turns off SameSite cookie protection | [HttpChannelParent.cpp:681](netwerk/protocol/http/HttpChannelParent.cpp#L681) | 2070633 | yes |
| Moderate | Any extension page loads in a web process; this fork's own fix 73b03e702a70 is incomplete | [nsDocShellLoadState.cpp:116](docshell/base/nsDocShellLoadState.cpp#L116) | 2069258 | loads yes, data access no |
| Moderate | Loads that claim to come from session history skip the parent's checks | [nsDocShellLoadState.cpp:1263](docshell/base/nsDocShellLoadState.cpp#L1263) | 2049792 | no |
| Moderate | Android: any address in the address bar, and the lock icon stays | [ReaderViewFeature.kt:297](mobile/android/android-components/components/feature/readerview/src/main/java/mozilla/components/feature/readerview/ReaderViewFeature.kt#L297) | 2058790 | no |
| Moderate | Android: camera without a prompt, if the app already has the permission | [GeckoViewPermissionParent.sys.mjs:38](mobile/shared/actors/GeckoViewPermissionParent.sys.mjs#L38) | leftover from the first audit | no |
| Moderate | Windows: the file picker leaks the user's login to a network server | [FilePickerParent.cpp:304](dom/ipc/FilePickerParent.cpp#L304) | 2068406 | no |
| Low to moderate | Extension messages with a forged sender address | [WindowGlobalParent.cpp:495](dom/ipc/WindowGlobalParent.cpp#L495) | 2057988 | no |
| Low | A dragged link becomes a `javascript:` bookmark without the dialog | [DataTransfer.cpp:1826](dom/events/DataTransfer.cpp#L1826) | 2066019, 2058417 | in part |

## Other
- **Moderate, but the pref is off:** a hostile PipeWire camera source makes the parent read out of bounds (partly reproduced).
- **Low to moderate:**
  - The elevated Windows updater writes and deletes a flag file in a folder the user controls (not run).
  - Survey answers can be linked to a client through the download token (not run).
- **Low, any page, reproduced:**
  - Crafted fonts stop painting for 11 to 19 seconds.
  - Nonces stay readable in `srcdoc` and similar documents.
  - Moving the caret up a line can hang the tab.
  - Five separate ways for a page to crash its own tab: `linear()`, the Navigation API, the script cache, the HTML parser, and selections across a slot.
- **Low, the rest (only the last one was reproduced):**
  - The font tracking table is used before it is parsed.
  - One malformed message ends the crash helper, and nothing restarts it.
  - Any Android app can send Fenix or Focus a forged crash.
  - The macOS colour picker doesn't check the string length.
  - The Windows maintenance service accepts network paths.
  - Three stream classes keep old offsets, but no caller triggers it.

## Backed-out fixes
Nothing is missing from the tree. The backed-out fixes for 2068336, 2072411 and 2068369 all came back in another form.

## Limits
- We ran nothing on Windows, macOS, Android or arm64, so findings there rest on reading or on Linux stand-ins.
- The browser tests used a build without assertions and without the 211 security commits that aren't on `prime` yet.
- Severities are our estimates.

## Next step
Should I start fixing these? I'd go in this order:
1. The image map, glyph table and Intel WebGL bugs, which are the possible memory problems.
2. The proxy bypass and the local IP leak, which any site can use today.
3. SameSite, then the other compromised-process findings.
4. The rest. Most of the fixes look small.

The first audit's session is still working on its own fixes and has taken on the second audit's, so I'd put mine on a separate branch.

The reports, including weaker leads and some ordinary bugs, are in `~/tmp/secaudit3/findings/`, and the test pages are in `~/tmp/secaudit3/work/`.

## Second and first audit

# Known bugs

Part 1: found by the second audit; since fixed in the tree, except as noted in "Known holes that are left". Details: `~/tmp/secvar2-2026-12-26/findings/*.md`.
Part 2: found by the first audit and fixed in the tree, unless noted.

## Part 1

You were right, there was more: 38 findings, 24 of them reproduced. The worst are a use after free in style sheets and a way for a compromised content process to read other sites' responses. The JIT group had none.

This covers the six weeks before the first audit's window (2 October to 13 November): 518 bugs, mostly restricted ones. I checked the tree with the first audit's 211 unlanded fixes included. I read the code behind every finding and it matches, but I didn't rerun the agents' reproducers. All but one also affect upstream, and nothing there had fixed any of them as of this morning.

## Reachable from an ordinary web page

| Finding | Where | Related bug | Reproduced |
|---|---|---|---|
| **High:** use after free of a style sheet's document or owner while it is being wrapped for JS | [StyleSheetInlines.h:14](layout/style/StyleSheetInlines.h#L14) | 2079687, 2081980, 2081982, 2089704 incomplete | crash, but GC timing was forced with privileged calls |
| **Moderate:** use after free when an inline handler has a syntax error and the DevTools Inspector is open | [EventListenerManager.cpp:1910](dom/events/EventListenerManager.cpp#L1910) | near 2068362 | yes, by calling the Inspector's function directly |
| **Low to moderate:** `mozCaptureStream()` can read media that was redirected through another site | [HTMLMediaElement.cpp:6832](dom/media/mediaelement/HTMLMediaElement.cpp#L6832) | sibling of 2050626 | yes |
| **Moderate at most:** `<svg:use>` runs handlers from forbidden nodes of a same-origin SVG | [SVGUseElement.cpp:437](dom/svg/SVGUseElement.cpp#L437) | 2080652, 2082327 incomplete | yes |
| **Low:** handlers in `<svg:use>` clones run once the clone is detached | [EventListenerManager.cpp:1136](dom/events/EventListenerManager.cpp#L1136) | 2082327 incomplete | yes |
| **Low to moderate:** a cached style sheet applies even if its `integrity` hash is wrong | [Loader.cpp:157](layout/style/Loader.cpp#L157) | near 2079209 | yes |

## Needs a compromised content process

| Finding | Where | Related bug | Reproduced |
|---|---|---|---|
| **High:** a forged request type returns other sites' full responses | [FetchParent.cpp:92](dom/fetch/FetchParent.cpp#L92) | 2045704 incomplete | yes |
| **Moderate to high:** WebGL can read another site's video frames (Windows, Android) | [WebGLParent.cpp:98](dom/canvas/WebGLParent.cpp#L98) | see report | no |
| **Moderate to high:** the parent opens a DLL path that a child names, so a network path can leak Windows credentials | [UntrustedModulesDataSerializer.cpp:132](toolkit/components/telemetry/other/UntrustedModulesDataSerializer.cpp#L132) | variant of 2057112 | no |
| **Moderate:** proxy and HTTP passwords reach every content process | [HttpChannelParent.cpp:1204](netwerk/protocol/http/HttpChannelParent.cpp#L1204) | 2061509 incomplete | yes |
| **Moderate:** a failed WebGL upload exposes stale GPU memory from other sites | [TexUnpackBlob.cpp:944](dom/canvas/TexUnpackBlob.cpp#L944) | variant of 2075815 | yes, software rendering only |
| **Low to moderate:** a process can overwrite any session history entry's state | [SessionHistoryEntry.cpp:1600](docshell/shistory/SessionHistoryEntry.cpp#L1600) | 2046558 incomplete | no |
| **Low:** an http page's process can write the https site's Secure cookies | [CookieServiceParent.cpp:345](netwerk/cookie/CookieServiceParent.cpp#L345) | 2054666 incomplete | no |

## Lower-ranked
- **Memory safety:**
  - WebXR layer use after free (reproduced; WebXR is off by default)
  - PipeWire screen capture race (libwebrtc has a fix)
  - MPRIS D-Bus objects left registered at shutdown
  - a WebGL texture size left stale after a failed upload (no trigger found)
- **Crashes:**
  - `#t=0,0.4` followed by `srcObject`
  - web console on a busy worker
  - inline table editing
  - a null module in the Windows DLL message
- **Prompts and private windows:**
  - long hosts are cut off in the storage access prompt and overflow the external app dialog
  - popup notifications no longer show the origin
  - links copied in private windows aren't marked private
  - link previews in private windows write to the normal disk cache
- **Local user:** `chrome:` pages blocked by enterprise policy open if the URL is percent-encoded.
- **Fork only:** a sandbox can get an outdated method through [CacheIR.cpp:1599](js/src/jit/CacheIR.cpp#L1599). It's memory-safe and very low severity.

The remaining low ones are only in the reports.

## Fix missing from `prime`
Upstream backed out **2072070** and never relanded it, so shared caches ignore most `Vary` headers (low, reproduced). Don't simply reland it: it caused bug 2080070, probably by revalidating on `Vary: Accept-Encoding`, so the new version should skip that header.

## Limits
- Nothing was run on Windows, macOS, Android or a real GPU.
- I haven't shown that a page alone can trigger the style sheet use after free.
- Some smaller fixes, including 27 of the 64 layout bugs, were only read as diffs.

## Next steps
I'd fix the style sheet bug and `FetchParent` first, then the Inspector bug, the WebGL uploads, the proxy passwords and the DLL path. I haven't changed, committed or reported anything.

**Should I start fixing these?** I'd make one commit per bug, on top of the other session's 211 unlanded commits because some touch the same files. I can also write a grouped list for Mozilla like last time.

The reports, with suggested fixes and reproducers, are in `~/tmp/secvar2-2026-12-26/`; start with `findings/`.

## Part 2

# Known bugs: already found on 2026-12-25/26 and fixed in this tree, unless noted

## First list

Written for: Mozilla engineers and their agents.

---

**Incomplete security fixes and their siblings, `mozilla-firefox/firefox` main at 878c1c96d855**

Found by reading fixes from the last 6 weeks. Each group states the consequence.
- **[CP]**: needs a compromised content process. Otherwise web content can reach it, unless the entry or group says so.
- **[R]** reproduced, **[P]** partly reproduced, no tag: from reading the code.
- **Backed out**: the fix was reverted and not relanded on main or autoland as of 2026-12-25.

## A. Memory corruption or disclosure
1. `nsHtml5TreeBuilder::SanitizerState`: raw `mParent`/`mBefore` survive between `streamAppendHTMLUnsafe` chunks; UAF. Sibling of 2105896. Pref `dom.template-for.enabled`, off. [R]
2. `MacIOSurfaceHelpers.cpp` `CopyFromLockedMacIOSurface`: heap over-read in the compositor. `reqCbCrHeight` is a `const` 0 changed by `const_cast` (UB), so the height check never fires; P210 is unchecked. NV16/P210 now fail, and `GetAsSurface` then dereferences null. 2050867 ineffective. [CP] [P]
3. `RenderMacIOSurfaceTextureHost::MapPlane`: unchecked strides reach SWGL. For 2 and 3, it's unproven that macOS allows such surfaces. [CP]
4. `ScopedCopyTexImageSource`, `WebGLFramebuffer::BlitFramebuffer`, `WebGLContext::BlitThroughColorLut`: internal draws fail while transform feedback is active, and unwritten GPU memory is marked initialised. 2094517 fixed only `TexImage`. [P: stale data not seen]
5. `cbs_av1_syntax_template.c`: `tg_start` may skip tiles; VAAPI/Vulkan surfaces aren't cleared. Stale data unproven.
6. `nsTextFrame.cpp` `ComputeDecorationInset`: uses an uninitialised `LineInfo` for a floating first letter. Geometry only. [R]
7. `nr_reg_register_callback`: OOM cleanup frees `&assoc` instead of `assoc`. 2092933 incomplete. Not reachable from a page.
8. 2094595 (baf898c5039e), max texture level of mutable textures: **backed out**.

## B. A compromised content process gets the user's secrets
9. `AutoCompleteParent.selectAutoCompleteEntry`, `FormAutofillParent`: the child supplies the entries and reports the selection; it gets saved addresses and card numbers. [CP] [R]
10. `PromptParent` "Prompt:Open": trusts `isTopLevelCrossDomainAuth`, `channel`, `authOrigin` and `promptPrincipal`; the URL bar shows another site and the child gets the password. [CP] [R]
11. `ContentPrefServiceParent`: reads, changes and deletes every site's prefs, including private browsing. [CP] [R]
12. `AboutReaderParent` `Reader:FaviconRequest`: reveals visited pages. [CP] [R]
13. `PdfJsParent`: gives stored signatures to any sender [R]; `_saveURL` offers to save any URL, loaded with the system principal. [CP]

## C. Camera, microphone, location or local network without permission
14. `Document.cpp` `GetPermissionsPolicyFromElement`: null for `<frame>`, so a denied iframe regains them through a nested `<frameset>`. [R]
15. `LNAPermissionRequest::RequestPermission`: uses the policy for the iframe's `src`, not for the document it redirected to. [R]
16. `WebRTCParent.checkRequestAllowed`, `CamerasParent` `HasCameraPermission`: the third-party limit depends on the child's `secondOrigin`. [CP] [P]
17. `ContentParent::RecvSetContainerPermissionsPolicy`: no embedder check; defeats 15's check. [CP]
18. `BrowsingContext` `IsCaptivePortalTab`: `CanSet::Unrestricted`, grants local network access. [CP]

## D. Cross-site data leaks and tracking
19. `CanonicalBrowsingContext::ReplaceLoadingSessionHistoryEntryForLoad`: changes the active entry before commit. Reload, cross-origin redirect, cancel, `location.replace()`: `navigation.activation.from.url` is the redirect target. Regression from 2080493. [R]
20. Same function: a reload updates only one of several cloned entries, so one can describe another origin's document. Sibling of 2104521.
21. 2087711 (a2b50b324e20): worker XHR, WebSocket and `importScripts` in third-party frames send unpartitioned cookies. **Backed out.** [R]
22. 2072541 (3d08f8c4978b), third-party context of windowless documents: **backed out**. Revert e3b001482937 names only the test.
23. 2056124, CORP/COEP for the in-memory script cache: **backed out**.
24. `css::Loader::CreateSheet`, `imgLoader` `ShouldLoadCachedImage`: memory cache hits skip CORP/COEP. Sibling of 23. [R]
25. `GeckoMediaPluginServiceParent::GetNodeId`: keyed by a 32-bit hash, origins never compared; colliding sites share DRM identity and storage.
26. 2054725 (b003f0d0f62a), origin check for GMP node IDs: **backed out**, and 1889169 now relies on that ID. `RecvGetGMPNodeId` needs it too. [CP]
27. `MFMediaEngineParent::RecvSetCDMProxyId`: attaches to another process's CDM. [CP]
28. `ContentParent::RecvSetReferrerPolicyForEmbedderFrame`: no embedder check; defeats `ancestorOrigins` redaction. [CP]
29. `forms.css` `select:-moz-autofill-preview`: fallback fonts change the height, revealing the previewed option before the user accepts. 2098817 incomplete. [R]
30. `DispatchAsyncHashchange`, `ServiceWorkerPrivate.cpp` `GetIPCInternalRequest`: expose the fragment directive. 2096069 incomplete. [R]
31. `nsRFPService::RandomizeElements`: an oversized `readPixels` view avoids canvas noise. Non-default prefs. [R]
32. `CacheFileContextEvictor::AddContext`: `||` should be `&&`; a second pending "clear site" is dropped. [R]
33. 2097985, marking images copied from Android private tabs as sensitive: **backed out**.

## E. CSP, Trusted Types and sandbox bypass
34. `EarlyHintPreloader::OpenChannel`: no policy container, so redirects skip CSP. Sibling of 2090938. [R]
35. `css::Loader` `CreateSheet`/`LoadChildSheet`: cached `@import` skips CSP. Sibling of 2091703. [R]
36. `StreamAppendHTMLUnsafe` (Element, ShadowRoot): no Trusted Types check. Pref as in 1. [R]
37. `BrowsingContext` `SandboxFlags`, `InitialSandboxFlags`: `CanSet::Unrestricted`; a process can unsandbox its own or a related frame. Sibling of 2090762. [CP]
38. `HttpChannelParent::DoAsyncOpen`: a claimed system principal skips the forged-navigation check (2045704). [CP]
39. `NS_IsProcFilePath`: `file:///tmp%2f..%2fproc/self/comm` gets past the `/proc` ban. 2100903 incomplete. [R]

## F. Spoofing of other sites or the browser UI
40. `AboutReaderParent`: caches an article for any URL, shown under that site's address. [CP] [R]
41. `LinkHandlerParent.setIconFromLink`: `originalURL` unchecked; replaces other sites' stored icons. [CP] [R]
42. `WebRenderBridgeParent::UpdateResources`: `OpAddRawFont` lacks `MatchesNamespace`; one process picks the font for another's text, or the UI's. [CP]

## G. Request smuggling and network downgrade
43. `nsHttpTransaction::HandleContentStart`: `Transfer-Encoding` without `chunked` plus `Content-Length` still reuses the connection. 2085814 incomplete. [R]
44. `nsHttpTransaction::Init`: body capped only if the child's `Content-Length` parses, and its `Transfer-Encoding` is accepted; desyncs shared HTTP/1 connections. 2087733 incomplete. [CP] [P]
45. `WindowGlobalParent::RecvReloadWithHttpsOnlyException`: sender not checked; any frame reloads the top page over http. [CP]

## H. Tampered updates, settings or installs
46. `pullStartupBundle`: verifies a deduplicated copy but stores the raw list, so `{id:"x"}, {id:"x", deleted:true}` stores `x` unsigned. Malicious server. [R]
47. Same function: no rollback check, and clients are registered from unverified metadata. [R]
48. `RemoteSettingsClient._importChanges`: an unreachable x5u chain wipes good data, allowing rollback. 2065762 incomplete. [R]
49. `RemoteSettings.worker.mjs` `importDumpIDB`: keeps the old signature, allowing rollback. [R]
50. Windows maintenance service `parseUpdaterArgs`/`StartUpdateProcess`: a quote in the caller's `argv[0]` shifts the arguments the SYSTEM updater sees. Local user. 2094455 incomplete. [P: parsing emulated]
51. macOS root updater, `updater.cpp` `NS_main`: accepts any apply-to directory for stage and replace. Local user; reaching the helper unproven.
52. NSIS `RemovePrecompleteEntries`: no `..` check, deletes outside the install directory. 2104208 incomplete.

## I. DevTools takeover, from a content process while a toolbox is open
53. `DevToolsProcessParent.#onTargetAvailable`: an unrelated tab's process becomes the toolbox's target. [R]
54. `fronts/object.js` `getAdHocFrontOrPrimitiveGrip`: a grip overwrites any existing front's form. [R]
55. `Front.manage`: async, so the actor ID check from 2099278 rejects a promise nobody awaits. [R]
56. `resource-command.js` `_onResourceUpdated` [R] and destroy: one target can change another's resources, for example to receive cookie edits.
57. `child-transport.js`, `worker-transport.js`: no packet prefix check. [R]
58. 2105883, 2105889, actor ID and message checks: **backed out**.
59. `commands-from-url.js`, `socket.js`: `port=1@127.0.0.2:9777` defeats the loopback check [R]; `type=worker` or a `remoteId` skips the confirmation. The user must open the URL.
60. `curl.js` `escapeStringWin`: `$(...)` in a copied command runs if pasted into PowerShell. Not run.

## J. Extensions reach protected sites
61. `ext-cookies.js`: reads and sets cookies of restricted, quarantined and guarded domains. [R]
62. `ext-menus.js` `onShown`: exposes page data on quarantined and guarded sites. [R]
63. `ExtensionDNR` `#checkHostHeader`, `WebRequest` `checkRestrictedHeaderValue`: allow Host rewrites to quarantined domains. 2092345 incomplete.
64. DNR, cookies, contextualIdentities, browsingData, contentScripts: no `canAccessContainer`. Pref off by default.

## K. More attack surface in the parent process
65. `LinkHandlerParent.setIconFromLink`: raster data labelled SVG passes, and the recently closed tabs menu decodes it in the parent. 2056460 incomplete. [CP] [P]
66. GTK `nsDragSessionSource` `GetDownloadDetails`/`CreateTempFile`: unsanitised file name; temp files reused by name suffix. 2105082 incomplete. [CP]

## L. Crashes, hangs and data loss
67. 2103842 (1129af0c23ef): printing an abspos table with `break-inside: avoid` hits the release assert from 2102306. **Backed out.** [R]
68. `mp4/Box.cpp` `Box::Box`: signed overflow check compiled out; a box size near INT64_MAX aborts the content process. Sibling of 2014872. [R]
69. `nsIFrame.cpp` `UpdateGeneratedContentTextIfNeeded`: null dereference when `content` changes on `::backdrop`. [R]
70. Endless layout: float in a 2-column box, in an abspos, in a short multicol container. Cause unknown. [R]
71. `FocusState::Update`: two focus targets that refer to each other loop forever under the lock, freezing the UI. [CP]
72. `MFMediaEngineParent` `RecvNotifyEndOfStream`, `RecvSetPlaybackRate`, `GetMediaEngineStream`; `MFMediaSource::NotifyEndOfStream`: null dereferences in the shared CDM process. [CP]
73. `RemoteMediaDataEncoderParent::RecvEncode`: null audio frames crash the encoder process. [CP]
74. `MediaParent` `RecvSanitizeOriginKeys`: clears every site's device ID keys. [CP]
75. `ContentParent` `RecvRemoveFromBFCache`, `RecvRemoveDynEntriesFromActiveSessionHistoryEntry`, `RecvRemoveFromSessionHistory`, `RecvConsumeHistoryActivation`: no ownership check; deletes other sites' history entries in the tab. [CP]

**Second list: more unfixed security bugs, `mozilla-firefox/firefox` main at 878c1c96d855**

Continues the first list (1 to 75), with the same groups and tags. Unlike there, most of these aren't variants of one recent fix; they came from reading the code around the fixes.
- **[CP]**: needs a compromised content process. **[EP]**: needs code running in the extension process. **[EXT]**: any extension. Otherwise web content can reach it.
- **[R]** reproduced, **[P]** partly reproduced, no tag: from reading the code. For [CP] and [EP] entries, that means that a test script in that process sent the forged message.

## A. Memory disclosure
76. `SharedContextWebgl::UploadSurface`: 2- and 3-byte formats (R8G8, A16, ...) upload from a pixel buffer with a row length for 4 bytes, so up to 512 KiB of never-written GPU memory lands in a readable canvas. Same function as 1991040. [CP]
77. `SharedContextWebgl::ReadInto`: `ReadPixelsPbo` returns void, so a failed readback counts as success and the unwritten buffer becomes the snapshot. From 1999048. [CP]
78. `WebGLContext::ValidateInvalidateFramebuffer`: checks the attachment list in memory shared with the content process, then gives the same memory to the driver. Pref `webgl.allow-fb-invalidation`, off. [CP]

## B. A compromised content process gets the user's secrets
79. `LoadInfoArgsToLoadInfo`, `HttpChannelParent::DoAsyncOpen`, `WebSocketChannelParent::RecvAsyncOpen`: the child's principals, origin attributes, tainting, security mode and result principal URI are used unchecked, so it can read authenticated responses of any site and open sockets with any `Origin`. [CP] [R; tainting, security mode and origin attributes only from reading]
80. `HttpChannelParent::RecvRedirect2Verify`: takes `LOAD_DOCUMENT_URI | LOAD_DOCUMENT_NEEDS_COOKIE` from the child, so the parent sends it all cookies of the redirect target and lets that site's service worker answer. [CP] [P: the parent takes the flags]
81. `HttpChannelParent::RecvOpenOriginalCacheInputStream`: gives out the cache entry of opaque responses. [CP] [R]
82. `ValidatePrincipalCouldPotentiallyBeLoadedBy`: accepts every `moz-extension:` principal from every process, so any site's process can open any extension's `storage.local`. [CP] [P: the principal is accepted]
83. `ParentAPIManager.recvCreateProxyContext`, `Hub.verifyEnv`: any web process can pose as a content script of any extension; reads `storage.session` too, reloads the extension, receives its `tabs.sendMessage`. `allowedContexts` is only enforced in the child. [CP] [R]
84. `SessionStorageManagerParent::AllocPBackgroundSessionStorageCacheParent`: no check of principal or origin key; reads and writes every site's session storage in every tab. Known in part (2043810). [CP]
85. `LoginManagerParent.fillForm`, `nsContextMenu` `initPasswordManagerItems`: "Use Saved Password" goes by `currentURI`, which the child sets; the other site's password is sent before the child compares origins. Two clicks. [CP] [R]
86. `SlicedInputStream::Serialize`: the receiver of `file.slice(0, 100)`, in another site's process, gets a descriptor of the whole file, or all of the data if it is small and in memory. [CP]
87. `ext-identity.js` `launchWebAuthFlowInParent`: redirect and start URL are only checked in the child; returns OAuth codes of any site, and opens `file:` and `about:` pages as system. [EP] [R]
88. `FormAutofillParent.searchAutoCompleteEntries`: trusts the child's `isSecure`, so an http: page gets saved cards. [CP] [R]
89. `CookieStoreParent::RecvGetRequest`: `aPartitionedOriginAttributes` is unchecked; a site's process reads that site's cookies in other containers, partitions and private browsing (not HttpOnly ones). [CP]
90. `AllocPBackgroundLSObserverParent`: observer IDs are a counter and the process isn't compared, so another process can take an origin's observer and get its storage events. [CP]
91. `BrowserParent::RecvOnLocationChange`: passes the child's content principals to the frontend, which uses them for permissions and as the triggering principal of what the user starts from the page. [CP]

## C. Location, permissions or local network without permission
92. `nsHttpChannel::UpdateCurrentIpAddressSpace`: the address space is stored on the browsing context, before commit. An empty iframe whose load of `http://127.0.0.1/` is blocked counts as local afterwards, so its `fetch()` gets through. Also: a 204 navigation, back/forward, a popup set back to about:blank, a `noopener` blob: popup, a page made by a service worker, Early Hints preloads. **Defeats Local Network Access from plain web content.** [R]
93. `ContentParent::RecvAddGeolocationListener`: no window, principal or permission; the position goes to any process that asks. [CP] [R]
94. `ContentParent::AllocPContentPermissionRequestParent`: the child names the site in the prompt, and gets its stored answer. Known in part (1501072). [CP] [R]
95. `pageInfo.js` `onNonMediaPageInfoLoad`: permissions go to the principal the child sent, not to the site shown. [CP] [R]
96. `HasCameraPermission` in `CamerasParent.cpp`: doesn't ask for what kind of device. **On a site that may always use the camera, its process can record the screen and all windows without a prompt.** `IsWindowCapturing` also takes a captured window for the screen with the same number. [CP] [P: the permission is stored]
97. `NetAddr::GetIpAddressSpace`, `IsIPAddrLocal`: `64:ff9b::192.168.1.1` (NAT64), `2002:c0a8:101::` (6to4), 64:ff9b:1::/48 and the NAT64 prefix that a network uses itself count as public. On such a network, a site reaches local devices without the prompt; behind DNS64, a domain with an A record for 192.168.1.1 is enough. [P: classification, in gtests]
98. `WebRTCParent` `prompt`: looks for blocked permissions in the child's `requestTypes`, not in the devices; and the child says whether an http: frame in an https: page is secure. [CP] [R]

## D. Cross-site leaks and tracking
99. `CacheOpParent::ProcessCrossOriginResourcePolicyHeader`: `caches.match()`, `cache.matchAll()` without a request, requests from `cache.keys()` and, for `credentialless`, every response after the first uncredentialed one skip CORP. [R]
100. A service worker without COEP can give a `credentialless` page opaque responses that it fetched with cookies. [R]
101. `Document::InitCOEP`: a cross-origin isolated page that navigates itself or a popup to a blob: URL, or a popup to about:blank, gets a document with `SharedArrayBuffer` but without COEP. [R]
102. IndexedDB `Database::GetBlob`: looks a blob up by its stream ID and ignores the range. A page that stores `blob.slice(2, 5)` of a blob from IndexedDB reads back a `Blob` of size 3 with the data of the whole original, and a cross-site frame that it posts this to gets the whole original too. [R]
103. `ContentParent::RecvStorageAccessPermissionGrantedForOrigin`, `RecvCompleteAllowAccessFor`: store a storage access grant for any pair of sites. Known in part (2014105). [CP] [R]
104. `NetErrorParent`: `Browser:AddTRRExcludedDomain` takes any host off DoH for good; `IPP:ContinueWithoutVPN` (from reading) drops the VPN for the tab; both without a click. [CP] [R]
105. `HttpBaseChannel::ProcessCrossOriginResourcePolicyHeader`: with COEP, any invalid `Cross-Origin-Resource-Policy` value, such as a misspelled one, lets the response load. [R]
106. `CacheFileContextEvictor::LoadEvictInfoFromDisk`: swaps origin and site, so a "clear site data" that was still running at shutdown is never finished. `CacheStorageService::ClearOriginInternal` stops at the first entry without a usable URL (from reading). [R]
107. `GeckoMediaPluginServiceParent::GetNodeId`: only recognises opaque origins as `null`, but gets `moz-nullprincipal:{...}`. Each sandboxed document with a CDM leaves a permanent store that clearing the site doesn't find. The salt is also written before the origin, so a crash in between has the same effect. [R, in gtests]
108. `ReaderMode.sys.mjs`: if the page redirects to another site, the first site's process gets that document, loaded as system. [CP]
109. `BlockedSiteParent`: takes the site from the location that the child reported, so a process can turn off Safe Browsing for any site until restart. [CP] [R]
110. `WindowGlobalParent::RecvReloadWithHttpsOnlyException`: the same for HTTPS-Only. Same function as 45. [CP] [R]

## E. Sandbox bypass
111. `nsWindowWatcher::OpenWindowInternal`: sets the sandbox flags after the popup's initial about:blank exists. A frame with `allow-scripts allow-same-origin allow-popups` calls `window.open()` and works through that document, without a sandbox. Undoes 1744352; regression from 543435. **Plain web content**, one click. [R]
112. `nsWindowWatcher::CreateLoadState`: uses the browsing context's flags as triggering flags, which lack those of a `CSP: sandbox`, so a CSP-sandboxed page whose popups may escape can start downloads. [R]
113. `Clients::OpenWindow`, `ClientOpenWindow`: a blob: page that a service worker opens in a new tab loses the worker's CSP. [R]
114. `nsFileChannel::Init`: puts the target of a link in place of its URL before the `/proc` check, so `file:///proc/self/exe`, `cwd`, `root` and `fd/N` load. Belongs to 39. [R]

## F. Spoofing
115. `link-preview-card.mjs` `render`: shows the page's own `og:site_name` instead of the domain. On by default. [R]
116. `WebRenderBridgeParent::SanitizeScrollData`: doesn't check the animation ids of scrollbars and of fixed, sticky and zoomed content; a process that guesses an id moves another process's scrollbar or parts of the browser UI. [CP]
117. `TaskbarTabsRegistry.findOrCreateTaskbarTab`: checks the start URL of the child's manifest but not its scope, so another site opens in the attacker's taskbar tab. [CP] [R, in a unit test]

## G. Request smuggling
118. `HttpChannelParent::DoAsyncOpen`, `RecvRedirect2Verify`: take a `Host` header from the child, so the parent caches another virtual host's response under the victim's URL. DevTools "Edit and Resend" sends `Host` too. [CP]
119. `nsHttpTransaction::ParseHead`: drops a carriage return at the end of a read, so `5\r` and then `0\r\n` give `Content-Length: 50`. Sibling of 2061501. [R]

## H. Files
120. `Factory::ValidateUnscaledFontDescriptor`: accepts any path on Windows and macOS, on Windows perhaps UNC paths too (not tried). 2086014 incomplete. [CP]
121. `ext-downloads.js` `download`: `file:` is only refused in the child; copies any file the user can read to the download folder. [EP] [R]
122. `curl.js` `generateCommand`: a header name from a multipart body can start with `@`, and curl takes `-H '@/path: x'` as a file whose content it sends to the site. The site chooses the body; the user must use "Copy as cURL" and run it. [R: the command]
123. `GeckoViewPdfJsParent`: no check of the sender; any process has the app load any URL with the parent's rights. Android. Sibling of 13. [CP]
124. `FileSystemWritableFileStreamParent`: a second `Close` releases the lock that another tab of the origin holds. [CP]

## J. Extensions
125. `ext-search.js` `getTarget`: no `canAccessTab`; navigates private tabs for extensions without private browsing access. [EXT] [R]
126. `AITabParent` `#currentPage`: takes the page from the child's `currentURI`. Pref off. [CP]
127. `ProxyMessenger` in `ExtensionParent.sys.mjs`: `sender.url` is that of the document that sent the message, but `sender.origin` and `documentId` come from the one that the frame shows when it arrives. An extension that trusts `sender.origin` can be fooled during a navigation.

## L. Crashes and hangs
128. `APZCTreeManager::BuildOverscrollHandoffChain`, `FindDoubleTapHandlerFor`: scroll parents or fixed targets that refer to each other loop forever, freezing the UI. Sibling of 71. [CP]
129. `DecoderTemplate::ProcessFlushMessage`, and the error tasks there and in `EncoderTemplate`: an error from before `reset()` closes the new configuration; null dereference. 2087196 incomplete. [R]
130. `VideoEncoder.configure()` a second time with only `displayWidth`: release assert in `Maybe::value()`. [R]
131. `ImageDecoder` on a GIF with a broken second frame in a stream that stays open: endless loop. [R]
132. `nsHtml5TreeOperation::AppendChildrenToNewParent` and the fallback of `opGetShadowRootFromHost`: miss cycles through shadow roots and template contents; stack overflow. 2091646 and 2055869 incomplete. [R]
133. `nsFirstLetterFrame::Reflow`: null child after a bidi split in a `<ruby>`. [R]
134. `nsBlockFrame::ApplyLineClamp`: writes float edges into a block line's union; wrong margins, no out-of-bounds access found. From 2104729. [R]
135. `nsBlockFrame::Reflow` `getClampPosition`: steps an exhausted iterator with `text-wrap: balance`. 2093675 incomplete. [R]
136. `CacheOpChild` (Cache API): a missing `return` after rejecting `caches.open()` for an actor that is gone; null dereference. From 1967540.
137. `FilterNodeSoftware`: evaluated recursively without a limit; `ctx.filter = "invert(1) ".repeat(20000)` overflows the stack. [R]
138. `Translator::DrawDependentSurface`: a recording for a cross-process paint can draw itself, which overflows the parent's stack. Recorded filter graphs with a cycle do the same. [CP] [R, in gtests]
139. `box-decoration-break: clone` with border and padding that fill the column or page: endless layout. [R]
140. `nsDocShell::ConfigureChannel`: for a history load, the entry's empty result principal URI replaces the one that `nsFileChannel::Init` set. Going back to a `file:` page that is a symlink kills the tab, since the parent registered the link's origin, not the target's. Not a security bug. [R]
141. `RemoteLazyInputStream::IPCWrite`: writes the start as 32 bits, `IPCRead` reads 64, so the receiver gets a closed stream. Hits slices that the parent process sends; not a security bug. [R, in a gtest]
142. 8000x8000 one-color GIF as a background with `background-size: 4px; image-rendering: pixelated`: `image_tiling.rs` makes a quad per repetition and tile; the process with WebRender used over 12 GB. [R]
143. One message crashes the parent process: Cache operations sent to `CacheStorageParent` and the other way round; `CamerasParent::RecvReleaseFrame` too often [R, in a gtest]; `IPCBlob` without a stream [R, in a gtest]; `DecryptingInputStream` with a bad block size or a stream that can't seek [R, in a gtest]; `continuePrimaryKey` on a unique cursor; `NeckoParent` alternative data for nothing; `DocumentLoadListener` object load for a window that is gone. [CP]
144. One message crashes the GPU process, or the parent process if there is none: `CanvasTranslator` before `InitTranslator`; external image ids in `CompositorManagerParent` and `RenderThread`; `TextureHost::Create`; `VideoBridgeParent::GetSingleton`; `SharedSurfacesParent::Add` with a small handle; WebGL command sizes in `WebGLQueueParamTraits.h`; blob, font and image updates for missing keys in `api_resources.rs` and `resource_cache.rs`; recorded events with operator `OP_COUNT` or a null path [R, in gtests]. [CP]
145. `JSStructuredCloneReader::readSavedFrameFields`: a saved frame can become its own parent through a back reference; walking the stack never ends. [CP] [R]
