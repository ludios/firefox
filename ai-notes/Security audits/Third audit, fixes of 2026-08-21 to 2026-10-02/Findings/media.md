# media

Tree: `/home/at/tmp/secvar2-src`. Reproducers and logs: `/home/at/tmp/secaudit3/work/media/`.

## 1. WebRTC: getStats() still gives a page the real local IP address of a host candidate that has no mDNS name yet, or never gets one

- Rating: CONFIRMED (reproduced in the test browser with a page and default prefs, and again with the prefs of the strictest WebRTC privacy settings).
- Severity: the same class as the original (sec-low, disclosure of the private address). It needs no peer, no STUN server and no permission. With the privacy setting it defeats the setting completely.
- Original fix: bug 2059658, d38643f40408 (tests 16b689e7e7b4). `RTCIceTransport.getSelectedCandidatePair()` gave the resolved address of a remote `.local` candidate. The fix also rewrote the rules for addresses in stats, in `ToRTCIceCandidateStats`, and states this invariant there: "Our host candidates always carry a name when we are hiding addresses". That is false in two cases. The host case was not covered before the fix either, so this is a gap and not a regression.
- Variant: `dom/media/webrtc/jsapi/MediaTransportHandler.cpp`, `ToRTCIceCandidateStats` (1711-1727):

  ```cpp
  } else if (candidateType == dom::RTCStatsType::Local_candidate &&
             hideLocalPrflx &&
             candidate.type == NrIceCandidate::ICE_PEER_REFLEXIVE) {
    hideAddress();
  } else {
    // If `domain_name` is not set, this will be an IP address.
    cand.mAddress.Construct(NS_ConvertASCIItoUTF16(candidate.cand_addr.host.c_str()));
  ```

  `domain_name` is `cand->addr.fqdn`, and only `NrIceCtx::GenerateObfuscatedAddress` (`nricectx.cpp:1203`) sets that, called only from `NrIceCtx::trickle_cb`.
  - Case A, default prefs, a race. `nr_ice_candidate_initialize` (`ice_candidate.cpp:649-660`) fills in `cand->addr` with the real address and posts `nr_ice_candidate_mark_done` with a zero timer. The name is only set when that runs. `NrIceMediaStream::GetLocalCandidates` / `GetCandidatesFromStream` doesn't look at `cand->state`, so a `GetIceStats` runnable that reaches the STS thread in between sees the address without a name. A `getStats()` call that is made while the STS thread is still busy gathering is always queued in front of those timers.
  - Case B, `media.peerconnection.ice.no_host` = true, permanent. An extension sets this pref through `browser.privacy.network.webRTCIPHandlingPolicy` = `default_public_interface_only` or `disable_non_proxied_udp` (`ext-privacy.js:164-173`). `nr_ice_ctx_hide_candidate` then returns 1 for every host candidate, so `trickle_cb` is never called for it and it never gets a name, but it stays in `comp->candidates` and thus in the stats.
- Path: page -> `RTCPeerConnection.getStats()` -> `PeerConnectionImpl::GetStats` -> `MediaTransportImplNicer::GetIceStats` -> `NrIceMediaStream::GetLocalCandidates` -> `ToRTCIceCandidateStats` -> `RTCStatsReport` entry of type `local-candidate`, `address`.
- What I ran: `work/media/www/ice.html` with `work/media/ice.py` (12 peer connections with one data channel each, 4 concurrent `getStats()` loops, no ICE servers). Default prefs: `stats host 192.168.10.12` 96 times, which is what every loop would see once for both candidates of all 12 connections, so it isn't a rare race; everything after that, the events and the SDP had the `.local` name. `work/media/www/ice1.html` over HTTP from a local server, with plain sequential `await pc.getStats()` calls after `await pc.setLocalDescription()`: in 10 of 10 connections, the first result that had candidates showed the real address for both. With `no_host` and `default_address_only`: `stats host 192.168.10.12` in every result (102,692 times), and no candidate event at all.
- Tried to refute: there is no later redaction between `ToRTCIceCandidateStats` and the page (the run shows it). `mRawLocalCandidates` (labels with real addresses) is only in the internal report. Candidate pairs are only formed after the trickle callback, so `getSelectedCandidatePair()` is not affected in case A; in case B a selected pair with a local host candidate is formatted by `nr_ice_format_candidate_attribute` from the same nameless address (read, not run). The default address in the SDP `c=` line comes from an INITIALIZED candidate; with one IPv4 default address it had its name in every run, also with `iceCandidatePoolSize` (`work/media/www/pool.html`).
- Upstream: the same code in `origin/main` (878c1c96d855).
- Minimal fix: in `ToRTCIceCandidateStats`, hide the address of a local candidate without a name unless it is server reflexive or relayed (i.e. also `ICE_HOST`), when addresses are being obfuscated or when host candidates are disabled. The flag for the second condition has to come from the ICE policy, since `mHideLocalPrflx` becomes false once the page has a capture permission. For the selected pair in case B, hide the address in the same way. Better for case A: give the candidate its name when it is created, not when it is trickled.

## 2. SoundTouch: the clamp of bug 2047723 makes the input FIFO grow without limit, and its size computation still wraps at 32 bits: heap buffer overflow

- Rating: CONFIRMED. The overflow was reproduced with ASAN on the vendored sources; the path from a page was reproduced in the test browser up to the second packet (see "What I ran").
- Severity: the same as the original (sec-high there). In a build without the wasm sandbox for SoundTouch (`--without-wasm-sandboxed-libraries`, big-endian, some distribution builds) it is a native heap overflow of about 3.5 GB in the content process. In a build with the sandbox (`~/tmp/ffperf-wk/b12/obj-perf` is one: `MOZ_WASM_SANDBOXING_SOUNDTOUCH`), the sandbox runs out of memory first, so it is a crash of the content process.
- Original fix: bug 2047723, by the vendored update f738b1132ec1 (bug 2048343); its test is b0e358901b41. `FIFOSampleBuffer::ensureCapacity` computes a 32-bit byte count, and `TransposerBase::transpose` asked for more than 4 GiB of output. The fix limits the output of one `transpose` call to 10,240,000 frames. `ensureCapacity` was not changed.
- Variant: `media/libsoundtouch/src/RateTransposer.cpp`, `TransposerBase::transpose`:

  ```cpp
  if (sizeDemand > MAX_DEST_LIMIT) {
      numSrcSamples = (int)(MAX_DEST_LIMIT * rate);
  ...
  src.receiveSamples(numSrcSamples);
  ```

  With the clamp, one call consumes at most `10240000 * rate` input frames (640,000 at rate 1/16). The rest stays in `RateTransposer::inputBuffer`, and the next `putSamples` adds the whole next packet to it. `media/libsoundtouch/src/FIFOSampleBuffer.cpp`, `ensureCapacity`:

  ```cpp
  sizeInBytes = (capacityRequirement * channels * sizeof(SAMPLETYPE) + 4095) & (uint)-4096;
  tempUnaligned = new SAMPLETYPE[sizeInBytes / sizeof(SAMPLETYPE) + 16 / sizeof(SAMPLETYPE)];
  ...
  memcpy(temp, ptrBegin(), samplesInBuffer * channels * sizeof(SAMPLETYPE));
  ```

  Once `inputBuffer` needs 2^30 samples or more, the allocation is far smaller than the data that is copied into it.
- Path: a page plays a WAV file with a declared rate of 1 Hz through `new AudioContext({sampleRate: 768000}).createMediaElementSource(audio)`, with `preservesPitch = false` and `playbackRate = 1/16`. `WaveDemuxer` makes packets of 384 frames (16 bit, mono). `AudioDecoderInputTrack::ConvertAudioDataToSegment` resamples each to 294,912,000 frames (`AudioSegment::Resample` accepts anything below 2^32). `AudioDecoderInputTrack::FillDataToTimeStretcher` passes the whole chunk to `RLBoxSoundTouch::putSamples`, `SoundTouch::putSamples`, `RateTransposer::processSamples`, `FIFOSampleBuffer::putSamples`, `ensureCapacity`. It does so again each time the 10,240,000 output frames are used up, which is 13 s of a 768 kHz graph. The fourth packet wraps the size.
- What I ran:
  - `work/media/st/t.cpp` with ASAN against the sources in the tree: `RateTransposer`, 1 channel, rate 1/16, packets of 294,912,000 frames. Packets 1 to 3 return 10,239,9xx frames each. Packet 4: `heap-buffer-overflow`, `WRITE of size 3531264048`, 0 bytes after a 415948816-byte region, in `FIFOSampleBuffer::ensureCapacity` FIFOSampleBuffer.cpp:174, from `putSamples`, `RateTransposer::processSamples`.
  - `work/media/st.py` + `www/st.html` in the test browser (sandboxed SoundTouch): the content process dies after about 55 s on the GraphRunner thread with `out of memory: 0x000000008C790010 bytes requested`. That is exactly 2 * 294,912,000 - 640,000 frames * 4 bytes, rounded up to 4 KiB, plus 16: the input FIFO at the second packet, with the first one still in it.
  - Not run: the whole path in a build without the sandbox.
- Refutation tried: `mInterleavedBuffer` (nsTArray) limits one packet to 2 GiB, but not the sum. `FillDataToTimeStretcher` checks only `channels * duration` of one chunk. Seeking and pausing clear the FIFO, normal playback doesn't. `AudioStream`, the other user, feeds small pieces and isn't affected. `AudioInfo::IsValid` accepts 1 Hz, and `RLBoxSoundTouch::putSamples` checks only one call.
- origin/main has it too: same `ensureCapacity`, same `transpose`.
- Fix: in `ensureCapacity`, compute the byte count in `size_t` with an overflow check and fail hard (`MOZ_RELEASE_ASSERT` or abort) when it doesn't fit `uint`. In addition feed the stretcher in `FillDataToTimeStretcher` with slices (for example at most `MAX_DEST_LIMIT * rate` frames per `putSamples`, and only as many as the graph needs), so that nothing piles up.

## 3. PipeWire camera: the frame size check ignores `chunk->stride`, which the PipeWire peer controls: out-of-bounds read in the parent process, delivered to the page as video

- Rating: CONFIRMED for the check and the conversion (reproduced with ASAN on the vendored code, see "What I ran"); the rest of the path is read. Not run with a real PipeWire peer.
- Severity: the same bad effect as the original (sec-moderate). Only with `media.webrtc.camera.allow-pipewire`, which is false in `StaticPrefList.yaml`, and with a hostile camera node or daemon. The original report has the same conditions.
- Original fix: bug 2054622, 7429bd5bf2d2 (and the `offset + size > maxsize` check of bug 2054625). A camera node could state a `chunk->size` or `maxsize` larger than the memory that backs the buffer. Since then a libwebrtc update added explicit strides, and the length check wasn't adapted.
- Variant: `third_party/libwebrtc/modules/video_capture/linux/video_capture_pipewire.cc:539`, `ProcessBuffers`:

  ```cpp
  SetStride(spaBuffer->datas[0].chunk->stride);
  ```

  `third_party/libwebrtc/modules/video_capture/video_capture_impl.cc:183-189`, `VideoCaptureImpl::IncomingFrame`, checks the length for the width and height only:

  ```cpp
  if (auto size = CalcBufferSize(frameInfo.videoType, width, abs(height));
      videoFrameLength < size) {
  ```

  and then calls `ConvertToI420(videoFrame, videoFrameLength, ..., width, height, stride_, ...)`. That function (`common_video/libyuv/webrtc_libyuv.cc:152`) reads `src_stride * height` bytes, plus the chroma planes behind that, and uses `sample_size` for MJPEG only. Its only check of the stride is that it is even for the subsampled formats. A negative stride is accepted and reads in front of the mapping.
- Path: `spa_chunk` is in memory shared with the producer, which rewrites it for each frame. `OnStreamProcess` -> `ProcessBuffers` (maps `maxsize` bytes; `size <= maxsize` holds) -> `SetStride` -> `IncomingFrame` -> `ConvertToI420` -> `libyuv::I420Rotate` and others -> `DeliverCapturedFrame` -> the `getUserMedia` track. For 640x480 I420 with `maxsize` = `size` = 460800 and stride 2^20, the reads go up to about 750 MB past the mapping. Smaller strides give the page memory that is mapped next to the buffer.
- What I ran: `work/media/yuv/h.cc`: `CalcBufferSize`, `ConvertVideoType` and `ConvertToI420` copied verbatim, with the length check of `IncomingFrame`, linked with the vendored libyuv under ASAN. Strides 640 and 0: fine. Stride 4096: `heap-buffer-overflow`, READ of size 640 in `CopyRow_C` behind the buffer. Stride -640: the same in front of the buffer.
- Tried to refute: PipeWire doesn't validate `stride` (its header only documents it); `OnFormatChanged` limits only the width and height; no other check of `stride_` exists. The screen cast code does check (`shared_screencast_stream.cc:1183`: stride <= INT32_MAX, >= the row, `stride * rows <= maxsize`).
- Same check, smaller effect: with `stride_ == 0` the conversion rounds the row up to an even number of bytes, `CalcBufferSize` doesn't, so for an odd width (V4L2, DirectShow) `height` more bytes may be read than were checked. Also, `chunk->size` is read again after the check (`:566`, `:569`), so a producer that races can still get an unchecked size through; one local copy of `offset`, `size` and `stride` would fix both.
- Upstream: `origin/main` has the same code, and so does libwebrtc `main` as fetched today.
- Minimal fix: copy the chunk once; in `IncomingFrame`, when `stride_ != 0`, reject a stride below the width's row size (this covers negative values), and compute the needed size from the stride (`stride * height`, plus `2 * (stride / 2) * ((height + 1) / 2)` for I420/YV12 or `stride * ((height + 1) / 2)` for NV12/NV21) in 64 bits before comparing it with `videoFrameLength`.

## Weak leads

- `StunAddrsRequestParent::MDNSServiceWrapper::QueryHostname` (parent process): a `.local` name that `validate_hostname` rejects never gets a callback, so its entry in `sOutstandingQueries` (with a reference to the actor) stays until shutdown; a page can add any number through `addIceCandidate`. Slow memory growth only.
- `dns_parser` in the mDNS service: `Name` formatting recurses once per compression pointer, and `handle_mdns_socket` formats the name of every answer in any packet from the LAN. The deepest chain that fits in the 9,000-byte buffer (4,480 pointers) needs 0.5 to 1 MB of the thread's 2 MB stack in an optimized build and 1 to 2 MB in an unoptimized one (measured with the vendored crate, `work/media/dns`), so it doesn't overflow today; one such name takes about 20 ms, and a packet can hold many.
- `MediaCache::AllocateAndWriteBlock`: an accepted `Content-Range` start just below the limit makes `mBlocks` grow by one entry at a time to 2^31 entries: the media server can make the content process run out of memory.
- `HTMLMediaElement::mLoadingSrcFinalURI` isn't updated by redirects of later range requests (`ChannelMediaResource`), so with `HAVE_NOTHING` the detailed decode error could describe data from a cross-origin redirect target. `UpdatePrincipal` seems to block mixing such responses for no-cors loads; not followed to the end.
- `VideoInfo::ScaledImageRect` returns the unscaled crop rect when scaling rounds the width or height to 0; the FFmpeg shmem path (`AllocateTextureClientForImage`) checks it only against the padded plane size, so padding could become visible. It would hold data of the same decoder's earlier frames, so no disclosure seen.
- WMF `CreateBasicVideoFrame`: no check of the plane end for `IMF2DBuffer`, and error paths leave the buffer locked (already in the December report).
- `YUV8BitData::Init` converts alpha with the colour planes' depth and stride; not checked whether the AVIF decoder guarantees that they are equal. `VideoData::CreateAndCopyData` with alpha does check.
- SoundTouch `TDStretch` output FIFO: the same 32-bit wrap with preserved pitch, but it grows in 4 KB steps, which makes it impractically slow. The fix of finding 2 covers it. One huge packet blocks the graph thread for tens of seconds.
- `MacIOSurfaceImage::SetData`, YUY2 branch: `heightScale = ySize.height / cbcrSize.height` is 1 for 4:2:0 with an odd height, so it would read past the chroma planes. The branch is unreachable, because the allocator only makes bi-planar surfaces; it can be deleted.

## All bugs of the group

"Read" means that the fix, the code around it and the siblings named were read; nothing was run unless stated.

| Bug | What it was | Result |
|---|---|---|
| 2027247 | truncated offset from `Content-Range` in the media cache | complete, no variants found (cache, channel resource, FileBlockCache read; demuxer size casts scanned and their reads checked; mp4parse only scanned for casts; HLS not examined); weak lead |
| 2030747 | AudioConverter size overflow | complete, no variants found (read; WebCodecs AudioData not examined) |
| 2042242 | MediaTrackGraph driver start and null stream | complete, no variants found (read only the diffs) |
| 2045380 | encoder path converted images whose size differs from the configured one | complete, no variants found (Android, WMF, VP8 and remote encoder paths read) |
| 2045765 | SoundTouch multichannel filter sums | complete, no variants found (read) |
| 2045774 | picture rect of decoded buffers and WebM crop values not checked against the planes | complete, no variants found (read; also `ChromiumCDMParent::CreateVideoFrame` and `MacIOSurfaceImage`; `nsAVIFDecoder` alpha, `VideoSink` and `RemoteMediaManagerParent` not examined); weak lead |
| 2047721 | ffvpx: VP9 frame-thread state kept over a flush | complete, no variants found (patch present and read; the same question for the VP8 frame pointers was refuted) |
| 2047722 | ffvpx: VP8 wait on a reference row beyond the frame | complete, no variants found (patch present and read) |
| 2047723 | SoundTouch transposer output size | variant: see 2 |
| 2048399 | conversion of the picture region, gtests in this group (no public bug text) | complete, no variants found (`ImageConversion.cpp` read) |
| 2050380 | AudioWorklet and shared memory | complete, no variants found (all users of `allowSharedMemoryObjects` checked) |
| 2050477 | WebM crop values that wrap | complete, no variants found (`WebMDemuxer` read; this commit only adds tests) |
| 2054288 | Android encoder input not scaled to the configured size | complete, no variants found (read) |
| 2054622 | PipeWire buffer sizes from the peer | variant: see 3 (screen cast code read: complete) |
| 2055674 | black image for muted chunks not at the encoder's coded size | complete, no variants found (read) |
| 2055697 | HTTP status of a cross-origin redirect in `error.message` | complete, no variants found (`<source>` errors carry no details to the page); weak lead |
| 2056051 | ImageDecoder in unlink | complete, no variants found (other media unlink blocks read); landed after two backouts |
| 2057114 | GMP tasks after shutdown | complete, no variants found (read); an earlier attempt was backed out, this form is in |
| 2057995 | conversion read past the mapped source surface | complete, no variants found (read) |
| 2059658 | resolved mDNS address shown to the page | variant: see 1 |
| 2063064 | WebCodecs unlink | complete, no variants found (read); landed after two backouts |
| 2065294 | test helper `YUVBufferGenerator` (no public bug text) | not security in itself, test code only (read only the diff) |
| 2065821 | SoundTouch `clear()` | complete, no variants found (read) |
| 2066631 | ffvpx: AV1 tile count on Vulkan | complete for Vulkan (patch present and read); the other hardware paths are known item 5, not read again |
| 2067206 | MediaTrackGraph tail dispatch at shutdown | complete, no variants found (read, incl. a later follow-up) |
| 2068255 | mDNS label length panic | complete, no variants found (service and vendored `dns_parser` read, deepest name measured); weak leads |
| 2068401 | nICEr double free after a failed `strdup` | complete, no variants found (the other free-and-replace places in `stun/` and `ice/` read: they store NULL on failure; the nrappkit registry was not read) |
| 2069551 | Vulkan device lifetime | complete, no variants found (`VulkanDeviceHolder` read; the Vulkan decoder and frame pool not examined) |
| 2069715 | speech recognition of cross-origin audio | complete, no variants found (read only the diff; the feature is behind a pref) |
| 2074213 | text track cue rendering re-entrancy | complete, no variants found (most callers read; six callers of the load algorithm only listed) |

None of these fixes is currently backed out.
