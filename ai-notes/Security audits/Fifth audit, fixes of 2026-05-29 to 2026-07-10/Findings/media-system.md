# media-system

## 1. MediaKeys: after the EME promise counter wraps, ID 0 equals the cleared `mCreatePromiseId`: use after free

- **CONFIRMED** (reproduced in the optimized and in the debug build, with the counter set through /proc/PID/mem instead of 2^32 calls). Severity: high like the original (sec-high): use after free of a DOM object with a live JS wrapper, any page; needs a page that stays open for about half a day (I measured 100,000 `setServerCertificate()` calls per second in one tab: 2^32 of them take 12 hours).
- [WEB], all platforms; needs a key system that works (ClearKey, built in on Android; or Widevine).
- Original fix: bug 2045508, 577269fdcac1. `MediaKeys::Init` takes an extra reference for the promise that creates the object and drops it when a promise with the ID `mCreatePromiseId` settles. The ID stayed after that, so the same number, handed out again after a wrap of the 32-bit counter, dropped a reference that nobody had. The fix sets `mCreatePromiseId = 0`, with the comment "0 is not a valid promise id". But it is one after the wrap.
- Variant: `dom/media/eme/MediaKeys.cpp`, `StorePromise` (l.266): `static uint32_t sEMEPromiseCount = 1;` and `uint32_t id = sEMEPromiseCount++;` give the ID 0 after 0xffffffff. `RejectPromise` (l.347): `if (mCreatePromiseId == aId) { mCreatePromiseId = 0; ... Release(); }` is then `0 == 0` for every MediaKeys whose creation is done. The attack got simpler: any MediaKeys object of the process will do.
- Path: `keys.setServerCertificate(garbage)` until the counter wraps -> `StorePromise` returns 0 -> the CDM refuses the certificate -> `ChromiumCDMParent::RecvOnRejectPromise` -> `MediaKeys::RejectPromise(0, ...)` -> `RetrievePromise` drops the reference of `StorePromise`, then the branch above drops one more -> the cycle collector frees the object while its wrapper is alive -> `keys.createSession()` runs on freed memory.
- Test: `/home/at/tmp/secaudit5/work/media-system/eme/run.py ff` (or `ffdbg`; `run.py ff control` sets the counter to 0x7fffffff, `run.py ff rate` measures). With the wrap, the content process dies with signal 11 in `MediaKeys::CreateSession` -> `IsHardwareDecryptionSupported(mConfig)`; the control run doesn't crash.
- Refutation tried: a forged ID 0 from the CDM process before the wrap is stopped by `RetrievePromise`; `mPromises` accepts the key 0; no other code skips 0.
- Upstream: the same code in origin/main (e98bc733c15b).
- Fix: compare only while the reference is held, e.g. `if (mCreatePromiseId && mCreatePromiseId == aId)` in `RejectPromise` and `OnCDMCreated`, and let `StorePromise` skip 0. Clearer: replace the manual `AddRef`/`Release` pair by a `RefPtr<MediaKeys> mCreateSelfRef`, or make the counter 64 bits wide (PromiseId is in IPC messages as uint32_t, so that is a bigger change).

## 2. AudioWorkletProcessor: the fix of 2042269 doesn't check anything, a paint worklet still gets cast to AudioWorkletGlobalScope

- **CONFIRMED** (reproduced in the optimized build). Severity: high by itself (type confusion: 8 bytes past the end of a 200-byte heap object are taken as a `MessagePort*` that the object owns), as in the original (sec-high, "unsupported-config"); low in practice, because `dom.paintWorklet.enabled` is off by default.
- [WEB] with `dom.paintWorklet.enabled=true`, all platforms, builds that aren't RELEASE_OR_BETA (this fork is 164.0a1, so it counts as such; `PaintWorkletImpl` crashes on purpose in the others).
- Original fix: bug 2042269, 6552d1aa4d23. `AudioWorkletProcessor` is `[Exposed=AudioWorklet]`, but the generated `RegisterWorkletBindings` defines it on every worklet global. Its constructor cast the global with `static_cast<AudioWorkletGlobalScope*>`. The fix put this in its place: `RefPtr<AudioWorkletGlobalScope> global = do_QueryObject(aGlobal.GetAsSupports()); if (!global) throw`.
- Variant: `dom/media/webaudio/AudioWorkletProcessor.cpp`, `AudioWorkletProcessor::Constructor` (l.25-40). `AudioWorkletGlobalScope` (AudioWorkletGlobalScope.h l.24) declares no IID, so `NS_GET_IID(AudioWorkletGlobalScope)` is the one inherited from `WorkletGlobalScope` (`NS_INLINE_DECL_STATIC_IID(WORKLET_IID)`), and `QueryInterface` answers that one for every worklet global (`NS_INTERFACE_MAP_ENTRY(WorkletGlobalScope)` in WorkletGlobalScope.cpp l.45). The assignment to the `RefPtr` then is the same unchecked cast as before.
- Path: `window.paintWorklet.addModule(blob)` with `new AudioWorkletProcessor()` in it -> `Constructor` -> `TakePortForProcessorCtor()` moves `mPortForProcessor` out of memory behind the `PaintWorkletGlobalScope` (and writes null there) -> if those bytes aren't zero, the processor is created and owns them as its port.
- Test: `python3 /home/at/tmp/secaudit5/work/media-system/paint/run.py ff`. The paint worklet logs "made in PaintWorkletGlobalScope" where a working check gives "Illegal constructor", and reading `.port` kills the content process with signal 11. `run.py ff notouch` only creates the object.
- Refutation tried: the generated code has no exposure check of its own (`Descriptor.isExposedConditionally` in dom/bindings/Configuration.py l.1153 knows `isExposedInSomeButNotAllWorkers()`, but nothing alike for worklets). `AudioWorkletGlobalScope.cpp` l.30 has an empty interface map.
- Upstream: the same code in origin/main (e98bc733c15b).
- Fix: give `AudioWorkletGlobalScope` its own `NS_INLINE_DECL_STATIC_IID` and an `NS_INTERFACE_MAP_ENTRY(AudioWorkletGlobalScope)` (both are needed). For the root cause, also add `isExposedInSomeButNotAllWorklets()` to WebIDL.py and use it in `Configuration.py` and `CGConstructorEnabled`, so that `AudioWorkletProcessor`, `WorkletPerformance`, `MessagePort`, `Event` etc. aren't defined in paint worklets.
- Same mistake elsewhere: I compared the target types of `RefPtr<T> x = do_QueryObject/do_QueryInterface/do_QueryReferent(...)` in the C++ of the tree with the classes that declare an IID. Others without an own IID are `CacheEntryHandle` (CacheStorageService.cpp l.1247), `ConnectionAttempt`, `ReferrerInfo` (ReferrerInfoUtils.cpp l.17) and `nsGenericHTMLElement` (Element.cpp l.6320). Those are harmless today, since only objects of that class get there, but the checks there are just as empty.

## 3. MediaDrm origin ID (bug 2023699): both parts were backed out and never landed again

- **CONFIRMED** by reading (every link in the code read; not run, Android only). Severity: low to moderate, privacy: a third-party frame can recognize the same user under every top-level site; no memory safety.
- [WEB], Android only (`media.eme.mediadrm.origin-id.enabled` is `@IS_ANDROID@`). GeckoView asks the app for approval of protected media (`media.eme.require-app-approval`).
- Original fix: bug 2023699, part 1 281940ef7add (use the partitioned storage principal), part 2 786db9d38f73 (derive a separate ID for the DRM plugin). 005459761fb0 (2026-06-17) reverted both for failures of StorageControllerTest. `git log e98bc733c15b --since=2026-06-01 --grep=2023699` shows nothing after that, and the fork has no commit for it.
- Open 1: `RemoteCDMProxy::Init` (dom/media/ipc/RemoteCDMProxy.cpp, about l.129) and `MediaDrmCDMProxy::Init` (dom/media/eme/mediadrm/MediaDrmCDMProxy.cpp, about l.50) call `GetEMEOriginID(mKeys->GetPrincipal())`. `OriginKeysTable::PrincipalInfoToString` (dom/media/systemservices/MediaParent.cpp) builds the key from the origin and its OriginAttributes, and the node principal has no partition key. So a frame of tracker.example has the same MediaDrm origin ID, and with it the same per-origin Widevine provisioning, under every site. On desktop the storage ID of a CDM includes the top-level origin.
- Open 2: `MediaDrmRemoteCDMParent::RecvInit` (l.287) gives the raw origin key to the plugin as its "origin" property. The same key is the secret with which `MediaManager::AnonymizeDevices` hashes the device IDs of cameras and microphones, so the DRM plugin learns it.
- Not verified: that Widevine's license requests carry an identity that is stable per origin (from its documentation).
- Fix: land both parts again (`GetStoragePrincipal()` from `GetEffectiveStoragePrincipal()` in `MediaKeys::Init`; a derived ID for the plugin in both `RecvInit` and `UnprovisionMediaDrmOrigins`) together with the correction of the StorageControllerTest expectation.

## 4. Android: the artwork of a media session is still loaded without the page's CSP, by the parent process with the system principal

- **CONFIRMED** by reading (every link read; not run, Android only). Severity: moderate, as in the original (sec-moderate, bypass of a mitigation).
- [WEB], Android (Fenix, and any GeckoView app that calls `Image.getBitmap()`), not in private tabs of Fenix (`getNonPrivateIcon`).
- Original fix: bug 2044625, 8d38890bd08a. `MediaMetadata::FetchArtwork` loaded the images of `navigator.mediaSession.metadata` with only a principal, so `img-src` didn't apply. It now makes the channel with the document.
- Variant: that load only gives the bitmap that desktop platforms show. On Android nobody uses the bitmap, and the URLs are loaded a second time: `widget/android/ImageDecoderSupport.cpp`, `ImageDecoderSupport::DecodeInternal` (l.160): `NS_NewChannel(getter_AddRefs(channel), uri, nsContentUtils::GetSystemPrincipal(), nsILoadInfo::SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL, nsIContentPolicy::TYPE_IMAGE)`.
- Path: page sets `mediaSession.metadata` with an artwork URL and plays media -> `MediaSession` sends the metadata, before the images are loaded and again after they failed -> `MediaController::GetMetadata` copies `artwork.mSrc` -> `GeckoViewMediaControl.handleMetadataChanged` -> `GeckoView:MediaSession:Metadata` -> `MediaSession.Metadata.fromBundle` -> `GeckoMediaSessionDelegate.onMetadata` -> `BrowserStorePlayer.refreshArtwork` -> `Image.getBitmap` -> `ImageDecoder.nativeDecode` -> `DecodeInternal` in the parent.
- Effect: (1) `img-src`/`default-src` of the page don't apply, so injected script can send data out in the URL. (2) The check for local network access has no address space of the page (system principal, `ParentIpAddressSpace` unknown), so a public page can make GET requests to 192.168.x.x or localhost. Fork commit 3c7adec8568e closed the same hole for push icons. (3) The parent process decodes an image that the page chose, instead of a content process.
- Refutation tried: I thought that such a request would also carry the user's SameSite=Strict cookies. It doesn't: `/home/at/tmp/secaudit5/work/media-system/csp/sysload.py ff` makes the same channel on desktop, and the server gets no cookies. No scheme or CSP check in the Java and Kotlin code of the path.
- Desktop: `/home/at/tmp/secaudit5/work/media-system/csp/run.py ff` loads artwork, notification icon, favicon, poster and `<img>` on a page with `img-src 'none'`, by header or `<meta>`: no request. So the original fix works there, and the sibling requests are fine. (A worker that is served without a CSP of its own loads its notification icon, which is right.)
- Upstream: the same code in origin/main (e98bc733c15b).
- Fix: send the bitmap that the content process has already loaded and decoded (`MediaImageData::mDataSurface`, part of the metadata) to GeckoView instead of the URL. Or, smaller: let `ImageDecoderSupport` load web URLs through `moz-remote-image:` with the principal of the page and address space Public, as 2b8d579ab792 and 3c7adec8568e do for the desktop UI; that fixes (2) and (3), but not (1).

## Weak leads

- 2045187: nothing in Firefox checks the 4-byte NAL lengths inside the decode shmem (`GMPVideoDecoderChild::RecvDecode`); only OpenH264 2.7.0 itself does (2.6.0 didn't; read in the disassembly). [CP] -> GMP process.
- `WebrtcGmpVideoEncoder::Encoded` (`dom/media/webrtc/libwebrtcglue/WebrtcGmpVideoCodec.cpp`) uses `data->frame_config` before `data.isNothing()`; a forged timestamp or frame type from the GMP process ends in a release assertion or MOZ_CRASH of content. Crash only.
- `ChromiumCDMChild::RecvDecryptAndDecodeFrame` lacks the clear/cipher length comparison of `RecvDecrypt`; `RecvDrain` dereferences a null frame buffer on kSuccess without a frame. Crash of the GMP process only.
- `MediaKeys::Shutdown` with the creation promise pending never drops the extra reference: leak.
- `DesktopCaptureImpl::OnCaptureResult`: a second ERROR_PERMANENT calls `mCaptureTimer->Cancel()` on null: parent crash. [CP]
- `AggregateCapturer::CombinedCapability`: since bug 2034722 (6868ade819ba) the values of a content process for a camera without reported capabilities reach the backend unchecked (V4L2 path read: harmless).
- `DataChannel::SetStream` uses `mMainthreadDomDataChannel` without a null check: near-null crash of content.
- audioipc2 server: panics that a content process can cause (invalid device handle in `DevIdMap::handle_to_id`, stream used before StreamInit, wrong MAGIC in `LengthDelimitedCodec::decode_length`, message over 1 MiB), memfd not sealed (ftruncate gives SIGBUS in the server), no limit on the number of 1-second shm blocks. Crash or memory use only.
- `MediaManager::AnonymizeDevices` and `GetUserMediaTask` use the node principal, not the partitioned one: a third-party frame that may use the camera or microphone gets the same device IDs under every top-level site (same mistake as finding 3, but it needs a permission).
- `WorkletImpl` copies the policy container when the page first touches `audioWorklet`, so a `<meta>` CSP that is added later doesn't apply to `eval` in the worklet.
- nICEr accepts attributes that come after MESSAGE-INTEGRITY (`nr_stun_decode_message`, `nr_stun_message_get_attribute`; RFC 5389 says to ignore them): someone on the network path can append e.g. USE-CANDIDATE to an authentic check. DTLS still protects the media.
- Android: the app loads icons of web notifications from their URL (`NativeNotificationBridge.loadIcon`), outside the page's CSP. Loader not read.

## Possible simplification

- `STUNTCPSocketFilter` and `nsStunTCPSocketFilterHandler` (dom/media/webrtc/transport/stun_socket_filter.cpp), the only code that 2046649 changed, are used by nothing but `ice_unittest.cpp`. ICE over TCP goes through `WebrtcTCPSocketParent`, which has no filter. The class can go. Don't start to use it as it is: outgoing data of fewer than 2 bytes always passes, so a sender could get anything through one byte at a time.

## Bugs of the group

| Bug | What it was | Result |
|---|---|---|
| 2016915 | `Function` in worklets ignored the CSP | complete, no variants found (WorkletThread.cpp, WorkletImpl.cpp read, WorkletModuleLoader only grepped); one weak lead |
| 2023699 | MediaDrm origin ID not partitioned | variant: see 3 (both parts backed out) |
| 2025463 | temporal layer ID from the GMP process as an array index | complete, no variants found (all messages of the GMP video protocols, both directions; layer and GOF indices in the VP8 and VP9 receive code of libwebrtc; WebrtcMediaDataEncoder/Decoder, VideoStreamFactory). Not read: GMPContentChild, GMPServiceChild, GMPPlatform, the H.264, H.265 and AV1 depacketizers |
| 2025517 | listener race in the H.264 GMP path | complete, no variants found |
| 2027148 | capture callback during teardown | complete, no variants found (video_engine, CamerasParent/Child, desktop capture) |
| 2027384 | AggregateCapturer and stream IDs | complete, no variants found; weak leads |
| 2028543 | AsyncLogger buffer in the audio callback | complete, no variants found |
| 2029734 | usrsctp COOKIE-ECHO restart | complete: usrsctp is gone from the tree (ea71900566b5). dcsctp read, no variants found (not read: stream_scheduler, callback_deferrer, timer, error cause parsers) |
| 2031123 | CSP and Trusted Types in worklets | complete, no variants found |
| 2031197 | null channels and playback rate | complete, no variants found |
| 2042033 | AudioIPC StreamCreate parameters | complete, no variants found (server, shm, codec, client stream read; client context.rs only partly); weak leads |
| 2042269 | paint worklet global cast to the audio one | variant: see 2 (the fix has no effect) |
| 2043739 | MFCDM actor destroyed on another thread | complete, no variants found (read only, Windows not tested) |
| 2044625 | artwork loaded without the page's CSP | variant: see 4 (Android) |
| 2045149 | RLBox check for unaligned buffers | complete, no variants found (all callers looked at) |
| 2045187 | GMP decode shmem sizes | complete, no variants found; one weak lead |
| 2045404 | stale receiver of media keys (speech) | complete, no variants found |
| 2045508 | EME promise ID wraparound | variant: see 1 |
| 2045730 | plane offsets and sizes in GMPVideoi420FrameImpl | complete, no variants found |
| 2045773 | usrsctp FORWARD-TSN gap | as 2029734 |
| 2045848 | usrsctp_finish failing | as 2029734 (read only the diff, code is gone) |
| 2046649 | misaligned read in the STUN filter | not security (UBSan finding in unused code). UDP filter, STUN decoder, buffered STUN and multi-TCP sockets, TURN data indications and mDNS service read: no variants found. Not read: ice_candidate, ice_candidate_pair, ice_parser |
