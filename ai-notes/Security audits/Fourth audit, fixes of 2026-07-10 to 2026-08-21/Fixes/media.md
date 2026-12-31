# media: fixes

Working copy `~/tmp/ffperf-wk/s4-media`, branch `sec`, 12 commits on e2b1800c89f8. Built on aclank (`exit 0`); after that build only `test_source_after_decode_error.html` changed. Everything of the list is fixed, nothing is dropped.

## Commits, in order

1. 66c06008861b Drop the video image when a media element drops its decoder (K1)
2. 2d68c4a0fcdd Forget the encryption init data when a media element drops its decoder (new, see below)
3. 5e0793a60e99 Return no tags of cross-origin media from mozGetMetadata() (K2)
4. 66e15d8feae8 Refuse Vorbis codebooks with a value mapping but no dimensions (K3; `media/libvorbis/codebook-dimensions.patch`, listed in `moz.yaml`)
5. a7287d0496ec Copy the sample for VideoToolbox in AppleVTDecoder (J1, not compiled)
6. 68b977c73620 Check the subsample sizes after the Annex B conversion on Android (J3, not compiled)
7. 9f91443f8a33 List the missing patches in the README of ffvpx
8. 5900e61b826f Refuse VP8 frames whose header ends past its partition in VA-API (J2; `media/ffvpx/vaapi-vp8-partition-size.patch`)
9. f0061458a44c Return an AVERROR when libaom refuses a layer ID (J4; `libaomenc-svc.patch` changed, too)
10. 736cdba45069 Refuse AV1 with temporal layers but without a bitrate (J4)
11. 42961711aba8 Refuse a default constant IV that isn't 8 or 16 bytes long (weak lead)
12. 2249dcd8c5c7 Fail when a surface can't be converted to BGRA for a VideoFrame (weak lead)

## Notes per finding

- K1: the reset is in `ShutdownDecoder`, not only in `QueueLoadFromSourceTask`, because a load stopped by `window.stop()` before its metadata, followed by an appended `<source>`, starts a new decoder without `DoLoad`. That second way is from reading, not reproduced. `mFirstFrameLoaded` still isn't reset (as the finding proposes): it only affects readyState, and there is no image to read any more.
- K2: check instead of removal, as asked.
- K3: also refuses more than 127 dimensions, which the signed char can't hold. Not done: `FFmpegDataDecoder::InitDecoder` holds a process-wide lock during `avcodec_open2` (hardening).
- J1: Apple's documentation confirms that a NULL memoryBlock is allocated with the blockAllocator, at once with kCMBlockBufferAssureMemoryNowFlag, and that CMBlockBufferReplaceDataBytes copies. Costs one copy per frame.
- J2: the `vpx_rac_is_end` check that the finding proposes would do nothing (true only after more than ten reads past the end). The fix compares the macroblock offset with the partition size. `~/tmp/secaudit4/work/fix-media/vp8part.py`: 0 of 1328 real frames refused (878 of dom/media/test, 450 tiny ones from libvpx). No VA-API driver to test with.
- J3: `MediaDrmRemoteCDMParent::CreateCryptoInfo` has the check already.
- J4: `ff_encode_encode_cb` can't be reached with a positive value from there any more; commit 9 has no test of its own, because commit 10 refuses the only known configuration.

## New bug found (commit 2)

An encrypted file without MSE is refused, but its init data stayed for the next `<source>`: a MediaSource got an `encrypted` event with the key IDs of a cross-origin file, and a clear file was refused as encrypted. Upstream (origin/main) has the same code.

## Tests

New: `test_source_after_decode_error.html`, `test_source_after_encrypted_source.html`, `test_metadata_cross_origin.html` (dom/media/test), `test_audioDecoder_vorbis_codebook.html`, `test_videoEncoder_av1_svc_bitrate.html` (dom/media/webcodecs/test), gtest `MoofParser.sinf_constant_iv_size`. All pass on s4-media and all fail on `s4-media-base` (rb1231 plus the test files).

On s4-media (logs `s4-media-*.log` in `aclank:~/tmp/ffperf-wk/sec-all-out/`):

- mochitests of dom/media/test, dom/media/mediasource/test, dom/media/webcodecs/test: 4 files fail, the same 4 on the unfixed build (test_accumulated_play_time, test_captureStream_audioLoopBack, test_setSinkId_after_loop, test_eme_protection_query).
- 197 gtests, dom/media crashtests (230), 8 picture-in-picture tests: no failure.
- WPT media-elements, the-video-element, video-rvfc, mediacapture-fromelement, 5 webcodecs files, 1 clearkey file: only two unexpected passes (preserves-pitch).
- reftests webm-video and dom/media: offset-1.xhtml fails, on the unfixed build, too.

Reproducers with the fixed build: K1 (2D, ImageBitmap, VideoFrame, WebGL, WebGL2), K2, K3 (both) and J4 no longer work. No WebGPU adapter here, so its external textures weren't run (same getter as the others).

## For whoever runs media tests next

`~/tmp/secvar-2026-12-25/sectest-media.sh` has no sound while another run has its PulseAudio up ("D-Bus name org.PulseAudio1 already taken"): every playback test times out. `~/tmp/secaudit4/work/fix-media/sectest-media.sh` is a copy without that problem. To stop such a run, kill the `mach` process; it survives its bwrap.

`libaomenc-svc.patch` didn't reverse cleanly on today's `libaomenc.c` before my change either (its context is from an older FFmpeg).
