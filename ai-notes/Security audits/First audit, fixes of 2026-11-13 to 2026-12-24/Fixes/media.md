# Fixes for findings/media.md (A to I, weak leads) and finding 2 with the media leads of findings/2-diffonly.md

Working copy ~/tmp/ffperf-wk/sec-media, branch `sec`, base 8c8fbd5f298c. Hashes are those of that branch. Test results are at the end.

## Fixed

- F: 3eaf2a27e2d5 relands bug 2054725 (author and message kept, adapted to `RemoteType` as a struct and to GeckoChildID). It also answers LaunchGMP when `SendInitGMPContentChild` fails.
- F: 4dd2cf19dda0 replaces its rule. The original compared origin and top-level origin with the remote type of the process. In an isolated iframe the top-level origin is of another site, so honest EME in cross-site iframes was refused. That is why test_eme_createMediaKeys_iframes.html failed and the change was backed out (100490def163). Now only the origin counts, checked with `ValidatePrincipal` against the origins that the process has loaded (`LoadedOriginSet`); opaque and empty origins are allowed. RecvGetGMPNodeId has the same check. A refused launch resolves with an error, a refused node ID is empty; neither kills the process, because a message can come late.
  - Not checked: the top-level origin. A process can ask for the ID of its own origin under any top-level site.
- G: f9d7f6408844. The stored origins are compared on a hit. If they match, the old directory and its ID stay in use, so DRM storage of existing sites is kept. If not, or for a new site, the directory is named by the first 128 bits of the SHA-256 of both origins. IDs of private windows are keyed by the origins themselves.
- H: 5f0a5925784b. The box size is compared with `INT64_MAX - offset` before adding. The rest of dom/media/mp4 and the WebM, FLAC, Ogg and ADTS demuxers don't have the pattern; MP3Demuxer.cpp has a signed addition of that kind that can't overflow (left).
- A: ab138319c4bd. `MFCDMParent::GetCDMById` also takes the manager and only finds CDMs of the same content process.
- B: 62e414f8f290. Null checks in RecvInitMediaEngine, RecvSetPlaybackRate, RecvNotifyEndOfStream, GetMediaEngineStream and MFMediaSource::NotifyEndOfStream; such messages are ignored, since they can come late.
- C: 444b24335807 refuses null audio in RecvEncode; 634284214375 checks in ParamTraits that every sample has a buffer (weak lead).
- D: b9928429313e.
- E: 75a08410ed9a. FFmpeg master has no check as of 2026-12-25. Local patch av1dec-tile-group-start.patch, listed in README_MOZILLA. CBS already refuses groups that go back, but not gaps.
- I: 51b72c9a8f9c. IPC_FAIL if a content process asks for more than the private browsing keys. The only honest sender in a content process (last-pb-context-exited) asks for those.
- Weak: 88514a895948 ImageDecoder loop. It is easier to reach than the finding says: a GIF with a broken second frame in a stream that stays open hangs the tab every time.
- Weak: 3bb8c2f04505 CopyExtradataToDescription (OOM).
- Weak: f33e0ea34672 surplus camera frames are answered with IPC_FAIL, not with a crash of the parent process.

From 2-diffonly.md:

- Finding 2: 437e35abfc0f. All 13 tasks of the decoder and encoder templates that close after an error go through `QueueCloseOnError()`, which checks the reset generation. Three web platform tests ("reset() cancels queued ... configure() error ...") were marked as failing because of it. By the letter of the specification such an error still closes the codec; those tests want the opposite.
- New, same area: 708ecc1e4c03, `EncoderAgent::Drain()` had no error state, unlike its siblings.
- New, VideoEncoder.cpp: af0a28624a4e. `encoder.configure()` a second time with only a `displayWidth` crashed the content process (release assertion in `Maybe::value()`), every time.
- Weak: 8d8a450590a5, GIF animations whose first frame has no delay were downscaled. Left: a GIF that is still loading and has shown one frame so far.
- Weak: 2fd458af13df MFTEncoder::CreateInputSample, f03aedca7e47 D3D11DXVA2Manager::SupportsConfig (H.264 and HEVC).

## Left

- ImageDecoder with a desired size of 0: the specification only wants both or neither side; it fails safely later.
- VideoDecoder.cpp, AudioDecoder.cpp, AudioEncoder.cpp and the audio encoder limits (bug 2089358): read, nothing found. Sizes and channel counts are checked in pairs and limited, FFmpegAudioEncoder refuses input of another rate or channel count. `AudioDataResource::Create()` can return null (OOM), but then the page gets a closed AudioData, which every method checks for.
- dom/media/webspeech (bug 2068323): no other out-parameter or member is read before it is set.
- NrIceCtx stream_ready and the others: traced; only stream_checking can be called for a removed stream, and that one has its null check.
- WMFVideoMFTManager::CreateBasicVideoFrame (buffer stays locked) and WMFMediaDataEncoder (odd width): functional bugs that can't be tested here.
- EncodedAudioChunk padding, mIsEncrypted, unchecked allocations in MFCDMParent, nICEr and speex, AppleVTEncoder, UpdateSrcStreamVideoPrincipal, HLS redirects (bug 1478843), SpeechRecognitionParent: no practical path, OOM only, or not small.
- nr_ice_component_finalize: dead code, harmless.

## New, not fixed

- WaveDemuxer.cpp: `mOffset = static_cast<uint32_t>(aRange.mEnd)` cuts offsets beyond 4 GiB, so a WAV file of that size starts over. Functional only; good first bug.
- A content process can still make the parent forget the device ID keys of private windows.

## Checks

"Final" is the branch as built on aclank before its last two amendments: two unused lambda captures removed (437e35abfc0f, compiled on its own without warnings) and types in TestGMPNodeIdAllowed.cpp (4dd2cf19dda0, compiled and run). "Unchanged" is the build `ipc`; "old" is 3eaf2a27e2d5 with the new tests. The commits weren't built one by one. On aclank the final build is `sec-media`, the old one `sec-media-old`; the log files `sec-media-old.t-*` are those of the final build, because the names were swapped at the time.

- gtests, final: 435 of 435 pass, each with its own PASS line.
- gtests, old: the collision, MP4 box and AV1 tests fail; the camera pool test kills the process (mach doesn't count that as a failure).
- test_eme_createMediaKeys_iframes.html: fails on old (so with upstream's version alone), passes on final.
- mochitest_eme.toml was stopped by hand: without H.264 and AAC most of it can only time out here. test_eme_playback.html: 331 checks pass, the 28 failures are types that can't be played. mochitest_eme_compat.toml: the failures are all "video/mp4"/"audio/mp4" configurations that aren't supported here.
- WebCodecs mochitests, final: 622 pass, only test_videoFrame_remote_decode.html times out, on unchanged at the same place (H.264). Crashtests: all pass but 2045057.html, which hangs on unchanged too (needs H.264).
- New tests on unchanged: test_imageDecoder_desiredSize.html gets 4 wrong values, videoEncoder-one-display-side.html ends the browser, test_imageDecoder_badFrameInOpenStream.html hangs. All pass on final.
- web platform tests webcodecs, encrypted-media, mediacapture-streams, final: the three reset tests pass now. 155 unexpected results. 72 of the 537 files also ran on unchanged, with the same failures but for two: a known intermittent one, and clearkey-mp4-setmediakeys-multiple-times-with-the-same-mediakeys, where the answer about MP4 support varies (on unchanged, one document gets a yes and then a no for the same configuration). The others need H.264, HEVC, AAC, WebGL or the drm test server; that is a judgement from names and messages, they were not run on unchanged.
- cleardata: 427 browser checks pass; 19 of 20 xpcshell tests pass, test_pbm_cleanup.js fails on unchanged too.
- dom/media/webrtc mochitests couldn't run: they install Python packages from the network.
- wc2.html (reset after a failed flush): unchanged, the content process dies with signal 11 at step 5; final, all 40 steps pass and step 5 stays configured. wc1.html needs a debug build and wasn't run.
- Encoder with only displayWidth: unchanged, signal 11; final, stays configured.
- box/bad.mp4: final, loads and no longer crashes; frag.mp4 loads as before.
- All changed Windows files compile with clang-cl; none of them was run.
- browser-webrtc: browser_devices_get_user_media.js and, on final, browser_devices_get_user_media_in_frame.js pass. browser_devices_get_user_media_multi_process.js hung once on final; repeated, it gives 363 passes and 12 failures on both builds, and it hung once on unchanged as well. browser_devices_get_user_media_paused.js didn't get its turn.

## Review round

Branch `rev` of the same working copy, base 52d2dca9e088. Hashes of commits on prime are those of prime.

Fixed:

- 36459b631340 (repairs 3cd552ae3e4c): ShmemPool::Put() only takes back a buffer that it gave out and that is still in use. The slots of such buffers still refer to them, so no list was needed. That covers unknown IDs (empty Shmem), shared memory of other PBackground actors and double releases in larger pools. The reviewers wanted `MOZ_ALWAYS_TRUE` in ShmemRecycleAllocator::ReleaseBuffer(); that would be wrong, because RemoteMediaDataEncoder releases its tickets after ActorDestroy has cleaned up the pool when the process of the encoder dies.
- efe653e6ca50 (repairs ea79d7dd3ccf): the container and the private browsing mode of the origin have to be those of the process, for the remote types of web pages, by the same rule as 78e80a109d84 (written inline; that one is part of NeckoParent::IsValidLoadInfoFrom()). Files and extensions share a process across these, so no check there. Also refuses `data:` as the origin, and logs a refused node ID.
- 38f3a8973521: opaque origins (`moz-nullprincipal:`) get a random node ID that isn't stored, like "null".
- 9b02b41c9aa8 (repairs 7dceec4e14e9): origins above 4096 bytes are treated like opaque ones, GMP names above 255 characters are refused.
- fac2092dcd45: MFMediaEngineParent::SetMediaInfo() returns the HRESULT of the source.
- 02d649f0a43e (repairs da11d5369a84): mProxyId is set once the CDM has been found.
- c32109e6eeca: MFMediaSource::mState starts as Initialized.
- 4223d2c3aa5f (repairs 1f02b29ae0d9): README_MOZILLA lists av1dec-tile-group-end.patch.
- 0287849539b6 (repairs eaa7b9588606): after a broken frame, ImageDecoder refuses the known frames behind it at once and no longer waits for the end of the stream.
- 213b542c9f6f (repairs 4dfd8b3e838c): the description of SanitizeOriginKeys() said that content processes can clear the persistent keys, and gave milliseconds instead of microseconds.

Real, but left:

- The partition key isn't checked, for the same reason as the top-level origin: the remote type of a process doesn't have it, and an iframe's process doesn't know its top-level site.
- GIFs from a stream are downscaled if only the first frame has arrived; out of memory in CopyExtradataToDescription(); node IDs lost by the change of HashString() in June (bug 2048926, upstream loses them too); messages that run between an error and the task that closes the codec.
- Any content process can make the parent forget the device ID keys of private windows. It only changes the IDs.
- nr_reg_register_callback() calls strlen() before its null check: no caller passes null. MFMediaEngineStream with a sample above 4 GiB: can't happen. ArrayOfRemoteAudioData::Fill() for one sample: unused.
- The AV1 test puts a partial tile group into an OBU_FRAME, which the specification forbids. FFmpeg takes it; if that changes, use OBU_FRAME_HEADER plus OBU_TILE_GROUP.
- Style, wording of commit messages, literals in tests.

Wrong or already done:

- ReadFromFile() was fixed on prime before this round (negative size, PR_CREATE_FILE).
- `displayHeight` defaulting to the height: the "width" in the specification there looks like a typo.

Checks (build `sec-media` on aclank, made from `sec-final`):

- gtests (GMPNodeIdAllowed, GeckoMediaPlugins, TestCamerasParent*, *GMP*, *CDM*, MediaDataEncoderTest): 390 of 390 pass. With ShmemPool.cpp, GMPServiceParent.cpp and ImageDecoder.cpp of prime and the new tests, the four changed tests fail, and test_imageDecoder_badFrameInOpenStream.html hangs.
- Browser tests of EME in containers, in private windows, with "forget this site" and at the start of the GMP service, the DRM prompt, and browser_devices_get_user_media.js: 994 checks pass.
- test_eme_createMediaKeys_iframes.html, test_eme_initDataTypes.html, test_eme_requestKeySystemAccess.html, test_eme_session_callable_value.html, three ImageDecoder and three other WebCodecs mochitests pass. test_eme_detach_media_keys.html, test_eme_request_notifications.html (hang) and test_eme_getstatusforpolicy.html (one failure) do the same on `ipc`; test_eme_missing_pssh.html hangs on both.
- Five encrypted-media web platform tests: the same results as `ipc`.
- A page with the fake camera in the parent process (`media.getusermedia.camera.fake.force`): frames keep coming with one stream, two streams, larger and smaller sizes, and after ten quick restarts. A page that creates media keys in sandboxed frames works as on `ipc`.
- No "Processing error" in the logs.
- MFMediaEngineParent.cpp and the wmf files compile with clang-cl; not run.
- Not built one commit at a time.
