# Fixes of agent media

Copy `~/tmp/ffperf-wk/s5-media`, branch `sec`, 4a6c34557715..b6763d582013. Built on aclank as s5-media.

## Commits

| Commit | Finding | What |
|---|---|---|
| a7833cbc58e3 | 5K1 | `MediaKeys` keeps itself alive with a `RefPtr` that is cleared when its creation settles or it is shut down, instead of by comparing promise ids with 0. Also ends a leak when the document goes away during the creation. |
| 1f1f35bf6de4 | 5K2 | `AudioWorkletGlobalScope` has an IID of its own, so the check of bug 2042269's fix can fail. |
| 19643677130a | 5J1 | A failed `InitVulkanDecoder()` cleans up in the order of `ProcessShutdown()`. |
| 8d7cb71e3b88 | 5J2 | `InitCopyRingBuffer()` waits for all copies before it frees their images. New images also if only the pixel format changes; the old size is forgotten before the images are freed. |
| 01741c7421da | weak lead (Vulkan) | The DRM format of the dma-buf comes from the decoded frame, not from the container's color depth. |
| c0c1f4204cc1 | 5J3 | A new buffer makes the engine compute the rate again, which drops a resampler with the wrong number of channels. |
| 7a343e3ec908 | 5J4 | An invalid VBRI header leaves no seek table behind. |
| c7148849a664 | 5J5 | HEVC SPS: sizes from 1 to INT32_MAX; the conformance window crops all four sides and has to leave something. |
| 835eebbe5ab3 | 5J6 | `VideoFrameConverter` and `ImageBuffer::ToI420` start at the picture's origin. `PictureRegionOf()` rounds odd origins down for the chroma. |
| 29c9e2087a09 | functional (Ogg) | Only the first audio stream is used, whatever its codec. |
| 742b00c96da9 | weak lead (capture) | No null timer if the frame rate changes after the captured window was closed (parent crash). |
| b6763d582013 | weak lead (data channel) | Null check in `DataChannel::SetStream()`. |

5K1, other places with promise ids: the CDM proxies and the parent side don't treat 0 or a repeated id specially; after 2^32 calls a page can only mix up its own promises.

## Tests

New ones, all shown to fail without the fixes:

- gtests `MP3VBRHeader.TruncatedXingAndInvalidVBRI`, `H265.PictureSizeFitsIntSize`, `H265.ConfWindowCropsAllSides`, `H265.ConfWindowHasToLeaveSamples`, `VideoFrameConverterTest.SendsPictureOfCroppedImage`, `WebrtcImageBuffer.ToI420ReturnsPictureOfCroppedImage`, `MediaImageConversion.PictureRegionOfOddOrigin`: 7 of 82 fail in a build of s5-media with the fixes taken out in the overlay (`gtest-unfixed.sh`, log s5-media-gtest-unfixed).
- mochitests `test_ogg_multiple_audio_codecs.html` (both orders fail), `test_audioBufferSourceNodeNullBufferWhileResampling.html` (crash), `test_paintWorklet_audioWorkletProcessor.html` (8 of 30 worklets construct the object; it depends on memory after the global, so it makes 30): run on s4-all in the overlay, in place of existing tests (`sectest-newtests.sh`, logs s5-media-newtests-unfixed and s5-media-paint-unfixed).

No test: a7833cbc58e3 (2^32 calls; the reproducer sets the counter), the three Vulkan commits (no hardware), 742b00c96da9 (the suites can't close a captured window), b6763d582013 (timing).

Runs on s5-media (logs in ~/tmp/ffperf-wk/sec-all-out on aclank):

- gtests s5-media-gtest1: 494 of MP3, H264/H265, converters, conduits, Ogg, MP4, GMP, CDM: 0 failures.
- mochitests s5-media-webaudio (dom/media/webaudio/test, dom/media/mediasource/test): 0 unexpected. s5-media-paint (dom/worklet/tests): 0 unexpected.
- mochitests s5-media-webrtc (data channels, screen and window capture, in Xvfb): 16 of 17 pass. `test_getUserMedia_basicScreenshare.html` times out ("Fullscreen request aborted" in Xvfb), and does on s4-all too; the screen capture test with a peer connection passes.
- mochitests s5-media-suite (dom/media/test: compat, eme, eme_compat, seek and the main manifest): 231 of 234 pass; the other three are the ones that the brief lists as failing anyway (`test_captureStream_audioLoopBack`, `test_setSinkId_after_loop`, `test_eme_protection_query`).
- WPT s5-media-wpt2 (encrypted-media/clearkey-*, AudioBufferSourceNode, AudioWorklet, four of WebCodecs, css-paint-api): 237 tests, 0 unexpected. encrypted-media/drm-* was stopped: it needs Widevine and a license server, and only times out here.

The Python of the TURN bridge that sectest-media.sh wants is gone (`sec-gfx4-check/bridge-python`), so every run with WebRTC tests stops at the start. The copy of the script in fix-media uses a stub that only listens; enough for tests without a TURN server.

## Reproducers, unfixed browser (ff) against the fixed one (ff-media)

| Reproducer | ff | ff-media |
|---|---|---|
| media-system/eme/run.py (promise counter set to 0xffffffff) | content process dies with signal 11 | lives, the MediaKeys still works |
| media-system/paint/run.py notouch | "made in PaintWorkletGlobalScope" | "TypeError: AudioWorkletProcessor constructor: Illegal constructor." |
| media-codecs/page.py absn3.html | tab crash | all 2400 sources end, rendering finishes |
| media-codecs/page.py mp3toc.html | tab crash (std::out_of_range) | seeks |
| fix-media/newtests.py oggprobe.html | 12 of 16 combined files give noise, the wrong stream or an error | all 16 give the first stream |

Scripts: ~/tmp/secaudit5/work/fix-media/. The fixed browser is in ~/tmp/secaudit5/ff-media (can be deleted).

## Not run, only read

The Vulkan commits compile for all FFmpeg versions, but nothing of them was run. The order in 19643677130a is the one of `ProcessShutdown()`. In 8d7cb71e3b88, the fences are made signaled, so the first wait returns at once; a fence that was reset before a failing submit makes the wait end after a second with an error.

## Behavior changes

- An Ogg file with Opus first and Vorbis second plays the Opus stream (before: the Vorbis one).
- Frames with an odd crop origin are converted and sent, with chroma that is up to one luma sample off (before: dropped).
- HEVC files whose SPS crops on the left or at the top get the right size.
- A video over Vulkan whose copies hang for over a second at a change of its size gives a decode error.

## Left

- 5K3, 5K4: Android only, left as asked.
- Fence reset before a failing `vkQueueSubmit`: `Cleanup()` would wait forever, but the submit only fails when out of memory or if the device is lost.
- `OggCodecState::AddVorbisComment`: the length is one too long, but nothing shows the extra NUL.
- `WebMBufferedState::GetNextKeyframeTime`: dead code.
- nestegg's unchecked allocations: only when out of memory, and vendored.
- `.value()` of an invalid `CheckedInt` in `H265.cpp`: debug builds only.
- `DMABufSurface`'s and `WebrtcGmpVideoEncoder::Encoded`'s release assertions: safe crashes.
- The rest of the weak leads: no known path, or macOS only.

## New on the way, not fixed

- `H265.cpp`, `ParseVuiParameters`: the size of the default display window is a product of the offsets, where the specification (E-68 to E-71) takes their sum from the picture size. Only files with such a window get a wrong display size. Functional.
- `FFmpegVideoDecoder::CreateImageVulkan`: if `av_hwframe_map` fails with direct export (off by default), the fallback doesn't really copy.
- `AppleVTEncoder::CreateCVPixelBuffer` takes cropped frames from the coded origin too (macOS, known from an earlier report).
