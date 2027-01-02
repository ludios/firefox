# Seventh audit: incompletely fixed security bugs, and others near them

On 2026-12-31 the user decided to publish the audits' reports with the fork. Still don't file bugs or search the web for them without asking.

Scans so far, by the date on which upstream landed the fixes:

| Scan | Range | Directory |
|---|---|---|
| 1 | 2026-11-13 to 12-24 | ~/tmp/secvar-2026-12-25 |
| 2 | 2026-10-02 to 11-13 | ~/tmp/secvar2-2026-12-26 |
| 3 | 2026-08-21 to 10-02 | ~/tmp/secaudit3 |
| 4 | 2026-07-10 14:22 UTC to 2026-08-21 14:22 UTC | ~/tmp/secaudit4 |
| 5 | 2026-05-29 14:22 UTC to 2026-07-10 14:22 UTC | ~/tmp/secaudit5 |
| 6 | 2026-04-17 14:22 UTC to 2026-05-29 14:22 UTC | ~/tmp/secaudit6 |
| 7 | 2026-03-06 14:22 UTC to 2026-04-17 14:22 UTC | ~/tmp/secaudit7 (this one) |

Later scans, and what isn't scanned yet: [Overview](<../Overview.md>).

630 bugs (726 commits), nearly all of them security bugs, in 22 groups, compared with the tree b7849d4f0b61. That commit isn't in this repository, but `prime` f892203cfe28 has the same code, except that it also records traffic (browser/components/trafficlog). 31 findings: 16 reproduced, 3 in part; six are only likely. All of them were fixed on 2027-01-02 in e7fd3ea7a8d8^..f90fd18b8fff, together with those of the sixth audit, except that a compromised content process can still start fullscreen without a click (part of 7E2). f952b0b357f7^..8e0d6f57a88f came out of the reviews of these commits. `Fixes/` has the details, also where a report was wrong about something. All are also in upstream main 249bbe33a9a0, and none of the 81 commits that upstream landed from then until 2027-01-01 09:47 UTC (autoland 0698b43271f8) fixes one. Details, suggested fixes and a verdict for each bug, with how deeply it was examined: `Findings/GROUP.md`; 7A1 is the first finding there, 7A2 the second, and so on (in gfx-fonts-images they are called A, B and C). Reproducers, which aren't in the repository: `~/tmp/secaudit7/work/GROUP/` (for 7A1, 7B1 and 7B2 `work/frontend-platform/`). After the agents had reported, the main session read the code behind each finding and ran the reproducers again; all gave the same result.

No security findings: storage-files (F), dom-markup (H), dom-bindings-workers (J), dom-devices-services (K), js-gc-vm (T), media-codecs (U), media-eme-gmp (X). The letters I and O aren't used. Eight commits are in no group, because they have nothing to do with security; one of them is a test for bug 2015179, which dom-nodes read as well.

Tested: yes = reproduced, in at least one of the ways that the report names; part = only one half or a simulation was run; no = read only. Nothing was run on Windows, macOS or Android. [CP] needs a compromised content process.

| ID | Severity | Problem | Where | Related | Tested |
|---|---|---|---|---|---|
| **frontend-extensions-devtools** | | | | | |
| 7A1 | low, web, clicks in the pop-up menu | "Allow pop-ups for site A" gives the permission to site B if the tab has navigated while the menu was open | browser/modules/PopupAndRedirectBlockerObserver.sys.mjs `toggleAllowPopupsForSite` | 2025170 | yes |
| **platform-os-mobile** | | | | | |
| 7B1 | moderate, web, privacy, with the VPN or an extension's WebRTC policy `disable_non_proxied_udp` | WebRTC shows a page the real IP address: blank, `srcdoc` and `blob:` frames, pages from the cache or a service worker count as "not proxied", and the VPN takes back its pref in the states ERROR, PAUSED and ACTIVATING (the last one only read) although it still blocks everything else | dom/media/webrtc/jsapi/PeerConnectionImpl.cpp `ShouldForceProxy`, `GetChannel`; netwerk/protocol/http/HttpBaseChannel.cpp `GetProxyType`; toolkit/components/ipprotection/IPPSessionPrefManager.sys.mjs `#handleStateChange` | 2026571, 2025849; the cache by 2091707 | yes |
| 7B2 | low-moderate, privacy, with the VPN | the loading page decides what goes through the VPN, not the address: images in Reader View and what `file:` and `localhost` pages load go around it, and a public page's requests to the local network go into it | toolkit/components/ipprotection/IPPChannelFilter.sys.mjs `#principalForChannel`, IPPSiteRuleProviders.sys.mjs | 2025849, caused by the fix | yes |
| **network-http** | | | | | |
| 7C1 | low-moderate, web | a page with its own WebTransport server crashes the whole browser | netwerk/protocol/http/Http3WebTransportSession.cpp `SetAnticipatedConcurrentIncomingUnidirectionalStreams`, `…BidirectionalStreams` | 2022733, 2028291 | yes |
| 7C2 | low, a hostile HTTP/2 server | an ALTSVC frame for `https://own.host:443@victim.example` sets or clears the alternative services of another site; certificates are still checked | netwerk/protocol/http/Http2Session.cpp `RecvAltSvc`, `UpdateAltSvcEvent::Run` | 2018378 | yes |
| **network-threads** | | | | | |
| 7D1 | low, web | a message to a closed `MessagePort` in a worker crashes the tab: garbage collection clears the port while its runnable runs | dom/messagechannel/MessagePort.cpp `PostMessageRunnable::Run`, `DispatchMessage` | 2027427 | yes |
| **origin-policy-ipc** | | | | | |
| 7E1 | moderate [CP] | a newline in the scope or script address writes another site's service worker registration into `serviceworker.txt`, in force after a restart; one newline can also lose all registrations | dom/serviceworkers/ServiceWorkerManager.cpp `Register`, ServiceWorkerRegistrar.cpp `WriteData` | 2027733, incomplete | part |
| 7E2 | low-moderate [CP], spoofing | fullscreen without a click, permission or warning | browser/actors/DOMFullscreenParent.sys.mjs `receiveMessage` | 2021080 | yes |
| **dom-nodes** | | | | | |
| 7G1 | low-moderate, extension | the delay that protects prompts from a click meant for an extension's popup doesn't cover tab dialogs, such as the question whether to open another application | browser/components/extensions/ExtensionPopups.sys.mjs `addPanelHidingHandler` | 1940116, incomplete | yes |
| 7G2 | low, extension | nor the notification bars of tabs in a split view | the same; Tabbrowser.sys.mjs `#insertNotificationBox` | 1940116 | yes |
| **layout-style** | | | | | |
| 7L1 | low, browser pages only | a label cropped in the middle reads the first line of an empty list (a debug build asserts) | layout/generic/MiddleCroppingBlockFrame.cpp `Reflow` | 2025968, incomplete | yes |
| **accessibility-print** | | | | | |
| 7M1 | low-moderate, web | the font sanitizer checks the glyph programs of a CFF font against the wrong subroutines, so it accepts programs that it should refuse | gfx/ots/src/cff.cc `ParseDictData`, cff_charstring.cc `SelectLocalSubr` | 2030118 | yes |
| 7M2 | low-moderate [CP] with Save Page As, likely | two actors call out through the member that holds their only reference; no listener that would make it matter is known | dom/webbrowserpersist `WebBrowserPersistDocumentParent`, `WebBrowserPersistResourcesParent` | 2028290, incomplete | no |
| 7M3 | moderate, Windows, with an accessibility program, likely | the root of the accessibility tree is used on one thread while another releases it | accessible/windows/msaa/LazyInstantiator.cpp | 2002899 | no |
| **gfx-canvas-webgl** | | | | | |
| 7N1 | low-moderate, web, Linux, and macOS with native GL | copying a float or integer framebuffer to a LUMINANCE or ALPHA texture ends the process that runs WebGL: on Linux the whole browser, unless it has a GPU process | dom/canvas/WebGLTextureUpload.cpp `ScopedCopyTexImageSource`, `ValidateCopyTexImageFormats` | near 2027959, 2022351 | yes |
| 7N2 | low-moderate, web with WebGPU | `mapAsync()`, `unmap()`, `mapAsync()` in one task ends the process that runs WebGPU: on Linux the whole browser, unless it has a GPU process | gfx/wgpu_bindings/src/server.rs `wgpu_server_buffer_get_mapped_range` | near 2025957 | yes |
| 7N3 | low-moderate, web with WebGPU | so does reading back a canvas that needs more than `maxBufferSize` | gfx/wgpu_bindings/src/server.rs `wgpu_server_device_create_buffer` | the same file | yes |
| 7N4 | low, Linux, web with WebGPU, likely | after a failed submit the compositor waits for a semaphore that nobody signals | dom/webgpu/SharedTextureDMABuf.cpp `onBeforeQueueSubmit` | 2025957, incomplete | no |
| 7N5 | low, Windows, web, likely | copying a prepared AV1 video to WebGL ends the GPU process, if Microsoft's decoder accepts the video | gfx/gl/GLBlitHelperD3D.cpp `BlitDescriptor` | 2025278 | no |
| **gfx-layers-webrender** | | | | | |
| 7P1 | low-moderate, web, with a GPU process | a raw pointer to an actor whose last reference may be gone | dom/media/ipc/RemoteVideoDecoder.cpp `KnowsCompositorVideo::GetLayersIPCActor` | 2023140 | no |
| 7P2 | low, Linux, pref off by default | the DMABUF format can be freed between reading the pointer and taking a reference | gfx/layers/NativeLayerWayland.h `GetDRMFormat`, .cpp `SetDRMFormat` | 2026286, incomplete | no |
| 7P3 | low, Linux, likely | the driver may write up to four modifiers into the single member `mBufferModifier`, over the `gbm_bo` pointers behind it | widget/gtk/DMABufSurface.cpp `CreateExport`, `CreateYUVPlaneExport` | in newer code, partly from 2107474 | no |
| **gfx-fonts-images** | | | | | |
| 7Q1 | low [CP] | a malformed character map hangs or crashes the whole browser | gfx/thebes/gfxSparseBitSet.h `SharedBitSet::RequiredSize`, gfx/ipc/GfxMessageUtils.h | 2027979, incomplete | no |
| 7Q2 | low, Linux, web | the system's font options are freed on the main thread while a worker reads them | gfx/thebes/gfxFcPlatformFontList.cpp `mSystemFontOptions` | 2028879, 2028888 | no |
| 7Q3 | low [CP] | a huge glyph index, a font index other than 0 on macOS, or a WOFF2 font for the GPU process ends the process that draws | gfx/wr `GlyphKey::new`, `add_raw_font`; gfx/ots/RLBoxWOFF2Host.cpp | 2023191, 2023364 | no |
| **js-jit** | | | | | |
| 7R1 | moderate, web, while the user debugs the page in DevTools | use after free: when a bailout from Ion fails because the stack is full, the debugger's environments keep pointing to the freed frames, which it can read and write | js/src/debugger/Debugger.cpp `handleUnrecoverableIonBailoutError`, js/src/vm/JitActivation.cpp `removeRematerializedFramesFromDebugger` | 2029068 | yes |
| **js-wasm** | | | | | |
| 7S1 | low-moderate, web | a WebAssembly module in a buffer of 4 GiB or more is cut to 32 bits, which crashes the tab | js/src/wasm/WasmCompile.cpp `SplitModule` | 2029414, undone by 2035899 | yes |
| **media-element-audio** | | | | | |
| 7V1 | moderate-high [CP], Windows | heap overflow in the main process: a loopback recording takes its dummy output for a real one after the audio device has changed | media/libcubeb/src/cubeb_wasapi.cpp `setup_wasapi_stream`, `refill` | 2027239, 2029067, 2029281 | no |
| 7V2 | moderate [CP], Linux builds with JACK | heap overflow in the main process: an error is passed on as the number of samples. With float samples, also when a tab that plays sound just crashes, one zero is written in front of each output buffer | media/libcubeb/src/cubeb_jack.cpp `cbjack_deinterleave_playback_refill_s16ne`, `…_float` | 2029281 | part |
| 7V3 | moderate, macOS, web, likely | use after free in the main process if a stream ends while the audio device changes | third_party/rust/cubeb-coreaudio/src/backend/mod.rs `audiounit_property_listener_callback` and the two callbacks of the context | 2004652, 2028896 | no |
| **media-webrtc** | | | | | |
| 7W1 | | the same as 7B1, with more cases; not counted | | 2026571 | see 7B1 |
| 7W2 | low, web | the Vorbis encoder of WebCodecs writes bytes where floats belong: the sound is silence, and uninitialised memory is encoded | dom/media/platforms/ffmpeg/FFmpegAudioEncoder.cpp `EncodeOnePacket` | 2023555 | part |

7B1 was run with an ordinary local proxy and with the VPN's own manager and a local stand-in for its server. An extension with the policy `disable_non_proxied_udp` sets the same pref (toolkit/components/extensions/parent/ext-privacy.js); no such extension was tried. The VPN is off by default.

7G1 and 7G2 need one fix. 7N2 and 7N3 are the same mistake, an error that becomes a panic, in two functions. 7M3, 7N5, 7V1 and 7V3 can't be tested here, because they need Windows or macOS; 7N4 and 7P3 need a GPU with DMABUF. 7V2 concerns only builds with `--enable-jack`, and was run against a stand-in for the JACK library. WebGPU is on by default in Nightly builds for Linux, and this fork is one; Mesa before 26.0.1 is blocked.

Upstream fixes that are backed out and haven't landed again: 2024419 (localizing a document at once; the crash itself was fixed in another way by 2099054), 2013178 (the parent accepts any cookie settings from a web process, known before this audit) and part 4 of 2022086 (a process for `about:` pages with privileges can still send bytecode for the start-up cache). 2022085 was weakened on purpose by 2034722.

## Found while fixing

Fixed as well. For the first two, the other actors of `browser/actors`, `toolkit/actors` and the password manager were read: none of them gives the previous page's process something that is meant for the next page. For the two about the debugger, scripts tried other ways to end a frame (`Fixes/js.md`).

- Moderate-high [CP]: the process of a tab's or frame's previous page gets the saved logins of the site that it navigated to, with an autocomplete search; like 6E2, but worse (0482b08ea089). Reproduced.
- Moderate [CP]: it also gets WebChannel answers meant for that site, for example the session token of the Mozilla account (94c9fdb2e243).
- Moderate, web, while the user debugs the page in DevTools: use after free as in 7R1, but without a full stack; a `debugger` statement in the `return()` of an iterator is enough (b86271b4b568). Reproduced. A smaller sibling: e402732beff6.
- Moderate [CP]: on Windows, any content process can record what the computer plays, through a loopback stream of cubeb (00e3aeb15b22).
- Low, web: after a GPU reset, `getError()` on the lost WebGL context can end the process that runs WebGL with an endless recursion (51b01a35ccd7). Reproduced in the browser with `lostctx.py anim` in `~/tmp/secaudit7/work/fix-gfx/`.
- Low [CP]: a request with a service worker as its controller but without a client ends the whole browser (2ffdfbd75165).
- Low, web: in a split view, the menu about blocked pop-ups is about the other tab (8825df3f5ea0). Reproduced.
- Low: text with `-webkit-text-security` is shown in clear beside other text (706dd89553fc). Reproduced.
- Ordinary: a full disk at the end of a file goes unnoticed in Save Page As (76ad5174fa99; single files, as with Save Image As, are left).

## Not security, but wrong

Fixed, except `FinalizationRegistry.unregister()` and the simplifications. `DebugEnvironments::updateLiveEnvironments` works as designed.

- `AudioParam.setValueCurveAtTime()` with some lengths, such as 104 values over 1.236 s at 44100 Hz, hangs the thread that renders the audio for good: `AudioTimelineEvent::FillFromValueCurve`. Reproduced.
- `AudioEncoder` for Opus stops working after the first `flush()` if the input has 44100 Hz: `FFmpegAudioEncoder::InitEncoder`. Reproduced by the agent.
- `url.pathname = …` with backslashes writes them as `%5C` if the path is longer than about 64 characters, instead of turning them into slashes: `nsStandardURL::SetFilePath` takes a pointer before it replaces them. Reproduced.
- `FinalizationRegistry.unregister()` forgets a token that came from another window. Reproduced.
- A video with a huge decode time in its `tfdt` box fails an assertion in debug builds and may end early: `VideoSink::MaybeResolveEndPromise`. Reproduced.
- DevTools can show the variables of a running function as optimized away: `DebugEnvironments::updateLiveEnvironments` skips older Ion frames but marks the newer ones as done. Not run.
- Printing with GTK: a print job that was cancelled is still sent to the printer. Not run.
- `RemoteLazyInputStream::CloneWithRange` adds the offset twice, `Atomics.waitAsync()` gets timeouts of more than 2^31 ms wrong, and `ScriptLoadHandler` ignores a failed decompression. Not run.
- `nsCUPSShim` uses `|=` where it needs `&=`, so it never notices a missing CUPS function. Not run.
- Possible simplifications: `gfx.canvas.remote.allow-offscreen` has no effect, which leaves the code for workers in gfx/layers/ipc/CanvasChild.cpp dead; `ClientWebGLContext::mDeferJsWarnings` is never set; nothing calls the window capture in `MediaTrackGraph` (`RegisterCaptureTrackForWindow`, `CreateAudioCaptureTrack`, `mCaptureTrackSink`) nor `addContentMarker` in devtools/client/shared/sourceeditor/editor.js.

More of these, and the weak leads, are in the reports. Worth a look by somebody with the system: on macOS Firefox opens a downloaded `.webloc` or `.url` file without its own warning (network-threads).
