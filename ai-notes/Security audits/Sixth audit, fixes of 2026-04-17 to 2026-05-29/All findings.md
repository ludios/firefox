# Sixth audit: incompletely fixed security bugs

On 2026-12-31 the user decided to publish the audits' reports with the fork. Still don't file bugs or search the web for them without asking.

Scans so far, by the date on which upstream landed the fixes:

| Scan | Range | Directory |
|---|---|---|
| 1 | 2026-11-13 to 12-24 | ~/tmp/secvar-2026-12-25 |
| 2 | 2026-10-02 to 11-13 | ~/tmp/secvar2-2026-12-26 |
| 3 | 2026-08-21 to 10-02 | ~/tmp/secaudit3 |
| 4 | 2026-07-10 14:22 UTC to 2026-08-21 14:22 UTC | ~/tmp/secaudit4 |
| 5 | 2026-05-29 14:22 UTC to 2026-07-10 14:22 UTC | ~/tmp/secaudit5 |
| 6 | 2026-04-17 14:22 UTC to 2026-05-29 14:22 UTC | ~/tmp/secaudit6 (this one) |

Later scans, and what isn't scanned yet: [Overview](<../Overview.md>).

288 bugs (334 commits), nearly all of them security bugs, in 13 groups, compared with `prime` 726541c48b9e. 35 findings: 23 reproduced, 5 in part. All are also in upstream main 249bbe33a9a0. Details, suggested fixes and a verdict for each bug, with how deeply it was examined: `Findings/GROUP.md`; 6A1 is the first finding there, 6A2 the second, and so on. Reproducers, which aren't in the repository: `~/tmp/secaudit6/work/GROUP/`. After the agents had reported, the main session read the code behind each finding and ran the reproducers again; all gave the same result. What was run for 6K2 repeats only the arithmetic.

No findings: gfx-layers-webrender (F), media-codecs (J), js-jit-wasm (L). `Findings/main-session.md` has a bug that was in no group's list.

All are fixed, except parts of 6A2, 6H3 and 6I1, which [Known holes that are left](<../../Security fixes that upstream lacks.md>) describes: 6B1 and 6K3 on 2027-01-01 with the fifth audit's findings (details in `ipc.md` of its [Fixes](<../Fifth audit, fixes of 2026-05-29 to 2026-07-10/Fixes/>)), the rest on 2027-01-02 in 9c7ed01d2fc7^..20ea65d1cf8a. The details of the latter, also where a report was wrong about something, are in the seventh audit's [Fixes](<../Seventh audit, fixes of 2026-03-06 to 2026-04-17/Fixes/>).

Tested: yes = reproduced, in at least one of the ways that the report names; part = only one half or a simulation was run; no = read only. Nothing was run on Windows, macOS or Android. [CP] needs a compromised content process.

| ID | Severity | Problem | Where | Related | Tested |
|---|---|---|---|---|---|
| **frontend-extensions-devtools** | | | | | |
| 6A1 | low-moderate, web, DevTools open | images of the inspected site are decoded in the parent process; manifest icons are loaded with the cookies of the default container | devtools/client/netmonitor (`RequestListContent.js`, `ImagePreview.js`), devtools/client/inspector/shared/tooltips-overlay.js, devtools/client/application `ManifestIconItem.js` | 2004308, 2033411 | yes |
| 6A2 | low-moderate, web, when the user adds a search engine | OpenSearch icons are decoded in the parent; SVG ones are stored and shown unchanged | toolkit/components/search/SearchEngine.sys.mjs `_downloadAndRescaleIcon`, SearchUtils.sys.mjs | 2004308 | yes |
| 6A3 | low, web, one drag | the menu for selected text opens over another site's tab | browser/components/genai/GenAI.sys.mjs `handleShortcutsMessage` | 2033234 | yes |
| 6A4 | low, web, long press | the link preview card opens over another site's tab | browser/components/genai/LinkPreview.sys.mjs `renderLinkPreviewPanel` | 2033234 | part |
| 6A5 | low, Windows, web, one click | `navigator.share()` from a background tab opens over the tab or program in front | dom/ipc/WindowGlobalParent.cpp `RecvShare`, widget/windows/WindowsUIUtils.cpp | 2033234 | no |
| 6A6 | low | the Picture of the Day wallpaper is decoded in the parent | browser/extensions/newtab/lib/Widgets/PictureOfTheDayFeed.sys.mjs `setWallpaper` | 2023817 | no |
| **platform-os-mobile** | | | | | |
| 6B1 | **high** for a sandbox bug, Linux [CP] | a symlink in a readable folder, such as Wine's `dosdevices/z:`, opens the rest of the disk: cookies, `~/.ssh` | security/sandbox/linux/broker/SandboxBroker.cpp `ThreadMain` | 2034713, 5B1 | yes |
| 6B2 | moderate, Windows, web, one drag to a folder | a second dragged item removes the Zone.Identifier of a dropped link; also, dragging several links gives broken files | widget/windows/nsDataObjCollection.cpp `GetFileDescriptors`, `GetFileContents` | 2038868, undone | part |
| 6B3 | functional | no login prompt for a proxy with an IPv6 address; notification settings fail for IPv6 hosts in the same way | toolkit/components/prompts/src/PromptUtils.sys.mjs `getAuthTarget`, notification-permissions.mjs `displayHostFor` | 1908726, caused by the fix | yes |
| 6B4 | low, macOS, and Windows with a writable installation folder | the user's `ExtensionInstallAllowlist` beats the administrator's `ExtensionSettings`, and the user's `ExtensionSettings` beat the administrator's blocklist | toolkit/components/enterprisepolicies/EnterprisePoliciesParent.sys.mjs `mergeExtensionListPolicies` | 2033850 | part |
| **network-storage** | | | | | |
| 6C1 | low | the user agent and accept headers are built and read on three threads without a lock | netwerk/protocol/http/nsHttpHandler.cpp | 2036896, backed out | no |
| 6C2 | low, Windows | the PAC URL is compared on one thread while another assigns it | netwerk/base/nsPACMan.cpp `ProcessPending` | 2036666 | no |
| **js-gc-vm** | | | | | |
| 6D1 | low-moderate, needs a Debugger | self-hosted frames still reach a debugger, which can then read uninitialised memory | js/src/debugger/Object.cpp `maybePushGenerator` | 2028876, incomplete | yes |
| 6D2 | low, needs a Debugger, safe crash | a stack captured in `frame.eval()` on a JSPI frame reads an empty `Maybe` | js/src/vm/SavedStacks.cpp `checkForEvalInFramePrev` | 2029285 | yes |
| 6D3 | low, needs a Debugger, safe crash | a `Debugger.Frame` of a JSPI frame isn't found while an older one evaluates | js/src/debugger/Frame.cpp `FindFrameIterDataForFP` | 2030112 | yes |
| **origin-policy-ipc** | | | | | |
| 6E1 | moderate-high [CP] | a web process can disable or uninstall any add-on: the sender is judged by the page that the tab shows now | toolkit/mozapps/extensions/amManager.sys.mjs `receiveMessage` | 2038678, incomplete | yes |
| 6E2 | moderate [CP] | the process of the previous page gets the generated password of the site that follows | toolkit/components/passwordmgr/LoginManagerParent.sys.mjs `getGeneratedPassword` | 2038678 | yes |
| 6E3 | low, web with an MLS trial token, or [CP] | bad MLS input ends the whole browser | dom/mls | 2020535 | yes |
| 6E4 | low, web with an MLS trial token, privacy | MLS keys aren't partitioned | dom/mls/MLS.cpp | 2020535 | yes |
| **dom-markup-workers** | | | | | |
| 6G1 | moderate-high [CP] | with the worker content policy types, a process reads another site's pages through that site's service worker | dom/serviceworkers/ServiceWorkerInterceptController.cpp `ShouldPrepareForIntercept`, netwerk/ipc/NeckoParent.cpp `IsValidLoadInfoFrom` | 2038803, and our c99b043149fd, 0841672134f7 | yes |
| **dom-core-layout** | | | | | |
| 6H1 | moderate, data loss, Save Page As | everything else in an existing `NAME_files` folder is deleted without a question | dom/webbrowserpersist/nsWebBrowserPersist.cpp `EndDownloadInternal` | 1885860, caused by the fix | yes |
| 6H2 | low, when printing to PDF | text hidden with `-webkit-text-security` is readable in the PDF | layout/generic/nsTextFrame.cpp `PropertyProvider::GetSourceText` | 2037803 | yes |
| 6H3 | low, web with a granted port | the "in use" icon of a serial port vanishes while the page still uses it | dom/webserial/SerialPortParent.cpp `ActorDestroy` | 2032631, by its follow-up 2059230 | yes |
| 6H4 | low, extension | a style sheet that joins a load in progress gets the page's principal, so a content script can read cross-origin rules | layout/style/Loader.cpp `CreateSheet`, SharedStyleSheetCache.cpp `LoadCompletedInternal` | 2018400 | yes |
| 6H5 | low, web | selectors can read the nonces of elements from a `<template>` or `DOMParser` | dom/html/nsGenericHTMLElement.cpp, dom/svg/SVGElement.cpp, dom/mathml/MathMLElement.cpp `AfterSetAttr` | 2007083 | yes |
| **gfx-canvas-image** | | | | | |
| 6I1 | **high** if a real GPU reset behaves like the simulation, web | after a lost GL context, drawing a WebGL canvas into a 2D canvas gives the page old memory of the parent or GPU process, and the page isn't told of the loss unless it calls `gl.getError()` | dom/canvas/WebGLContext.cpp `GetBackBufferSnapshot`, `SnapshotInto`; `WebGLContextLossHandler::ClearTimer` has had no caller since 2020 | 2022610, 2031524 | part |
| 6I2 | low, Linux | a failed readback of a DMABUF surface counts as success | widget/gtk/DMABufSurface.cpp `ReadIntoBuffer` | 2022610, 2031524 | no |
| **media-system** | | | | | |
| 6K1 | low-moderate, macOS 14 and later, likely | the start handler of a screen capture can write to a freed capturer in the parent | third_party/libwebrtc/modules/desktop_capture/mac/screen_capturer_sck.mm `StartWithFilter` and the destructor | 2029785 | no |
| 6K2 | low [CP] with a capture that the user allowed | a NaN as the frame rate ends the whole browser | dom/media/systemservices/CamerasParent.cpp `AggregateCapturer::OnFrame` | 2027687, incomplete | part |
| 6K3 | low, web with a shared window | the whole browser crashes if the window closes and the frame rate of the capture changes after that, as when it was captured twice at different rates | dom/media/systemservices/video_engine/desktop_capture_impl.cc `OnCaptureResult` | 2021925, 2027687 | yes |
| 6K4 | low, web | a simulcast layer of size 0 crashes the tab | dom/media/webrtc/libwebrtcglue/VideoStreamFactory.cpp `CreateEncoderStreams` | 2028182, 2029443 | yes |
| 6K5 | low, web | `SpeechRecognition.start()` with an ended track crashes the tab | dom/media/webspeech/recognition/SpeechRecognition.cpp `StartImpl` | 2028526, 2027159 | yes |
| 6K6 | very low, Windows, library for tests | reads a string that is gone | media/wmf-clearkey/WMFClearKeyCDM.cpp `GenerateRequest` | 2034874 | no |
| **storage-files** | | | | | |
| 6M1 | low-moderate [CP] | a huge padding size wraps the quota counters that all sites share: no limit for the process, and the data of closed sites is deleted | dom/cache/Manager.cpp, dom/cache/DBSchema.cpp, dom/quota/CanonicalQuotaObject.cpp `IncreaseSize` | 2015467, 2058001, incomplete | yes |
| 6M2 | low, web | the whole browser crashes if the page uses OPFS just after opening it failed, which the page can cause by filling its quota | dom/fs/parent/datamodel/FileSystemDataManager.cpp `GetOrCreateFileSystemDataManager` | 2036936 | yes |

6A3, 6A4 and 6A5 have the same cause: nobody checks that the tab that asks is still the one in front. The reports say which checks each needs. 6A1, 6A2 and 6A6 need the same way of decoding, `moz-remote-image:`. 6E1 and 6E2 are the same mistake: the sender is judged by what the tab shows now. 6A5, 6B2, 6C2, 6K1, 6K6 and 6B4 beyond the merge can't be tested here, because they need Windows or macOS; 6I2 needs a GPU with DMABUF.

6H1 is the most likely to hurt somebody without any attacker.

## Not security, but wrong

All fixed too, except the simplifications.

- WAV files whose frame size doesn't divide 768 bytes, for example 5 or 7 channels of 16 bits, lose samples and swap channels: `DATA_CHUNK_SIZE` in dom/media/wave/WaveDemuxer.h. Reproduced.
- `setSinkId()` makes an element that is muted or quiet, and captured with `mozCaptureStream()`, audible at full volume: `DecodedStream::SetAudioDevice`. Not run.
- A `VideoFrame` made with `init.layout` ignores the offsets and strides. Reproduced.
- `FileReaderSync.readAsArrayBuffer()` of 4 GiB or more crashes the tab instead of throwing. Reproduced by the agent.
- `HTMLSlotElement::Assign` ignores a change that only drops a node which isn't a child of the host. Not run.
- A style sheet of the same origin that was first loaded by an `@import` of a cross-origin one can't be read through a later `<link>`. Not run.
- An ICO file whose sizes and bit depths disagree can fail to load: `nsICODecoder::FinishDirEntry`. Reproduced.
- Possible simplifications: `nsIWebSocketChannel.securityInfo`, `nsHttpTransaction::SecurityCallbacks()` and `GetMaxDatagramSize` of PWebTransport have no users; bound parameters instead of `JSON.stringify` in the SQL of `promiseKeywordsCache` and PlacesSyncUtils.
