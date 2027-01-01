# Fifth audit: incompletely fixed security bugs

On 2026-12-31 the user decided to publish the audits' reports with the fork. Still don't file bugs or search the web for them without asking.

Scans so far, by the date on which upstream landed the fixes:

| Scan | Range | Directory |
|---|---|---|
| 1 | 2026-11-13 to 12-24 | ~/tmp/secvar-2026-12-25 |
| 2 | 2026-10-02 to 11-13 | ~/tmp/secvar2-2026-12-26 |
| 3 | 2026-08-21 to 10-02 | ~/tmp/secaudit3 |
| 4 | 2026-07-10 14:22 UTC to 2026-08-21 14:22 UTC | ~/tmp/secaudit4 |
| 5 | 2026-05-29 14:22 UTC to 2026-07-10 14:22 UTC | ~/tmp/secaudit5 (this one) |

Not scanned: fixes that landed after the first scan had begun on 2026-12-24, and those before 2026-05-29.

337 bugs (408 commits), nearly all of them security bugs, in 13 groups, compared with `prime` 15afc8cb2a25 (from before the rebase of 2026-12-31). 54 findings, 34 reproduced. All are also in upstream main 249bbe33a9a0, and all are still in `prime` 47c7c42b9c82; no commit on upstream autoland up to d31384ed388c (2026-12-31) fixes one. Details, suggested fixes and a verdict for each bug, with how deeply it was examined: `Findings/GROUP.md`; 5A1 is the first finding there, 5A2 the second, and so on. Reproducers, which aren't in the repository: `~/tmp/secaudit5/work/GROUP/`.

Fixed on 2027-01-01 in f291cb7dcf14^..7f31d7851258, except 5A4, 5A7, 5G2, parts of 5A2, 5C8 and 5E3, and those that are only for Android (5B2, 5B3, 5B5 to 5B8, 5K3, 5K4). `Fixes/` has the details, also where a report was wrong about something.

Tested: yes = reproduced; part = only one half or a similar case was run; no = read only. Nothing was run on Windows, macOS or Android. [CP] needs a compromised content process.

| ID | Severity | Problem | Where | Related | Tested |
|---|---|---|---|---|---|
| **frontend-extensions-devtools** | | | | | |
| 5A1 | moderate, web, Debugger open | ` -> file:///` in a script's `data:` URL makes DevTools read local files | devtools/server/actors/source.js | 2027519, incomplete | yes |
| 5A2 | low-moderate, after a save in the Style Editor | a second local file, chosen by the page, is read into the page's style sheet | devtools/client/styleeditor/StyleSheetEditor.sys.mjs `linkCSSFile`, `updateLinkedStyleSheet` | 2038133 | yes |
| 5A3 | low-moderate, Marionette client | `sandbox: "system"` works without system access | remote/marionette/evaluate.sys.mjs, driver.sys.mjs `#execute` | 1579790, 2048198, 2035996 | yes |
| 5A4 | low, WebDriver client, pref off by default | classic commands aren't restricted to the session's container | remote/marionette/driver.sys.mjs | 2096809 | yes |
| 5A5 | low, BiDi client | `moz:profiler` screenshots show privileged pages | remote/webdriver-bidi/modules/root/moz/profiler.sys.mjs `start` | 1869522 | yes |
| 5A6 | low, Marionette client | `reftest:run` loads and pictures about: pages | remote/marionette/reftest.sys.mjs | 1579790, 2035996 | yes |
| 5A7 | low, extension | `menus.onShown` reveals parts of the URL with only the "menus" permission | browser/components/extensions/parent/ext-menus.js | 1420800 | yes |
| 5A8 | low, extension | a sandboxed page loads without its sandbox if its path is percent-encoded | toolkit/components/extensions/WebExtensionPolicy.cpp `IsSandboxPage` | 1685123 | yes |
| **platform-os-mobile** | | | | | |
| 5B1 | moderate, Linux [CP] | profile readable if `~/.config` is a symlink or the profile lies elsewhere | security/sandbox/linux/broker/SandboxBroker.cpp `SymlinkPermissions`, SandboxBrokerPolicyFactory.cpp | 2040177, 2040477 | yes |
| 5B2 | low-moderate, Android, web | Reader View's sanitizer keeps all elements and attributes except scripts, frames and event handlers; with an open redirect, another site's address is shown | mobile/android/android-components/components/feature/readerview/src/main/assets/extensions/readerview/readerview.js | 1903144, incomplete | part |
| 5B3 | low-moderate, Android, web | the address bar keeps the search terms after the page was replaced | mobile/android/fenix/.../components/toolbar/BrowserToolbarMiddleware.kt | 2046858 | part |
| 5B4 | low, Windows | no Zone.Identifier for dragged images and DevTools saves | widget/windows/nsDataObj.cpp `DropTempFile`, devtools/shared/DevToolsUtils.js `saveAs` | 1880253 | no |
| 5B5 | low, Android | inverted `isStateSaved`: prompts stay open after navigation | mobile/android/android-components/components/feature/prompts/.../PromptFeature.kt | 1842361 | no |
| 5B6 | low, Android | prompts stay above the private browsing lock screen | same file | 2039255, incomplete | no |
| 5B7 | low, Android | no delay against accidental taps in "open in app" and one download dialog | mobile/android/fenix/.../browser/applinks/AppLinksPromptFragment.kt | 2019664, 2049034 | no |
| 5B8 | low, Android | the real domain of a long host is cut off | mobile/android/fenix/.../CustomTabBrowserToolbarMiddleware.kt, ProtectionPanelHeader.kt, SubmenuHeader.kt | 2046858 | no |
| **network-storage** | | | | | |
| 5C1 | moderate, web | update checks of service workers load imported scripts in the script's own partition: one cookie jar for all sites | dom/serviceworkers/ServiceWorkerScriptCache.cpp `CompareNetwork::Initialize` | 2044028, 2036591 | yes |
| 5C2 | moderate, web | `turns:` session tickets are shared between sites and private windows, and stored on disk | dom/media/webrtc/transport/ipc/WebrtcTCPSocket.cpp `OpenWithoutHttpProxy` | 2044028, 2036591 | yes |
| 5C3 | moderate, web | early data under Happy Eyeballs skips the Local Network Access check | netwerk/protocol/http/HappyEyeballsConnectionAttempt.cpp `AdoptWinner` | 2040386, 2040697, 2045847 | yes |
| 5C4 | moderate, network observer | HTTPS-First looks up the host directly while the proxy isn't known yet (PAC, proxy extensions) | netwerk/protocol/http/nsHttpChannel.cpp `ComputeProxyDNSStrategy` | 2039707, incomplete | yes |
| 5C5 | low-moderate, web | WebSocket over an existing HTTP/2 connection to a private address is never checked | netwerk/protocol/http/nsHttpConnection.cpp `Activate` | 2040697 | yes |
| 5C6 | low-moderate, web | WebTransport isn't partitioned | netwerk/protocol/webtransport/WebTransportSessionProxy.cpp `AsyncConnectWithClient` | 2036591, 2044028 | yes |
| 5C7 | low, web | notification icons and CSP reports of workers have no partition key | dom/notification/Notification.cpp `LoadImageAndShow`, dom/security/nsCSPContext.cpp `SendReportsToURIs` | 2036591 | yes |
| 5C8 | low, web | a `Partitioned` cookie from script is sent beside an HttpOnly `__Host-` cookie | netwerk/cookie/CookieStorage.cpp `AddCookie` | 1966397, backed out | yes |
| 5C9 | low, web | DNS lookups of WebSockets and ICE servers aren't partitioned | netwerk/protocol/websocket/WebSocketChannel.cpp `DoAdmissionDNS`, dom/media/webrtc/transport/nriceresolver.cpp | 2036591 | yes |
| **js-gc-vm** | | | | | |
| 5D1 | low, needs a Debugger | scripts can lose their bytecode before it is pinned | js/src/debugger/Script.cpp (three methods) | 2050662, incomplete | yes |
| 5D2 | low, wrong result | a transplant empties live WeakRefs in the destination compartment | js/src/jsapi.cpp `JS_TransplantObject` | 2046893, incomplete | yes |
| **origin-policy-ipc** | | | | | |
| 5E1 | moderate [CP] | a failed `<object>` load gives the process a trusted handle to another site's channel | netwerk/ipc/DocumentLoadListener.cpp `TriggerRedirectToRealChannel` | 2013800, incomplete | yes |
| 5E2 | moderate, Android [CP] | push subscriptions of every site can be read, made and cancelled | mobile/shared/actors/GeckoViewPushParent.sys.mjs | 2049804 | no |
| 5E3 | low-moderate [CP] | a background tab can capture the pointer and gets the clicks | dom/ipc/BrowserParent.cpp `RecvRequestPointerCapture` | 2039452 | yes |
| 5E4 | low, privacy [CP] | every process is told the names and hosts of all purged cookies | dom/ipc/ContentParent.cpp, `COOKIES_BATCH_DELETED` | 2022382, 2034944 | no |
| **gfx-layers-webrender** | | | | | |
| 5F1 | moderate, Linux, web, denial of service only | a very large SVG or gradient border crashes the whole browser (elsewhere, by reading, the GPU process) | gfx/layers/wr/WebRenderMessageUtils.h, IpcResourceUpdateQueue.cpp `AddBlobImage` | 2084696, caused by the fix | yes |
| 5F2 | moderate [CP], hardware WebRender | unclamped dirty rect: images of other sites and of the browser's interface can be overwritten | gfx/wr/webrender/src/resource_cache.rs `update_image_template` | 2045407, 2049805 | no |
| **dom-markup-workers** | | | | | |
| 5G1 | low-moderate, web | violation reports and service worker updates skip the Local Network Access check | netwerk/base/LoadInfo.cpp, nsCSPContext.cpp, ReportDeliver.cpp, ServiceWorkerScriptCache.cpp | 1996495 | yes |
| 5G2 | moderate, web | a service worker sees the subresources of cross-origin style sheets | dom/serviceworkers/ServiceWorkerInterceptController.cpp | 1201160, backed out | yes |
| 5G3 | low, web | `clone()` of a Response breaks another that shares its body | dom/fetch/Response.cpp, Request.cpp, Fetch.cpp | 2005113 | yes |
| 5G4 | low | the sanitizer changes the browser's own shadow trees | dom/base/nsTreeSanitizer.cpp | 2049409 | yes |
| **dom-core** | | | | | |
| 5H1 | moderate-high, Windows [CP], macOS likely | the gamepad service is used from two threads without a lock | dom/gamepad/windows/WindowsGamepad.cpp | 2048795 | no |
| 5H2 | low [CP] | a serial port stays usable after its permission is revoked | dom/webserial/SerialManagerParent.cpp `CreateAndBindPortActor` | 2042781, 2043241 | no |
| 5H3 | low, 32-bit [CP] | accessible ids are cut to 32 bits | accessible/ipc/DocAccessibleParent.h `GetAccessible` | 2045392 | no |
| **gfx-canvas-image** | | | | | |
| 5I1 | **high**, Windows, web; elsewhere only when a font is installed meanwhile | a worker frees a downloaded font and changes the main thread's font table | gfx/thebes/gfxUserFontSet.h `SetPlatformFontEntry` | 2082451 and 2028879, incomplete | part, on Linux |
| **media-codecs** | | | | | |
| 5J1 | moderate, Linux with Vulkan video, likely | a failed decoder init frees the device, which shutdown then uses | dom/media/platforms/ffmpeg/FFmpegVideoDecoder.cpp `InitVulkanDecoder` | 2046660 | no |
| 5J2 | low-moderate, same, likely | images are freed while the GPU may still write to them | dom/media/platforms/ffmpeg/FFmpegVulkanVideoDecoder.cpp `InitCopyRingBuffer` | 2046660 | no |
| 5J3 | low, web | `node.buffer = null` during the drain crashes the tab | dom/media/webaudio/AudioBufferSourceNode.cpp | 2050988 | yes |
| 5J4 | low, web | a cut-off "Xing" tag makes a seek abort the tab | dom/media/mp3/MP3FrameParser.cpp | 2027160, incomplete | yes |
| 5J5 | low | HEVC picture sizes turn negative | dom/media/platforms/agnostic/bytestreams/H265.cpp `GetImageSize` | 2040522 | no |
| 5J6 | low, functional | WebRTC sends cropped frames from the wrong origin | WebrtcImageBuffer.h, VideoFrameConverter.h | 2048399 | no |
| **media-system** | | | | | |
| 5K1 | **moderate-high, web**, takes about 12 hours | use after free once the EME promise counter wraps to 0 | dom/media/eme/MediaKeys.cpp | 2045508, incomplete | yes |
| 5K2 | high, but only with `dom.paintWorklet.enabled` (off) | type confusion: the check of the fix never fails | dom/media/webaudio/AudioWorkletProcessor.cpp | 2042269, without effect | yes |
| 5K3 | low-moderate, Android, privacy | one DRM origin ID for all partitions | dom/media/ipc/RemoteCDMProxy.cpp | 2023699, backed out | no |
| 5K4 | moderate, Android | artwork of a media session is loaded with the system principal | widget/android/ImageDecoderSupport.cpp | 2044625 | no |
| **js-jit-wasm** | | | | | |
| 5L1 | low, web console open | leaving a for-in loop through `finally` crashes the content process during eager evaluation | js/src/frontend/BytecodeControlStructures.cpp | 2044831 | yes |
| 5L2 | wrong result only | `subarray().fill()` can return the parent array | js/src/jit/ScalarReplacement.cpp `visitGuardHasAttachedArrayBuffer` | 2049655, incomplete | yes |
| **layout-style** | | | | | |
| 5M1 | low, web | a worker's CSP `font-src` isn't applied to cached and `data:` fonts | layout/style/FontFaceSetWorkerImpl.cpp `IsFontLoadAllowed`, `CreateChannelForSyncLoadFontData` | 2044612, incomplete | yes |

5C1, 5C7 and 5G1 are in the same functions, so they're best fixed together. The weak lead on BiDi `moz:debugging` has the same cause as A5 of the fourth audit, `isBrowsingContextCompatible`. 5A5 hasn't: it needs its own check in profiler.sys.mjs. 5G2 needs a decision: a site could then no longer serve the fonts and images of a no-cors style sheet from its service worker, for example offline.

Bug 2036601, which checks the principals of the requests of content processes, is backed out upstream too. It is number 79 of what the first three audits found. The fork has its own check of the loading and the triggering principal (0cea85156d1d, `NeckoParent::IsValidLoadInfoFrom`), so upstream's isn't needed. Whether the other principals in `LoadInfoArgs` matter wasn't examined.

## Not security, but wrong

All fixed too, except `TRRQuery`, which can't happen: the lookup of the IPv4 address falls back to the system's resolver.

- A static page crashes its tab: `AnchorPositioningUtils::ReassembleAnchorRect` when a block splits an inline anchor in columns. Release 162.0.2 too. Reproduced; one condition fixes it.
- Shift+Enter between certain spaces deletes text behind the caret: `HTMLEditor::ReplaceWhiteSpacesData::operator+` passes an end offset as a length. Reproduced.
- A block that spans 500 columns or more freezes its tab for about 9 seconds: `nsOverflowContinuationTracker::Insert`. Release 162.0.2 needs 4 s. Reproduced.
- `EditorLineBreakBase::operator==` compares `mOffsetInText` with itself.
- Finding 2 of `Findings/layout-style.md`: `min-height: stretch` with an aspect ratio is read as a length: `nsIFrame::ComputeSize`. A type confusion as soon as `layout.css.stretch-size-keyword.enabled` or `layout.css.webkit-fill-available.all-size-properties.enabled` is switched on; both are off. Reproduced with them on.
- With `network.dns.disableIPv6`, a failed DoH query for the IPv4 address has no fallback: `TRRQuery`. Not run.
- Windows: a gamepad channel opened during the nested event loop of `StopGamepadMonitoring` is never monitored. Not run.
- A file with a Vorbis and an Opus stream gives Vorbis packets to the Opus decoder: `OggDemuxer::ReadMetadata`. Not run.
- Possible simplification: nothing but `ice_unittest.cpp` uses `STUNTCPSocketFilter`, so it can go, with its entry in dom/media/bridge/components.conf.
