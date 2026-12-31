# media-codecs, fifth audit

Lines are for `/home/at/tmp/secaudit4-src`. The table at the end tells what was examined and how deeply. Findings 1 and 2 are memory safety; 3 and 4 are content process crashes that a page can cause and that I reproduced; 5 and 6 are functional.

## 1. A failed Vulkan decoder init destroys the VkDevice, and shutdown then uses it

- Rating: LIKELY (every line read; not reproduced, because it needs a GPU with Vulkan video and a second hardware decoder). The one link not verified is that a VA-API or V4L2 fallback succeeds on such a machine.
- Severity guess: moderate. Use after free of driver and loader objects in the RDD process, reached from a page by choice of codec. Linux only. The pref `media.hardware-video-decoding-vulkan.enabled` is `@IS_NIGHTLY_BUILD@`, so it is on here, but `widget/gtk/GfxInfo.cpp` allows only NVIDIA >= 580.76.5 unless it is forced.
- Original: bug 2046660 (983886da304f), which fixed the order in which `ProcessShutdown` releases Vulkan objects.
- Variant: `dom/media/platforms/ffmpeg/FFmpegVideoDecoder.cpp`, `InitVulkanDecoder()`, scope exit about line 764:

```cpp
  auto releaseVulkanDecoder =
      MakeScopeExit([&]() MOZ_NO_THREAD_SAFETY_ANALYSIS {
        if (mVulkanDeviceContext) {
          mLib->av_buffer_unref(&mVulkanDeviceContext);
        }
        ReleaseCodecContext();
        VulkanDeviceHolder::Drop(mVulkanDeviceHolder);
      });
```

- Path: `ProcessInitHWDecoder` -> `InitVulkanDecoder` -> `CreateVulkanDeviceContext`, which ends with `mVulkanDecoder.InitCtx(...)` (sets `mDevice`, creates command pools, command buffers and fences) -> a later step fails: `CheckDecodeCapabilities` (the codec's extension isn't enabled on the device), `VulkanCanDecodeFormat` (H.264 with libavcodec before 61.19.100 on a driver that decodes only into coincident images), `AllocateExtraData` or `avcodec_open2` -> the scope exit drops the last references, so `~VulkanDeviceHolder` destroys the VkDevice, but nothing calls `mVulkanDecoder.Cleanup()` -> `ProcessInitHWDecoder` tries `InitVAAPIDecoder` and `InitV4L2Decoder` on the same object -> one succeeds -> `ProcessShutdown` sees `IsHardwareAccelerated()` and `mVulkanDecoder.mDevice` and runs `FFmpegVulkanVideoDecoder::Cleanup()` (`FFmpegVulkanVideoDecoder.cpp:66`): `vkWaitForFences`, `vkFreeCommandBuffers`, `vkDestroyCommandPool`, `vkDestroyFence` on the destroyed device.
- Refutation tried: another live decoder that holds the device keeps it alive, so it needs to be the only one; if all hardware decoders fail, `IsHardwareAccelerated()` is false and the objects only leak; nothing else resets `mDevice`.
- Upstream too (code from bugs 2058347 and 2069551).
- Fix: in the scope exit do what `ProcessShutdown` does, in its order: `ReleaseCodecContext()`, `if (mVulkanDecoder.mDevice) mVulkanDecoder.Cleanup();`, unref `mVulkanDeviceContext`, `Drop`.

## 2. A size change during Vulkan decoding destroys images that the GPU may still be writing

- Rating: LIKELY (read; not reproduced for the same reason). What the driver does with a pending copy into a destroyed image isn't known.
- Severity guess: low to moderate. GPU side use after free or a lost device, from a page through a stream that changes its size. Linux, same prefs as 1.
- Original: bug 2046660 (983886da304f), teardown order.
- Variant: `InitCopyRingBuffer` in `dom/media/platforms/ffmpeg/FFmpegVulkanVideoDecoder.cpp:1356`. On a new frame size it destroys the ring's `VkImage`s and frees their `VkDeviceMemory`. It doesn't wait for `mCopyFence[]`, although `PrepareImageToDRM` (line 1659) submits the copies into these images asynchronously ("Do not block decoder on vkWaitSemaphores"). `Cleanup()` does wait for these fences.
- Refutation tried: nothing between the last submit and the destruction waits for the queue; the exported dma-buf file descriptors keep the memory alive for the compositor, but not the `VkImage` that the pending command buffer names.
- Related in the same function: the early return on equal width and height ignores a changed `aSwFormat`.
- Upstream too.
- Fix: wait for all `mCopyFence` before destroying the images, as `Cleanup()` does, and also compare the format in the early return.

## 3. Setting `buffer = null` while an AudioBufferSourceNode's resampler drains crashes the content process

- Rating: CONFIRMED, reproduced in the optimized and the debug build.
- Severity guess: low, a crash and no memory corruption: `nsTArray`'s bounds check, which is a release check, stops it. [WEB], all platforms.
- Original: bug 2050988 (674af2e58ed1, 52af3b745a2a, 8e4a7da8a45a, 3bdafc48e860), channel counts and lengths around the speex resampler.
- Variant: `dom/media/webaudio/AudioBufferSourceNode.cpp`, `AudioBufferSourceNodeEngine::CopyFromInputBufferWithResampling`, line 325:

```cpp
      for (uint32_t i = 0; true;) {
        uint32_t inSamples = mRemainingResamplerTail;
        uint32_t outSamples = aAvailableInOutput;
        float* outputData =
            aOutput->ChannelFloatsForWrite(i) + *aOffsetWithinBlock;
```

- Path: `node.buffer = null` -> `SendBufferParameterToTrack` (745) sends `AudioChunk()` -> the engine's `SetBuffer` (140) replaces `mBuffer` only; `mResampler` and `mRemainingResamplerTail` stay. `ProcessBlock` (489) then has `channels == 0`. `UpdateSampleRateIfNeeded` returns early (466) when playbackRate and detune are simple values, so `UpdateResampler`, which would destroy a resampler whose channel count differs, doesn't run. `mRemainingResamplerTail != 0` keeps the source from finishing (507), and `CopyFromBuffer` goes to the resampler (388) before it looks at `aChannels == 0` (395). The loop exits only on `++i == aChannels`, and its first step is `mChannelData[0]` of an empty array.
- When it happens: only in the tail, after the last sample was read. A looping source isn't affected, because `SendLoopParametersToTrack` turns looping off when there is no buffer (tested: it goes silent). With playbackRate 0.0001 the tail lasts long enough to hit easily.
- Reproduce: `timeout 60 python3 /home/at/tmp/secaudit5/work/media-codecs/page.py absn3.html 20` (tab crash, signal 11), and `... absn3.html 14 /home/at/tmp/secaudit5/ffdbg/firefox` gives `Assertion failure: aChannels > 0, at dom/media/webaudio/AudioBufferSourceNode.cpp:250`. In the optimized build the exact crash site is inferred from the code (no symbols).
- Upstream too; no fork commit touches the file.
- Fix: set `mRecomputeOutRate = true` in the engine's `SetBuffer`, so that `UpdateResampler` sees the new channel count and drops the resampler and its tail.

## 4. MP3: a frame with "VBRI" and a cut-off "Xing" tag makes a seek abort (bug 2027160's fix is incomplete)

- Rating: CONFIRMED, reproduced (twice, optimized build).
- Severity guess: low, a safe abort: `std::vector::at` throws `std::out_of_range`, which ends in `mozalloc_abort`. [WEB] or a local file, all platforms, content process.
- Original: bug 2027160 (675ee68c723b, "Fix VBR header state confusion in MP3 demuxer"), of 2026-03-30, so before this audit's range. It parses Xing first and VBRI only if Xing "didn't succeed", so that `mType` and `mTOC` can't come from different headers. But a failing `ParseXing` leaves its state behind.
- Variant: `FrameParser::VBRHeader::ParseXing` in `dom/media/mp3/MP3FrameParser.cpp`, line 402:

```cpp
  MOZ_TRY(aReader->ReadU32());
  mType = XING;

  uint32_t flags = MOZ_TRY(aReader->ReadU32());
```

- Path: `<audio src>` -> `MP3TrackDemuxer::Init` -> first frame -> `VBRHeader::Parse` (574). "Xing" is in the last 4 bytes of the frame: `mType = XING`, then reading the flags fails. `ParseVBRI` (477) finds "VBRI" at its fixed place, pushes e.g. one entry to `mTOC` (538) and only then returns false for `vbriFrames < 1` (555), so `mType` stays XING. The file still loads, as a stream without a VBR header. `currentTime = n` -> `MP3TrackDemuxer::FastSeek` (`MP3Demuxer.cpp:188`) -> `IsTOCPresent()` is true -> `VBRHeader::Offset`, line 361: `offset = mTOC.at(integerPer);` with `integerPer` up to 99. The only check of the size is a `MOZ_ASSERT`.
- Reproduce: `python3 /home/at/tmp/secaudit5/work/media-codecs/mkmp3toc.py /home/at/tmp/secaudit5/work/media-codecs/www/toc.mp3`, then `timeout 60 python3 /home/at/tmp/secaudit5/work/media-codecs/page.py mp3toc.html 10`. The log has `terminate called after throwing an instance of 'std::out_of_range'`.
- Upstream too; no fork commit touches the file.
- Fix: make `Parse` start `ParseVBRI` from a clean state (`*this = VBRHeader()` when Xing fails) and reset again when that fails too, test `vbriFrames < 1` before filling the table, and return -1 from `Offset` when `integerPer >= mTOC.size()`.

## 5. The HEVC SPS parser accepts picture sizes that don't fit in an `int32_t`

- Rating: CONFIRMED by reading, not reproduced.
- Severity guess: low, like the original (denial of service for the page's own media).
- Original: bug 2040522 (f2c4acdb5e84), which made `H264::DecodeSPS` reject dimensions above `INT32_MAX`.
- Variant: `H265::DecodeSPSFromSPSNALU` in `dom/media/platforms/agnostic/bytestreams/H265.cpp` only checks that `pic_width_in_luma_samples * pic_height_in_luma_samples` fits in a `uint32_t`. A width of 0xFFFFFFFF and a height of 1 pass. `H265SPS::GetImageSize()` (line 1006) then narrows them to `gfx::IntSize(-1, 1)`. A conformance window may also crop the size to 0.
- Path: `MP4TrackDemuxer::MP4TrackDemuxer` (`dom/media/mp4/MP4Demuxer.cpp:358`) copies the size into `mImage` and `mDisplay` without the `> 0` test that the H.264 branch above it has, and overwrites the display size that `MP4VideoInfo::Update` had just validated. `HEVCChangeMonitor::UpdateConfigFromExtraData` (`MediaChangeMonitor.cpp:447`) does the same before a decoder is created. `VideoInfo::IsValid()` is then false, so `MediaFormatReader` sees no usable video track.
- Refutation tried: looked for a negative size reaching an allocation. `VideoInfo::ScaledImageRect` divides two negative numbers and gives a positive size, and the decoders take their sizes from the decoded frame. So no memory problem was found.
- Upstream too.
- Fix: reject a width or height above `INT32_MAX` in `DecodeSPSFromSPSNALU`, reject a cropped size of 0, and test for `> 0` in both callers.

## 6. WebRTC sends a cropped frame from the wrong origin, including pixels that the crop hides

- Rating: CONFIRMED by reading. Functional: the width and height counted from the coded origin stay inside the coded planes, so nothing is read out of bounds.
- Original: bugs 2050477 and 2045774 (picture rects outside the frame), and bug 2048399 (f11531fae578, "Convert the picture region, not the coded origin"), which corrected `ConvertToI420` and `ConvertToNV12` with `PictureRegionOf`.
- Variant: two places that wrap the planes without a conversion still pair the size of the picture rect with the coded origin:
	- `dom/media/VideoFrameConverter.h:539` ("Avoiding a conversion"): `webrtc::WrapI420Buffer(aFrame.mImage->GetSize().width, aFrame.mImage->GetSize().height, data->mYChannel, data->mYStride, data->mCbChannel, ...)`.
	- `ImageBuffer::ToI420` in `dom/media/webrtc/libwebrtcglue/WebrtcImageBuffer.h:34`, which also doesn't check that the image is 8-bit 4:2:0 (only a debug assertion about `mCbSkip`).
- Path: a WebM with PixelCropLeft or PixelCropTop (or H.264 with a left or top crop) in a `<video>` -> `captureStream()` -> `RTCPeerConnection.addTrack`. The peer gets a picture that is shifted against what the page shows.
- `AppleVTEncoder::CreateCVPixelBuffer` has the same mistake; that is already in an earlier report.
- Upstream too.
- Fix: offset the plane pointers with the same helper that f11531fae578 added, and let `ToI420` convert when the format isn't I420.

## Weak leads

- `FFmpegVideoDecoder::CreateImageVulkan`: the dma-buf's DRM format comes from `mInfo.mColorDepth` (container), but the ring images are made from `framesCtx->sw_format` (frame). With a container that lies about the bit depth the descriptor and the memory disagree. Same kind as 2045281; I didn't find a check behind it that fails, nor one that catches it.
- `FFmpegVulkanVideoDecoder::PrepareImageToDRM`: the fence is reset before `vkQueueSubmit`; if the submit fails, `Cleanup()` waits for it with `UINT64_MAX` (hang).
- `VideoFramePool::GetVideoFrameSurface` (VA-API): `LockVAAPIData` can overwrite `mHWAVBuffer` and `mAVHWFrameContext` without an unref if the renderer lets go of the surface between `ReleaseUnusedVAAPIFrames` and the lookup (leak; what is left of 2045756).
- `SetChromaPlaneGeometryFromAVFormat` treats an unknown pixel format as 4:2:0. ffvpx and the current system versions are covered by `FramePlanesFitBackingBuffers`; I didn't verify libavcodec before 58.
- `AppleVTEncoder::MapPixelFormat` maps I444 to `kCVPixelFormatType_444YpCbCr8`, a packed format, but passes three planes; what CoreVideo does then is unknown to me (macOS).
- `AudioPacketizer::Input` (`dom/media/AudioPacketizer.h`): when the ring is completely full and the read index isn't 0, the grow path would copy past the storage. Not reachable today: every user drains it before the next `Input`, and 2051439 resets it after a failure. Hardening only.
- ADTS: a frame length smaller than the header makes `PayloadLength()` wrap to about 4 GB, so an allocation fails (denial of service only); `ADTS::StripHeader` never parses its `FrameHeader`, so a CRC is never stripped (functional).
- `H265.cpp`: `.value()` on possibly invalid `CheckedUint32` for `log2MaxIpcmCbSizeY` and `ctbLog2SizeY` (assertion in debug builds only).
- `OggCodecState::AddVorbisComment`: the length of the value is one too long, so it includes the terminating NUL (functional).
- nestegg `ne_read_block` and `ne_read_block_additions` don't check two allocations for NULL (null write when out of memory).
- `DMABufSurface` import: `MOZ_RELEASE_ASSERT` on a plane count from the content process (crash of the parent or GPU process by a compromised content process).
- `AudioCallbackDriver::DeviceChangedCallback`: if it ran on another thread than a data callback in progress, the fallback thread would iterate the graph at the same time as the callback, and only a `MOZ_ASSERT(!InIteration())` would notice. With `media.cubeb.sandbox` (the default) both callbacks come one after another on the audioipc callback thread, so it is only possible on macOS with that pref off.
- WebCodecs `AudioData.copyTo`, interleaved to interleaved (`dom/media/webcodecs/AudioData.cpp`, `CopySamples`): the product of frames and channels is a `uint32_t` and goes to `ConvertAudioSamples`, whose `aCount` is an `int`. 2^31 u8 samples or more would give `memcpy` a negative size. Not reachable: the bindings refuse buffers above 2 GB for this method. Checking the product there would make it independent of that limit.
- `OggDemuxer::ReadMetadata`: with a Vorbis and an Opus stream in one file, `mInfo.mAudio` describes the last one, but `GetTrackCodecState` prefers Vorbis, so Vorbis packets go to the Opus decoder (functional).
- `AppleATDecoder::SetupChannelLayout` reads `layout->mChannelBitmap` from the new, zeroed buffer, and `mChannelLayout` and `mAudioConverter` stay when the decoder is set up again after an error, possibly with another channel count. The converter then works in place with the wrong frame count, but inside the buffer (functional, macOS).
- `WebMBufferedState::GetNextKeyframeTime` locks `mMutex` twice (deadlock); nothing calls it, so it can be deleted.

## Bugs of the group

| Bug | What it was | Result |
|---|---|---|
| 2027564 | `To8BitPerChannel` conversion wrote with the wrong geometry | complete, no variants found (all callers in `ImageConversion.cpp`, `ImageContainer`, `VideoFrame` read) |
| 2028004 | signed overflow in the libyuv scaler with huge heights | complete, no variants found (`gfx/ycbcr` and `media/libyuv` read; the copies of libyuv in `media/libvpx` and `third_party/aom` not checked) |
| 2030916 | ADTS duration | complete; two weak leads |
| 2039443 | APNG `fdAT` in libpng's push reader | complete, no variants found |
| 2040522 | H.264 SPS dimensions above `INT32_MAX` | variant: see 5 (HEVC) |
| 2041373 | hash table written on two threads | complete, no variants found |
| 2042242 | race between init of the cubeb stream and `SetStreamName` | complete, no variants found (`GraphDriver.cpp` read; one weak lead) |
| 2043188 | encoded frame's ArrayBuffer kept stale memory | complete, no variants found |
| 2045057 | size of the readback surface in `VideoFrame.copyTo` | complete, no variants found |
| 2045281 | chroma geometry from the container's pixel format | complete; one weak lead (Vulkan) |
| 2045379 | `AudioPacketizer` length arithmetic | complete; one weak lead (not reachable) |
| 2045395 | `AudioDecoderInputTrack` sample arithmetic | complete, no variants found |
| 2045415 | `decodeAudioData` length arithmetic | complete, no variants found |
| 2045424 | CENC IV size | complete, no variants found |
| 2045742 | MP4 AtomParser's uninitialized last invalid box | complete, no variants found |
| 2045756 | VA-API surface reused while the renderer holds it | complete; one weak lead (leak) |
| 2045774 | picture rect outside the decoded frame | complete for memory safety; functional: see 6 |
| 2046660 | Vulkan teardown order | variant: see 1 and 2 |
| 2047221 | CENC subsample arrays | complete except for the fourth audit's J3 |
| 2047802 | Android `SampleBuffer` bounds | complete, no variants found (Java and JNI side read) |
| 2050477 | WebM PixelCrop outside the frame | complete for memory safety; functional: see 6 |
| 2050988 | web audio and media resampler counts | variant: see 3 |
| 2051439 | encoder state after a failure | complete, no variants found (the bug has no text file; the commit was read) |

No fix of the group is backed out now: 2045379, 2050988 and 2051439 were reverted together for a build failure (6b111e8910ae) and landed again.

## Also read, nothing to report

- Audio: `AudioSink`, `AudioStream`, the gap filling in `DecodedStream`, `AudioConverter`, `WMFAudioMFTManager`, `AppleATDecoder`, `GraphDriver`, the camera frame path (`VideoFrameUtils`, `ShmemPool`, `MediaEngineRemoteVideoSource::DeliverFrame`).
- Parsers: MP3, FLAC, WAV, Ogg (demuxer up to `RangeEndTime`, codec states, Opus header), AnnexB, avcC, av1C, vpcC, nestegg's block code, `WebMBufferedParser`, MSE's container parsers, `MoofParser` and `SampleIterator`.
- Encoder input: `FFmpegVideoEncoder`, `AppleVTEncoder`, `WMFMediaDataEncoder`, `AndroidDataEncoder`.

## Not examined

- The Rust `mp4parse` crate (sample tables, esds, dOps); only its C++ users were read.
- `MFTEncoder.cpp` (the asynchronous event loop of the Windows encoder) and the bisection search of `OggDemuxer`.
- The copies of libyuv in `media/libvpx` and `third_party/aom`.
- What GPU drivers, CoreVideo, CoreAudio and Media Foundation do with odd input: nothing for Windows, macOS, Android or Vulkan was run, only read.
