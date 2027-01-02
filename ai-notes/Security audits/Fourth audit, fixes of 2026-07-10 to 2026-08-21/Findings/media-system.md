# media-system

## 1. After a decode error, the next `<source>` gets the picture of the previous one: a page can read a frame of a cross-origin video

- Rating: CONFIRMED (reproduced in the optimized build). Severity: a same-origin bypass from a normal page, no compromised process; limited to a video that hits a decode error after its first frame (sec-high to sec-moderate).
- Original: bug 2054640 (00fef1cb6705, a2bb76054d16) and bug 2055697 (9389b9ac9cef): state of the previous load (CORS mode, URI) that the media element keeps for the next one. The same kind of leftover, but with the picture.
- Variant: `dom/media/mediaelement/HTMLMediaElement.cpp`, `QueueLoadFromSourceTask` (l.2844): `if (mDecoder) { // Reset readyState to HAVE_NOTHING since we're going to load a new decoder. ShutdownDecoder(); ChangeReadyState(HAVE_NOTHING); }`. `DoLoad` calls `ResetState()`, which drops `mVideoFrameContainer`; this path doesn't, so the new decoder gets the old container (`GetVideoFrameContainer`: `if (mVideoFrameContainer) return mVideoFrameContainer;`) with the old image. `mFirstFrameLoaded` is never set back to false by any path either.
- Path: `<video><source src=cross-origin.webm><source src=same-origin.wav></video>`. The first source shows frames, then `DecodeError` (`mIsLoadingFromSourceChildren` stays true after a successful load) -> `QueueLoadFromSourceTask` -> `LoadFromSourceChildren` -> new decoder with the page's own principal. `UpdateReadyStateInternal` advances to HAVE_ENOUGH_DATA, since the audio file has no video track (or, for a video, since `HasCurrentImage()` is true for the old image and `mFirstFrameLoaded` is still true). `nsLayoutUtils::SurfaceFromElement` then pairs `GetCurrentVideoPrincipal()` and `HadCrossOriginRedirects()` of the new decoder with `GetCurrentImage()` of the old one, so the canvas isn't tainted. `createImageBitmap` (`ImageBitmap.cpp` l.1290), `VideoFrame` (`webcodecs/VideoFrame.cpp` l.498, 1651) and WebGPU's external textures use the same pair of getters.
- Test: `/home/at/tmp/secaudit4/work/media-system/srcframe/` (`srv.py` serves two origins, `t.html`, `run.py`; `broken.webm` is a red VP9 file whose packets are damaged from 2 s on). Log: `playing ... src=broken.webm pixel=SecurityError`, then after the source's error `loadedmetadata rs=4 vw=0 src=same.wav pixel=255,24,0,255` for as long as the page likes. With a second source that is a video, the old frame can be read from `loadedmetadata` until the first new frame is painted.
- Refutation tried: neither `VideoSink::Shutdown` nor `MediaDecoder::ShutdownInternal` clears the container (they only drop their references); all other ways to change the resource (`src`, `srcObject`, `load()`) go through `DoLoad` and are fine. Not established: whether a page can force the decode error on an intact video of another origin. Later range requests go to the final URI, so a redirecting URL of the page can't mix two files, and a first try with a service worker didn't intercept them.
- Upstream: the same code in origin/main (e98bc733c15b).
- Fix: call `ResetState()` in that branch of `QueueLoadFromSourceTask`, after `ChangeReadyState(HAVE_NOTHING)`; and set `mFirstFrameLoaded = false` where a decoder goes away (`ShutdownDecoder`).

## 2. `mozGetMetadata()` gives a page the embedded tags of a cross-origin media file

- **CONFIRMED** (reproduced in the optimized build). Severity: low to moderate (an information leak across origins, no memory error; whoever may load the file with the user's cookies can read title, artist, comments, encoder and every other tag of it).
- Original fix: bug 2055697, 9389b9ac9cef (error messages no longer describe a cross-origin response). The tags are the same kind of leak, by another getter of the same element.
- Variant: `dom/media/mediaelement/HTMLMediaElement.cpp`, `HTMLMediaElement::MozGetMetadata` (l.3967). It checks only `if (mReadyState < HAVE_METADATA)` and then copies all of `mTags` into the result: `for (const auto& entry : *mTags) { ... JS_DefineProperty(aCx, tags, entry.GetKey().Data(), ...`. There is no `IsCORSSameOrigin()`. `dom/webidl/HTMLMediaElement.webidl` exposes `object? mozGetMetadata();` to every page (only `[Throws]`).
- Path: `new Audio("https://other/file.ogg")` without `crossorigin` -> `loadedmetadata` -> `MozGetMetadata`. Tags come from Ogg (Vorbis, Opus, FLAC), FLAC and WAV (`OggDemuxer.cpp` l.432, `FlacDemuxer.cpp` l.670, `WaveDemuxer.cpp` l.276-285).
- Test: `/home/at/tmp/secaudit4/work/media-system/srcframe/meta.html`. `fetch()` of the file fails with a TypeError, but `mozGetMetadata()` returned `{"artist":"secret artist","encoder":...,"title":"secret title"}` for a `.flac` and an `.ogg`.
- Refutation tried: no check in the bindings, in `MetadataLoaded` or in the demuxers; it isn't in the lists of known problems. No other browser has this method, so there is little to break.
- Upstream: the same code in origin/main (e98bc733c15b).
- Fix: in `MozGetMetadata`, copy the tags only `if (mTags && IsCORSSameOrigin())` (else return the empty object). Removing the method would be simpler still: in the tree only tests use it.

## 3. A Vorbis codebook of dimension 0 stops all audio decoding in the browser (endless loop), or crashes the utility process (division by zero)

- **CONFIRMED** (both effects reproduced in the optimized build). Severity: low to moderate: denial of service, no memory error, but across sites: one page, without a click, breaks audio (and every video with sound) for all other sites until the browser or its utility process is restarted.
- Original fix: bug 2029070, 61238452379d (`vorbis_book_init_decode` used `alloca` for a number of entries that the file decides). Same function, another number that the file decides and nobody checks.
- Variant: `media/libvorbis/lib/vorbis_codebook.c`, `vorbis_decbook_unpack` l.154: `c->dim=(signed char)oggpack_read(opb,16);`. The only check is `if(ov_ilog(c->dim)+ov_ilog(c->entries)>24)goto _eofout;`, which 0 passes (so do 256, 512, ..., which the cast turns into 0). l.250 knows the case (`quantvals=(c->dim==0?0:_book_maptype1_quantvals(...))`), but the later users don't:
  - `vorbis_sharedbook.c` l.304, `_book_unquantize`: `quantvals=(ogg_int32_t)_book_maptype1_quantvals(b->dim, b->entries);`. With `dim` 0 the `while(1)` in `_book_maptype1_quantvals` never finds `acc1>entries` (both products stay 1) and does `vals++` forever. Map type 1; runs for every book when the decoder is opened, whether the book is used or not.
  - `vorbis_codebook.c` l.410, `vorbis_book_decodevs_add`: `int step=n/book->dim;`. Map type 2, book used by a residue of type 0; needs one audio packet.
  - `floor0_unpack` and the group book in `res0_unpack` do refuse `dim<1`; the stage books in `res0_unpack` (l.228) are only checked for `maptype==0`.
- Path: `new AudioDecoder().configure({codec:'vorbis', description})`, or Vorbis in WebM: `FFmpegDataDecoder::InitDecoder` (utility process) -> `avcodec_open2` -> `libvorbisdec.c` l.145 `vorbis_synthesis_init` -> `_vds_shared_init` -> `vorbis_book_init_decode` -> `_book_unquantize`. `InitDecoder` holds the static `sMutex` around `avcodec_open2` (`FFmpegDataDecoder.cpp`), so every later ffvpx decoder in that process waits for the lock, whichever site it belongs to. With Ogg, `VorbisState::Init` (`OggCodecState.cpp` l.443) calls the same function in the content process, and only the page's own process is hit.
- Test: `/home/at/tmp/secaudit4/work/media-system/` (`mkvorbis.py` writes headers of about 70 bytes and a control that differs only in the dimension; `srcframe/vorb.html`; `vrun.py`). After `vorb.html?wc=dim0` on 127.0.0.1 a `MediaPDecoder` thread of the utility process stays at 100% CPU, also after the page is left. A page of another site (localhost) then gets `loadedmetadata` for a normal FLAC and a normal WAV, but never `loadeddata`; without the bad page the FLAC gets there within 200 ms (I made no such control run for the WAV). Second effect: `?wc=div0&pk=1` kills the utility process; backtrace of the core: `fpehandler` <- `vorbis_book_decodevs_add () at vorbis_codebook.c:410` <- `_01inverse` <- `res0_inverse`.
- Refutation tried: no check of the dimension in `libvorbisdec.c`, `OggCodecState.cpp` or `vorbis_info.c`. I read the rest of this decoder (rewritten by the update c6404e991104, bug 2047683) for memory errors: the length hints of ordered codebooks, the all-ones sentinel that ends the search, table sizes and value indexes are right.
- Not tested: Vorbis in WebM (read only; it uses the same `InitDecoder`).
- Upstream: the same lines in origin/main (e98bc733c15b); the libvorbis before that update had the same hole.
- Fix: in `vorbis_decbook_unpack`, read the 16 bits into a `long` and `goto _eofout` if it is greater than 127, and in `case 1: case 2:` of the map type also if it is less than 1. `media/libvorbis/moz.yaml` has no `patches:` list, so the next update (updatebot does them) would drop a local change: add it there as a patch file. A lock that isn't held during `avcodec_open2` would limit such hangs to one stream (hardening).

# Weak leads

- `dom/media/driftcontrol/AudioChunkList.cpp`, `UpdateToMonoOrStereo`: on stereo -> mono, `SetLengthAndRetainStorage` frees the second channel buffer of pooled `SharedChannelArrayBuffer`s that may still be shared by chunks handed out before, and `GetNext` reuses shared chunks (only a `MOZ_ASSERT`). A page can make the channel count change (`createMediaStreamDestination().channelCount = 1`, read by an `AudioContext` with another rate), but I found no reader of an old chunk: `AudioNodeExternalInputTrack::ProcessInput` copies the samples (`AccumulateInputChunk`) in the same block, and a receiver that is played directly is in a graph without AudioNode tracks. Hardening: make a new buffer if `mBuffer->IsShared()`.
- `third_party/libwebrtc/modules/desktop_capture/linux/wayland/shared_screencast_stream.cc`, `ProcessBuffer`: videocrop position + frame size is added in int32, so a position near INT32_MAX passes the check. The MemFd path refuses it later (64-bit check), but the DMA-BUF path gives the offset to `glReadPixels`, where the clipping is up to the driver (hostile compositor). Fix: compare in 64 bits.
- `third_party/libwebrtc/modules/video_capture/linux/video_capture_pipewire.cc`, `ProcessBuffers`: every data type other than DmaBuf and MemFd takes the MemPtr branch, where `datas[0].data` can be null (null dereference in the parent, hostile producer).
- nICEr: a remote candidate with the address 0.0.0.0, or with a host name that isn't resolved (placeholder 0.0.0.0 in `nr_str_port_to_transport_addr`), and `stun:0.0.0.0` aren't refused as loopback (`nr_transport_addr_is_loopback`): STUN packets over UDP go to the machine itself; the page learns nothing. TCP is stopped by `network.socket.ip_addr_any.disabled`.
- `dom/media/platforms/wmf/MFCDMSession.cpp`, `Close` dereferences `*mSessionId`, which is Nothing in the DRM_E_TEE_INVALID_HWDRM_STATE branch of `MFCDMParent::RecvCreateSessionAndGenerateRequest` (release assertion in the utility process, if the platform's Close succeeds).
- `dom/media/ipc/MFCDMParent.cpp`, same function: `sessionId` is a reference into a session that `mSessions.emplace` destroys if the ID is already in the map, and is used afterwards (needs a CDM that returns an ID twice).
- `MFCDMChild::RecvOnSession*` dereference `mProxyCallback`, which is null until Init completes (compromised utility process -> null dereference in content).
- `MFCDMChild::Shutdown` before the remote process is ready only sets `mShutdown`: the actor is still made later and never deleted, and the init promise isn't settled (leak or hang).
- `MFCDMParent::RecvGetCapabilities` takes the key system from the request but the factory from the actor, and caches the result for the whole process (wrong answers).
- `WMFCDMImpl::Init` calls `mInitPromiseHolder.Ensure` after `Then` (race; hang).
- `netwerk/sctp/datachannel/DataChannelDcSctp.cpp`, `OnMessageReceived`: `mPreChannelData` (messages for streams that aren't open) grows without limit (the peer can use up the memory of the content process).
- `DataChannel::SetStream` dereferences `mMainthreadDomDataChannel`, null if the `RTCDataChannel` was collected just before `ConnectToTransport` (null dereference in the page's own process).
- `third_party/rust/audioipc2-server/src/server.rs`: a second `ContextSetupDeviceCollectionCallback` leaves the first registration in the manager's list (compromised content; leak and an assertion at the end of the thread).
- `third_party/libwebrtc/modules/video_coding/h26x_packet_buffer.cc`: the walk back compares timestamps but not sequence numbers, and `InsertPadding` takes a uint16 (wrong frames only; behind the field trial WebRTC-Video-H26xPacketBuffer).
- `third_party/sipcc/sdp_attr.c`, `sdp_build_attr_ssrc` prints a uint32 with `%s`; only a gtest calls `sdp_build`.
- `dom/media/AudioBufferUtils.h`, `AudioCallbackBufferWrapper::WriteSilence` fills `aFrames` samples instead of `aFrames * mChannels` (left-over audio in the rest of the first callback).
- `dom/media/AudioSegment.h`: `AppendSegment` doesn't copy `mVolume` (functional), and `DownmixAndInterleave` multiplies in 32 bits (no caller that large).
- `MediaTrackGraphImpl::PlayAudio` mixes the growing `output` twice if `mStartBlocking` falls inside the interval (I found no way to get there).

# Bugs of the group

"whole files" means that I read the changed files completely in the frozen tree, not only the diff. No fix is backed out at the moment: 2045368, 2045379, 2050988, 2051439, 2054725 and 2057114 were, and all have landed again (2054725 only in this fork).

| Bug | What it was | Result |
| --- | --- | --- |
| 2021955 | AudioConverter: table index out of bounds with more than 8 channels | complete, no variants found (whole files) |
| 2029070 | libvorbis: alloca whose size the file decides | variant: see 3. The fix is still there after three updates of the library; the other allocas on the decoding side are bounded by the channels or the block size |
| 2038465 | decodeAudioData: uninitialised memory when FLAC frames change their channel count | complete, no variants found (whole files) |
| 2045368 | ICE candidates to blocked ports | complete, no variants found (nr_socket_prsock, stun_socket_filter, WebrtcTCPSocket(Parent), UDPSocketParent, IceServerParser); weak lead on 0.0.0.0 |
| 2045379 | AudioPacketizer::Input: 32-bit overflow | complete, no variants found (whole files) |
| 2045415 | decodeAudioData: 32-bit frame count after resampling | complete, no variants found; weak lead on AudioChunkList |
| 2050380 | AudioWorklet processorOptions: shared memory without isolation | complete, no variants found (the other users of the clone flag were examined by the third audit; I read the AudioWorkletNode part) |
| 2050988 | WebCodecs audio encoder: size of the resampler's output | complete, no variants found (whole files) |
| 2051439 | FFmpegAudioEncoder: packetizer kept after a failure (no bug text) | complete, no variants found (whole file) |
| 2051891 | PMPHostWrapper: IStream length cut to 32 bits | complete, no variants found (whole file) |
| 2052401 | GraphDriver: race on mAudioStream | complete, no variants found (whole file) |
| 2053262 | AudioCallbackDriver: negative rendering time | complete, no variants found (whole files); weak lead on WriteSilence |
| 2053579 | libwebrtc PacketBuffer: comparator that isn't an order | complete, no variants found (packet buffers, reference finders, FEC, RTX, NACK, dependency descriptor); survived the last libwebrtc update |
| 2054619 | PipeWire camera: truncated Choice pod | complete, no variants found (whole files) |
| 2054620 | spa_pod_parser_getv: size of a Choice child | complete, no variants found (vendored headers that parse pods) |
| 2054624 | PipeWire camera: spa_chunk::size | complete, no variants found; weak lead on MemPtr |
| 2054625 | PipeWire camera: frame size (no bug text) | complete, no variants found |
| 2054640 | stale CORS mode with srcObject | variant: see 1 |
| 2054725 | GMP launch: node ID of another origin (no bug text) | complete, no variants found (relanding 8acb7cb93fd4 and its ten follow-ups read) |
| 2054787 | header injection by WebrtcProxyConfig.alpn | complete, no variants found (WebrtcTCPSocket(Parent) and what of the proxy config reaches the CONNECT request) |
| 2055697 | error message tells the status line of a cross-origin response | complete for error messages; variant: see 2 |
| 2055703 | screen cast: cursor bitmap offsets, negative videocrop | complete, no variants found; weak lead on the int32 sum |
| 2056791 | nr_ice_format_candidate_attribute: over-long mDNS name | complete, no variants found (every snprintf and strcpy in nICEr and nrappkit) |
| 2057034 | SipccSdp::GetMediaSection: off by one | complete, no variants found (Sipcc, Rsdparsa, the parser and their comparer) |
| 2057114 | GMP tasks after the library is unloaded | complete, no variants found (whole files; the final form is ff56538148fb) |
| 2057115 | MFCDMProxy: state without a lock | complete, no variants found (read; not tested, needs Windows) |
| 2057116 | MFMediaEngineParent: InitMediaEngine twice | complete, no variants found (read; needs Windows) |
| 2057117 | MFMediaEngineChild: message after shutdown | complete, no variants found (read; needs Windows) |
| 2057991 | MFCDMChild: promise holder on two threads | complete, no variants found (read; needs Windows); weak lead on WMFCDMImpl::Init |
| 2057994 | MFContentProtectionManager: timer after destruction | complete, no variants found (read; needs Windows) |
| 2058627 | screen cast: buffer without data planes | complete, no variants found |
| 2059127 | screen cast: cursor stride read twice | complete, no variants found (all reads of shared memory in the file) |
| 2059164 | AudioSegment::Resample: frame count cut to 32 bits | complete, no variants found (whole files) |
| 2061242 | MFMediaEngineStream: descriptor and parent source without a lock | complete, no variants found (read; needs Windows) |
| 2061287 | MFMediaEngineParent: registry of raw pointers | complete, no variants found (read; needs Windows) |

The local patches of `media/libspeex_resampler`, `libsoundtouch`, `libogg`, `libcubeb` and `ffvpx` are all still in the sources: ffvpx was checked by reversing each patch in a dry run, the others, and the five of ffvpx that overlap with later ones, by looking for the lines that they add.

# Not examined

- The dcsctp library itself (only Firefox's use of it), HLS, `nr_socket_multi_tcp`'s listening sockets and nICEr's enumeration of interfaces.
- The CoreAudio, WASAPI and AAudio backends of cubeb, and `audioipc2`'s `ipccore.rs`.
- The FLAC, Ogg and ADTS demuxers beyond the scan of the third audit; libopus, whose decoder is updated every few weeks.
- Nothing for Windows, macOS or Android was run, only read.
