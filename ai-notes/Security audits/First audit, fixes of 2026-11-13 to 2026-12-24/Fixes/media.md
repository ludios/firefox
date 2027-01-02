# Fixes for findings/media.md (A to I, weak leads) and finding 2 with the media leads of findings/2-diffonly.md

Working copy ~/tmp/ffperf-wk/sec-media, branch `sec`, base 8c8fbd5f298c. Test results are at the end.

## Fixed

- F: 8acb7cb93fd4 relands bug 2054725 (author and message kept, adapted to `RemoteType` as a struct and to GeckoChildID). It also answers LaunchGMP when `SendInitGMPContentChild` fails.
- F: ae2d3b1e6bf3 replaces its rule. The original compared origin and top-level origin with the remote type of the process. In an isolated iframe the top-level origin is of another site, so honest EME in cross-site iframes was refused. That is why test_eme_createMediaKeys_iframes.html failed and the change was backed out (100490def163). Now only the origin counts, checked with `ValidatePrincipal` against the origins that the process has loaded (`LoadedOriginSet`); opaque and empty origins are allowed. RecvGetGMPNodeId has the same check. A refused launch resolves with an error, a refused node ID is empty; neither kills the process, because a message can come late.
  - Not checked: the top-level origin. A process can ask for the ID of its own origin under any top-level site.
- G: 5921f8c6d883. The stored origins are compared on a hit. If they match, the old directory and its ID stay in use, so DRM storage of existing sites is kept. If not, or for a new site, the directory is named by the first 128 bits of the SHA-256 of both origins. IDs of private windows are keyed by the origins themselves.
- H: 1ff2c3d51799. The box size is compared with `INT64_MAX - offset` before adding. The rest of dom/media/mp4 and the WebM, FLAC, Ogg and ADTS demuxers don't have the pattern; MP3Demuxer.cpp has a signed addition of that kind that can't overflow (left).
- A: b4c082b9d7b0. `MFCDMParent::GetCDMById` also takes the manager and only finds CDMs of the same content process.
- B: 115908c50fee. Null checks in RecvInitMediaEngine, RecvSetPlaybackRate, RecvNotifyEndOfStream, GetMediaEngineStream and MFMediaSource::NotifyEndOfStream; such messages are ignored, since they can come late.
- C: 366580d5defd refuses null audio in RecvEncode; 1520c08f26f1 checks in ParamTraits that every sample has a buffer (weak lead).
- D: 402a0acd5a77.
- E: 412975fa9dd9. FFmpeg master has no check as of 2026-12-25. Local patch av1dec-tile-group-start.patch, listed in README_MOZILLA. CBS already refuses groups that go back, but not gaps.
- I: 10422835c58e. IPC_FAIL if a content process asks for more than the private browsing keys. The only honest sender in a content process (last-pb-context-exited) asks for those.
- Weak: 88514a895948 ImageDecoder loop. It is easier to reach than the finding says: a GIF with a broken second frame in a stream that stays open hangs the tab every time.
- Weak: e6fdd26cab9f CopyExtradataToDescription (OOM).
- Weak: 659a901207e6 surplus camera frames are answered with IPC_FAIL, not with a crash of the parent process.

From 2-diffonly.md:

- Finding 2: 4bf80f576d0e. All 13 tasks of the decoder and encoder templates that close after an error go through `QueueCloseOnError()`, which checks the reset generation. Three web platform tests ("reset() cancels queued ... configure() error ...") were marked as failing because of it. By the letter of the specification such an error still closes the codec; those tests want the opposite.
- New, same area: 781da1e93586, `EncoderAgent::Drain()` had no error state, unlike its siblings.
- New, VideoEncoder.cpp: 888b5bc895ed. `encoder.configure()` a second time with only a `displayWidth` crashed the content process (release assertion in `Maybe::value()`), every time.
- Weak: f0e739e9d22f, GIF animations whose first frame has no delay were downscaled. Left: a GIF that is still loading and has shown one frame so far.
- Weak: ca15dd8498d5 MFTEncoder::CreateInputSample, a23aa69b72ad D3D11DXVA2Manager::SupportsConfig (H.264 and HEVC).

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

"Final" is the branch as built on aclank before its last two amendments: two unused lambda captures removed (4bf80f576d0e, compiled on its own without warnings) and types in TestGMPNodeIdAllowed.cpp (ae2d3b1e6bf3, compiled and run). "Unchanged" is the build `ipc`; "old" is 8acb7cb93fd4 with the new tests. The commits weren't built one by one. On aclank the final build is `sec-media`, the old one `sec-media-old`; the log files `sec-media-old.t-*` are those of the final build, because the names were swapped at the time.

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

- 5d21c6a9bb1f (repairs 659a901207e6): ShmemPool::Put() only takes back a buffer that it gave out and that is still in use. The slots of such buffers still refer to them, so no list was needed. That covers unknown IDs (empty Shmem), shared memory of other PBackground actors and double releases in larger pools. The reviewers wanted `MOZ_ALWAYS_TRUE` in ShmemRecycleAllocator::ReleaseBuffer(); that would be wrong, because RemoteMediaDataEncoder releases its tickets after ActorDestroy has cleaned up the pool when the process of the encoder dies.
- 1d7b237d9cfe (repairs ae2d3b1e6bf3): the container and the private browsing mode of the origin have to be those of the process, for the remote types of web pages, by the same rule as c99b043149fd (written inline; that one is part of NeckoParent::IsValidLoadInfoFrom()). Files and extensions share a process across these, so no check there. Also refuses `data:` as the origin, and logs a refused node ID.
- 7a2d8c8ee82c: opaque origins (`moz-nullprincipal:`) get a random node ID that isn't stored, like "null".
- 1a112fc7a914 (repairs 5921f8c6d883): origins above 4096 bytes are treated like opaque ones, GMP names above 255 characters are refused.
- 51c9538ff5b2: MFMediaEngineParent::SetMediaInfo() returns the HRESULT of the source.
- 39f2f684ad35 (repairs b4c082b9d7b0): mProxyId is set once the CDM has been found.
- 078bd2e17059: MFMediaSource::mState starts as Initialized.
- eacb5686b9c7 (repairs 412975fa9dd9): README_MOZILLA lists av1dec-tile-group-end.patch.
- 820533746dbe (repairs eaa7b9588606): after a broken frame, ImageDecoder refuses the known frames behind it at once and no longer waits for the end of the stream.
- 0f7960863c1b (repairs 10422835c58e): the description of SanitizeOriginKeys() said that content processes can clear the persistent keys, and gave milliseconds instead of microseconds.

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
