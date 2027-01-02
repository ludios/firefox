# Eighth audit: incompletely fixed security bugs, and others near them

On 2026-12-31 the user decided to publish the audits' reports with the fork. Still don't file bugs or search the web for them without asking.

Range: what upstream landed from 2026-01-23 14:22 UTC to 2026-03-06 14:22 UTC. Earlier scans, and what isn't scanned yet: [Overview](<../Overview.md>).

222 bugs (262 commits) in 11 groups, compared with `prime` a57950e439bb, which has the fixes of all earlier audits: 202 bugs with a security keyword, 8 restricted ones, and 12 without a rating that were reported as security bugs or look like memory safety. 17 findings: 12 reproduced, five only read, of which 8L2 is only likely and 8F2 has no known path. None is fixed yet. All are also in upstream main 266a68711712 (8F2 in two classes, here in one), and autoland ab3ffe2b774f of 2027-01-02 09:19 UTC fixes none. Details, suggested fixes and a verdict for each bug, with how deeply it was examined: `Findings/GROUP.md`; 8A1 is the first finding there, 8A2 the second, and so on. Reproducers, which aren't in the repository: `~/tmp/secaudit8/work/GROUP/`. After the agents had reported, the main session read the code behind each finding and ran the reproducers again; all gave the same result. The browser was an optimized build of the same code; debug results in the reports are from the seventh audit's debug build.

No security findings: network-platform (B), dom-core (D), layout-editor-style (E), gfx-ipc-images (G), js-jit-wasm (J). The letter I isn't used.

Tested: yes = reproduced; no = read only. Nothing was run on Windows, macOS or Android, and nothing with AddressSanitizer. [CP] needs a compromised content process.

| ID | Severity | Problem | Where | Related | Tested |
|---|---|---|---|---|---|
| **frontend-a11y-widget** | | | | | |
| 8A1 | moderate, web, one click on the shield icon | the trust panel loads the page's icon from the web again, in the main process and with the system principal: the site can recognise the request and answer with any image, which the main process decodes; the request leaves the tab's container | browser/base/content/browser-trustPanel.js `#updateMainView` | 2011412, 2012436 | yes |
| 8A2 | low [CP] | UITour sends the answer for a tour page (state of the Mozilla account and of Sync, default browser) to the process of the page that has replaced it | browser/components/uitour/UITour.sys.mjs `sendPageCallback` | the kind of d9ad2243c8d9, 71eb99038d20 | yes, with the answer held back |
| **dom-storage-ipc** | | | | | |
| 8C1 | moderate-high [CP] | going back to another site's page gives its whole history entry to the process of the page that is left, which can start that by itself: URL, `history.state`, title, typed text, `window.name`, `srcdoc` and POST data. A process that has just got the tab can also ask for the previous page's entry | docshell/shistory/nsSHistory.cpp `LoadURIOrBFCache`; dom/ipc/ContentParent.cpp `RecvNotifyOnHistoryReload`, `RecvAdoptChildSHEntry` | 2010310; 71eb99038d20, 09c0b2c4bf3d | yes; `RecvAdoptChildSHEntry`, `window.name`, `srcdoc` and POST data only read |
| 8C2 | moderate [CP] | only the receiving process compares the target origin of `postMessage()`, so it can read messages for another site, such as sign-in codes | dom/ipc/ContentParent.cpp `RecvWindowPostMessage` | the same kind | yes |
| 8C3 | moderate [CP], one drag | what the user drags across a page goes to its process without a drop, and a folder is opened to that process until it ends | dom/ipc/BrowserParent.cpp `MaybeInvokeDragSession`; dom/base/nsContentUtils.cpp `TransferableToIPCTransferableData` | the same kind | yes, on Linux, with a real X11 drag |
| 8C4 | low-moderate [CP] | an address that the user types, and a form sent to a named window, go to the process of the page that the tab or window still shows | docshell/base/BrowsingContext.cpp `LoadURI`, `InternalLoad` | 2010310; a known limit of the design | yes; POST data only read |
| 8C5 | low [CP] | a page that was left can still navigate the tab | dom/ipc/WindowGlobalParent.cpp `RecvLoadURI`, `RecvInternalLoad` | 2010310, incomplete | no |
| **gfx-canvas-filters** | | | | | |
| 8F1 | moderate [CP] | specular lighting without an exponent uses a table that was never filled: 514 bytes of the GPU process's memory per filter (of the main process's, if there is no GPU process) can be read back | gfx/2d/FilterNodeSoftware.cpp `PowCache`, `SpecularLightingSoftware` | 2018405, incomplete | no |
| 8F2 | low, Windows, no path known | the last release of a web font's stream races with a new reference | gfx/thebes/gfxDWriteCommon.cpp `gfxDWriteFontFileStream::Release` | twin of 398c3692b226 | no |
| **js-gc-vm** | | | | | |
| 8H1 | low-moderate, web, while the user enters a declaration in the web console | declaring a variable again that the page has made with `let` or `const` gives the page's code an internal value of the engine. All 37 uses tried ended in a safe crash, an error or nothing | js/src/vm/EnvironmentObject.cpp `DefineLexicalBinding`; js/src/jit/CacheIR.cpp `tryAttachGlobalNameValue` | 2013597; by 1257088 | yes |
| 8H2 | low, privileged code only; in the tree only tests call it | `getOffsetsCoverage()` reads freed counters after the debuggee was removed | js/src/debugger/Script.cpp `getOffsetsCoverage` | 2013582, incomplete | yes |
| **media-demux-codecs** | | | | | |
| 8K1 | low, web | Media Source: a large timestamp offset crashes the tab, in `sequence` mode after a gap, and in any mode if the track has more than 1000000 ticks per second | dom/media/mediasource/TrackBuffersManager.cpp `ProcessFrames` | 2014870, incomplete | yes |
| 8K2 | low, web | an MP4 file of 1206 bytes crashes the tab | dom/media/TimeUnits.cpp `MultDouble`, from dom/media/mp4/MoofParser.cpp `Moof::Moof` | near 2014850 | yes |
| 8K3 | very low, web | two checks let 2^63 through, which gives a wrong time | dom/media/TimeUnits.h `ToBase`, TimeUnits.cpp `ToCommonUnit` | 2014865; 2014895, incomplete | no |
| **media-audio-webrtc** | | | | | |
| 8L1 | moderate [CP] | a content process can record the microphone without a permission check in the main process and without the indicator; on Linux also what other programs play, because 3c88e613549f refuses only a flag that cubeb-pulse doesn't support. Without a microphone, the default device is such a source | third_party/rust/audioipc2-server/src/server.rs `validate_stream_params`; third_party/rust/cubeb-pulse/src/backend/context.rs `add_input_device` | 3c88e613549f, incomplete on Linux | yes, on Linux |
| 8L2 | moderate, Windows, web with the MIDI permission, likely | closing a MIDI input during a SysEx message uses freed memory in the main process, or hangs it | third_party/rust/midir/src/backend/winmm/mod.rs `close_internal`, handler.rs `handle_input` | 2004652 | no |
| 8L3 | low, web | an offer with two data channel sections makes `createAnswer()` fail (a debug build asserts) | dom/media/webrtc/jsep/JsepSessionImpl.cpp `GetTransceiverForRemote` | 2014868, incomplete | yes |

8A2, 8C1, 8C2 and 8C3 are of the kind that the seventh audit's "Found while fixing" named: data for one page that goes to the process of another. For seven more JS actors nobody has read the code with that in mind; "Not done" in `Findings/dom-storage-ipc.md` lists them.

8C4 has no small fix. If it stays, it belongs in "Known holes that are left" in [Security fixes that upstream lacks](<../../Security fixes that upstream lacks.md>), and so does the microphone part of 8L1.

Upstream fix that was reverted in this range and hasn't landed again: 1989340 of 2025-12-16 (pass on Kerberos tickets only if the server may have them). That leaves no hole by default, because `network.negotiate-auth.delegation-uris` is empty; the fix itself was wrong and turned delegation off. Asking for `GSS_C_DELEG_POLICY_FLAG` in extensions/auth/nsAuthGSSAPI.cpp, behind a pref, would be right.

## Weak leads worth a look

The others are in the reports. The seventh audit already had the one about WebTransport, and its fixer left the one about the tab's icon, because only image data or trusted addresses are possible.

- [CP], the browser or its GPU process ends: contradictory animations over PWebRenderBridge, a MIME stream without a stream (`nsMIMEInputStream::Deserialize`), a bad offset in a `StructuredCloneBlob`, an IndexedDB key path of type string without a string, print settings with a `remotePrintJob`.
- [CP]: the page that was left can set the icon of the new page's tab (`LinkHandlerParent`, `Link:SetIcon`) and open the eyedropper over it.
- macOS: the block of `ShowTextSubstitutionPanel` (widget/cocoa/TextInputHandler.mm) holds a raw pointer to an object that may be gone.
- Before WebTransport over HTTP/2 is turned on: a server can crash the main process through a null `mSendStreamPipeIn`.

## Not security, but wrong

Nothing is fixed. All are upstream too.

Reproduced:

- After `document.adoptedStyleSheets[0] = sheet` has thrown, because the sheet isn't a constructed one, the next change of the list crashes the tab, and moving the shadow root's host to another document can hang it: `SetIndexedValue` in dom/bindings/Codegen.py removes the old sheet first. No pointer is left dangling (`DocumentOrShadowRoot.cpp`).
- `<input type=date popover>` is an empty box: `nsDateTimeControlFrame` takes the placeholder of `::backdrop` for its content.
- `innerHTML` of a customized `<template is=… shadowrootmode=open>` crashes the tab; `cloneNode(true)` of one that is in its own shadow root does, too.
- A debugger's `onExceptionUnwind` or `onPop` can't replace or stop an exception in WebAssembly that an outer WebAssembly function catches: `HandleExceptionWasm`.

Only read; the main session checked the code of these:

- `drawImage(video)` with software decoding treats full-range video as limited range, so the contrast is wrong: `DataSourceSurfaceFromYCbCrDescriptor` in gfx/layers/ImageDataSerializer.cpp.
- `new VideoFrame(video)` has its timestamp in seconds, not microseconds.
- A cut-off start-up cache file still crashes Firefox: `StartupCache::GetBuffer` guards the output instead of the mapped file (sibling of bug 1164141).
- DevTools shows a form value sent as `%2541` as `A`: `parseFormData` decodes twice since the fix of bug 2010743 (checked in node).
- Seeking in MP3 files never interpolates (`VBRHeader::Offset`), and the checksum bytes stay in AAC packets with an ADTS header (`ADTS::StripHeader`, known since the fifth audit).

Only in the reports, among others: HTTP/2 sessions that end because of one response (`Http2Session::RecvHeaders`, CONTINUATION for a cancelled stream), text in a form that is lost when the user goes to another site and back, a video that changes only its colour space, `WMFVideoMFTManager::CreateBasicVideoFrame` without unlocking (known since the first audit), IPv6 records taken for IPv4 addresses by `_DNSQuery_A_SingleLabel` (pref off; known since the seventh).

Possible simplifications: nothing calls `ConvertAndScaleFromYCbCrDescriptor` and `nsSubDocumentFrame::GetDocShell`; `MediaPacket::Serialize` and `Deserialize` are dead. Linux release builds don't get STL hardening unless the mozconfig has `--enable-stl-hardening`.
