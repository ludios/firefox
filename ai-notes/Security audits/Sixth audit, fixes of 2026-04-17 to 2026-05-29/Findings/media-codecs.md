# media-codecs: variant analysis of the upstream fixes of 2026-04-17 to 2026-05-29

No confirmed and no likely finding. All 19 bugs of the group are fixed in the tree and I found no exploitable or memory-unsafe sibling. References are for `/home/at/tmp/secaudit6-src` (e3174bbb2a0b).

How this was checked: nearly everything by reading. At the end I ran small tests on Linux (software decoders only, no H.264/HEVC/AAC), listed under "What was run". There was no ASan build, so those tests would only show assertions, crashes, wrong pixels and samples, and unwritten output bytes, not a small out-of-bounds read. Windows, macOS and Android code was only read.

## Findings

None.

## Weak leads

Crashes that are safe (null pointer, release assert, bounds check):

- `PipelineListener::RenderVideoFrame` (`dom/media/webrtc/transportbridge/MediaPipeline.cpp:1665`) uses `buffer.GetI420()` without a null check; it is null for kI444, kI422, kI010, kI210 and kI410, which libwebrtc's VP9 decoder (profiles 1-3) and dav1d decoder (kI444) return. Not reachable with default prefs as far as I read: `MediaDataCodec::CreateDecoder` returns `WebrtcMediaDataDecoder` (native images), and `RemoteMediaManagerChild::Supports` answers "supported" while the process's answer is still missing. Needs `media.navigator.mediadatadecoder_vpx_enabled` or `_av1_enabled` off, or a build or system where no module decodes the codec. Controlled by a WebRTC peer; null dereference in the content process, upstream has it too. Fix: `ToI420()` and a null check. `VideoConduit.cpp:1953` has the same pattern (latency test only). Not reproduced.
- `AudioData::SetTrimWindow`: `MOZ_RELEASE_ASSERT(!trimBefore.IsBase(mRate))` could fire; no producer found that gets there.
- `WebrtcGmpVideoEncoder::Encoded` uses `data->frame_config` before `data.isNothing()`: release assert for a keyframe with an unknown timestamp from the plugin.
- `H264::ExtractSVCTemporalId` and `AnnexB::ExtractExtraDataForAVCC` index without a limit; bounds-checked arrays, encoder output only.

Possible memory errors with a missing link:

- `H265::DecodeSPSFromSPSNALU` has no counterpart of H264's `IsDimensionValid`: a width up to 2^32-2 with height 1 passes the area check and becomes a negative `gfx::IntSize` in `HEVCChangeMonitor::UpdateConfigFromExtraData`. Software output is protected by `ValidateBufferAndPicture`; the hardware decoders (VA-API, WMF, VideoToolbox, MediaCodec) weren't traced. A dimension limit as in H264 would be cheap.
- `AudioConverter::Process(ArrayT&, const Value*, size_t)` (`AudioConverter.h`) mixes channels into `aOutBuffer` but resamples from `aInBuffer`: over-read if both channel count and rate differ. No caller does that.
- `AudioSegment::ResampleChunks` treats all chunks in the format of the last non-silent one: over-read if S16 and float chunks were mixed. No producer mixes them.
- `OmxDataDecoder.cpp` `CreateYUV420VideoData` takes the height from `mTrackInfo` and stride and slice height from the port definition without comparing them (Linux with an OpenMAX library, behind a pref).
- `AlignedBuffer`'s adopting constructor (925a8c01e05a) gives no padding for an aligned transferred buffer; only an in-process decode with an old system libavcodec would read it directly.
- `H264ChangeMonitor`'s constructor, `AV1ChangeMonitor::UpdateConfig` and `VPXChangeMonitor::CheckForChange` modify a `MediaByteBuffer` that other threads may hold; no concurrent reader found, not exhaustive.
- Android: `SharedMemory(Parcel)` trusts the size from the other process (SIGBUS). `Codec.java` `OutputProcessor.onRelease` releases the head of the queue whatever sample is given, and `obtainOutputSample` sends the sample even if the copy failed.
- `mediacodecenc.c`: `mediacodec_send` doesn't check `ff_AMediaCodec_getInputBuffer` for NULL, `mediacodec_receive` doesn't compare offset+size with `out_size`; `mediacodec_wrap_sw_audio_buffer` doesn't check for a channel count of 0. All rely on the system's MediaCodec.
- `WMFVideoMFTManager::CreateBasicVideoFrame` checks the buffer length only without `IMF2DBuffer` (relies on the MFT), and some error paths return without unlocking the buffer.
- `AppleVTEncoder::CreateCVPixelBuffer` hands three planes to `CVPixelBufferCreateWithPlanarBytes` with `kCVPixelFormatType_444YpCbCr8`, which as far as I know is a packed format, and ignores the picture's origin. Needs macOS to check.

Resource use, stale data:

- `MediaCache::AllocateAndWriteBlock` fills `mBlocks` up to the offset: a server that answers 206 with a Content-Range start far beyond the request makes the content process allocate up to 2 GB (its own process only).
- `FileBlockCache::PerformBlockIOs` ignores a failed `WriteBlockToFile` (disk full): later reads give the block's previous content, possibly of another resource of the same process.
- `H264` `max_num_reorder_frames` up to 2^32-2: `GMPVideoDecoder` then queues all frames (memory only).
- `dumbUpDownMix` (`AudioConverter.cpp`): the loop that zeroes extra channels has a negative bound; stale audio at most.

Only functional, worth a small fix:

- **WAV with a frame size that doesn't divide 768 bytes swaps channels (reproduced).** `DATA_CHUNK_SIZE` in `dom/media/wave/WaveDemuxer.h` is 768, so with 5 or 7 channels of 16 bits (or 3 channels of 24 bits) each chunk begins in the middle of a frame: the rest of the frame is dropped and the channels rotate. 5 channels, 5000 frames: `decodeAudioData` gives 4948 frames, and at frame 100 the channels hold 5,1,2,3,4. Upstream has it too. Fix: round the chunk size down to a multiple of the block size.
- A VideoFrame created with `init.layout` ignores the plane offsets and strides (reproduced: `copyTo` returns samples from the wrong places of the given buffer, in bounds).
- The alpha path of `VideoData::CreateAndCopyData` ignores the crop and treats 4:4:4 chroma as 4:2:0. `VPXDecoder::DecodeAlpha` dereferences null in an NS_ASSERTION (debug only).
- `BufferTextureHost::PushResourceUpdates` ignores display.x/y. `PlanarYCbCrData::From(SurfaceDescriptorBuffer)` drops the transfer function and HDR metadata. `YCbCrTextureClientAllocationHelper::IsCompatible` doesn't compare colour range and HDR metadata.
- `CopySamples` in `AudioData.cpp` computes `mFrameOffset * aSourceChannelCount` in 32 bits (wrong data, in bounds). `WAVTrackDemuxer::UpdateState` truncates the offset to 32 bits. `AudioSegment::AppendSegment` drops `mVolume`. `AppleATDecoder::SetupChannelLayout` reads the bitmap from the new zeroed buffer.
- A 206 with an unaligned Content-Range start commits a media cache block whose beginning is old data of the same stream.

## What was run

Scripts are in `/home/at/tmp/secaudit6/work/media-codecs/`. Run a page with `timeout 58 python3 page.py BROWSER PAGE` (`BROWSER`: `/home/at/tmp/secaudit6/ff/firefox` or `/home/at/tmp/secaudit6/ffdbg/firefox`), and `timeout 110 python3 vf.py BROWSER 7`. Run `mkfiles.sh` first for `play.html`. Ports 30690 and 30691.

- `vf.py` with `www/vf.html`, `www/nv12.html` (optimized): VideoFrame from buffers of 1x1 to 7x7 with several visible rectangles, `copyTo` in the native and the four RGB formats. Every byte was written and nothing past the end. Samples are right except with `init.layout` (above). The script also reports "wrong samples" for RGBX and BGRX (the X byte becomes 255) and for NV12 with an odd luma size (an error of the script; `nv12.html` shows the right result). The 4:2:2, 4:4:4, 10-bit and 12-bit formats can't be constructed (NotSupportedError), so they weren't covered.
- `www/enc.html` (both browsers): VP8, VP9 and AV1, encode and decode, 14 sizes from 1x1 to 200x1 through one decoder (resolution changes in mid-stream), I420 and NV12 input. All samples right.
- `www/aud.html` (both browsers): AudioData conversions with up to 32 channels, `decodeAudioData` of WAV with up to 32 channels at 6 rates and 4 sample formats, Opus and Vorbis encoders. No uninitialised or wrong values except the WAV length above.
- `www/mut.html`: about 2500 (optimized) and 8300 (debug) decoder runs with mutated VP8, VP9 and AV1 chunks. No assertion or crash.
- `www/play.html` (debug): about 9700 mutated files from `dom/media/test` in a video element, of which about 1900 loaded, and about 1200 through `decodeAudioData`. No crash; the only assertion was "We should have the Content-Type", caused by the script's untyped blobs in the first three runs.

## Bugs of the group

"Read" means the fix and the code around it and its siblings were read; "run" means that a test above also exercised the path.

| Bug | What | Result |
| --- | --- | --- |
| 2015268 | Display rectangle beyond the planes in the compositor | complete, no variants found (read) |
| 2018102 | VPX alpha plane of another size than luma | complete, no variants found (read) |
| 2019109 | Descriptor, display and chroma checks in RemoteImageHolder | complete, no variants found (read, including the newer YCbCr readback of bug 1969762) |
| 2021955 | AudioConverter channel arithmetic | complete, no variants found (read) |
| 2024441 | Sizes of black images | complete, no variants found (read) |
| 2025485 | AudioData::SetTrimWindow with an incompatible timebase | complete, no variants found (read) |
| 2027247 | Truncated offsets from Content-Range in the media cache | complete, no variants found (read) |
| 2029070 | alloca in libvorbis | complete, no variants found (read; libopus celt and silk internals not) |
| 2030381 | Enums in media IPC | complete, no variants found (read) |
| 2030747 | AudioConverter frame arithmetic | complete, no variants found (read) |
| 2031524 | Uninitialised bytes from VideoFrame.copyTo | complete, no variants found (read; run for 8-bit 4:2:0, NV12 and RGB) |
| 2032264 | MediaCodec encoder in ffvpx, NULL format | complete, no variants found (read) |
| 2034763 | P010/P016 chroma de-interleaving and gap bytes | complete, no variants found (read; no public bug text) |
| 2034978 | image/ImageUtils.cpp | complete, no variants found (read) |
| 2035081 | SPS picture order count cycle | complete, no variants found (read; no public bug text) |
| 2038465 | decodeAudioData with varying channel counts | complete, no variants found (read; varying counts not run) |
| 2038473 | Padding of extradata for FFmpeg | complete, no variants found (read) |
| 2039050 | Android shared memory smaller than the data | complete, no variants found (read) |
| 2039651 | Rewrite of the decodeAudioData code | complete, no variants found (read; run with constant channel counts and mutated files) |

## Not examined

- The Rust `mp4parse` crate (only its C++ consumer), the event loop of `MFTEncoder.cpp`, variable-length arrays in libopus celt and silk, products of header values inside libvpx, libaom and dav1d, the libyuv copies in `media/libvpx` and `third_party/aom`.
- `OmxDataDecoder.cpp` in depth, AudioWorklet buffers, the negative HEVC size in the hardware decoders.
- No H.264, HEVC or AAC was decoded in the tests, and nothing was run on Windows, macOS or Android.
