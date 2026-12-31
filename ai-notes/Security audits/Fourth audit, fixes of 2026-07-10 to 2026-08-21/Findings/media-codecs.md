# media-codecs

Written 2026-12-31 against `prime` 11a6f5f59bd1. Not run at all: Windows, macOS and Android code (read only), and anything that needs a GPU (hardware decoders, WebGL, WebGPU).

## Findings

### 1. AppleVTDecoder gives VideoToolbox a pointer into the sample, and frees the sample while the frame is still being decoded (macOS, after a seek)

- Rating: LIKELY. Every link in Firefox's code is read; the unverified link is in Apple's code: whether VideoToolbox still reads the block after `VTDecompressionSessionDecodeFrame` has returned. No Mac here to test on. The code has been in release for months without a known crash, which suggests that the usual (out-of-process, hardware) path copies the bytes at submission; nothing documents that it does.
- Severity: if any VideoToolbox path (in-process software decoder, other macOS versions) reads late: a read of freed heap memory in the process that decodes (RDD), with an attacker who controls the contents of the reused memory. Otherwise nothing.
- Original fix: bug 2059965, e52670d68dfa (AppleVTEncoder gave CoreVideo pixels that Firefox freed before VideoToolbox was done). It copies the pixels. This is the same mistake on the decoder's side.
- Variant: `dom/media/platforms/apple/AppleVTDecoder.cpp`, `AppleVTDecoder::ProcessDecode`:
  `rv = CMBlockBufferCreateWithMemoryBlock(kCFAllocatorDefault, const_cast<uint8_t*>(aSample->Data()), aSample->Size(), kCFAllocatorNull, nullptr, 0, aSample->Size(), false, block.Receive());`
  A block with `kCFAllocatorNull` is neither copied nor owned (the comment "FIXME: This copies the sample data" above it is wrong), then `VTDecompressionSessionDecodeFrame` gets `kVTDecodeFrame_EnableAsynchronousDecompression`. Nothing keeps `aSample` alive until the callback: `AppleFrameRef` copies only its times.
  Until June 2026 this mostly worked because `Decode()` resolved its promise only in the output callback of the frame. Bug 2049301 part 2 (6a2fdf596591) changed that: with a seek threshold set, `AppleVTDecoder::Decode` resolves right after `ProcessDecode(sample)`, "with several frames in flight".
- Path: page plays a video with H.264, HEVC, VP9 or AV1 on macOS and sets `currentTime` -> `MediaFormatReader::SetVideoDecodeThreshold` -> `RemoteDecoderParent::RecvSetSeekThreshold` -> `AppleVTDecoder::SetSeekThreshold`. Then for each sample between the key frame and the target: `RemoteDecoderParent::DecodeNextSample` makes a new `MediaRawData` (`aData->ElementAt(aIndex)`, a copy of the shared memory that only this function holds) -> `AppleVTDecoder::Decode` submits it and resolves -> the lambda's reference and `rawData` go away and `MediaRawData` frees the bytes, with the frame still in flight.
  The frame that ends the skipping has the same problem: its promise can be resolved by the callback of an earlier frame (`MaybeResolveBufferedFrames` resolves whatever promise is pending). So does the error path in the comment "even when VTDecompressionSessionDecodeFrame returned a failure. Decoding sometimes actually get processed".
- Refutation tried: `MediaChangeMonitor`, `MediaDataDecoderProxy`, `AllocPolicy` and `RemoteDecoderParent` don't keep the sample after the promise is resolved. `ProcessFlush` and `ProcessDrain` wait for the frames, but come later. Other CoreMedia users in the tree (libwebrtc's nalu_rewriter.cc) let CoreMedia allocate the block and copy into it.
- Upstream: has it too (origin/main has both parts).
- Fix: let the block own its memory: pass `nullptr` as memory with `kCFAllocatorDefault` and `CMBlockBufferReplaceDataBytes`, or without the copy a `CMBlockBufferCustomBlockSource` whose `FreeBlock` releases a reference to the `MediaRawData`.

### 2. VP8 through VA-API (Linux): the frame header may end past its partition, and the driver then gets a wrapped partition size and an offset past the data

- Rating: LIKELY. Firefox's side is read, and the values are computed with a Python copy of the header parser and `ff_vp8_token_update_probs` (`/home/at/tmp/secaudit4/work/media-codecs/vp8hdr.py`). Not run through a real driver. The unverified link is what a VA-API driver does with the values; without a driver that uses them unchecked there is no effect.
- Severity: low as far as shown. At worst the driver (RDD process) or the GPU reads past the bitstream buffer.
- Original fix: bug 2058048 (9c1d76e866e1), where the software parser and the hardware saw different things in one AV1 bitstream. Here it is the VP8 header.
- Where: `media/ffvpx/libavcodec/vp8.c` `vp8_decode_frame_header` never checks that the range decoder is still inside the header partition. The VP7 parser next to it does (`vpx_rac_is_end(c)`), and the software VP8 path checks for each macroblock, but the hardware path skips that code. It stores `s->coder_state_at_header_end.input = s->c.buffer - (-s->c.bits / 8);`, and `media/ffvpx/libavcodec/vaapi_vp8.c` `vaapi_vp8_decode_slice` computes from it
  `.macroblock_offset = (8 * (s->coder_state_at_header_end.input - data) - s->coder_state_at_header_end.bit_count - 8),` and
  `sp.partition_size[0] = s->header_partition_size - ((sp.macroblock_offset + 7) / 8);` (unsigned).
- Path: page plays a VP8 WebM (or uses WebCodecs) on Linux with VA-API VP8 decoding (`gfxVars::UseVP8HwDecode`, set when the driver probe reports VP8 and hardware WebRender is on) -> key frame whose first partition is 1 to 8 bytes long -> `vp8_decode_frame` -> `start_frame`, `decode_slice`. With random bytes the simulation gives for a partition of 1 byte `partition_size[0]` = -26 (0xFFFFFFE6), and for 2 to 8 bytes `macroblock_offset` up to 15904 bits (1988 bytes) and `partition_size[0]` about -1980, in a frame that can be a few dozen bytes long.
- Refutation tried: a partition of 0 bytes is refused by `ff_vpx_init_range_decoder`, and one longer than the frame by the check on `header_size`; neither covers a short one. With 64 bytes of random data the header ended inside the partition. `setup_partitions` checks only the coefficient partitions. Nothing in dom/media looks at the first partition's size. The VA-API and Vulkan code for VP9 and AV1 takes its sizes from checked values. Windows and Android don't use this code.
- Upstream: has it too.
- Fix: at the end of `vp8_decode_frame_header`, `if (vpx_rac_is_end(c)) return AVERROR_INVALIDDATA;` (the software path would fail on such a frame at its first macroblock anyway), or refuse in `vaapi_vp8_decode_slice` when `(macroblock_offset + 7) / 8 > header_partition_size`.

### 3. The subsample check of 2047221 runs before the AVCC/HVCC to Annex B conversion, which can shrink the sample: the same underflow in `GetCryptoInfoFromSample` remains (Android)

- Rating: CONFIRMED by reading every link (not run: no Android build).
- Severity: low (the original was sec-moderate). Mostly a release assertion in the decoding process; with a small first clear size a wrapped (negative) clear size goes to `MediaCodec.CryptoInfo`.
- Original fix: bug 2047221, 2ad690566b2f. `GetCryptoInfoFromSample()` computed `aSample->Size() - totalSubSamplesSize` in `uint32_t` from sizes in the file. The fix didn't touch that function; it added a check in `MediaFormatReader::DecodeDemuxedSamples` that the sizes add up to `aSample->Size()`.
- Variant: `dom/media/platforms/android/RemoteDataDecoder.cpp` `GetCryptoInfoFromSample` still has the unchecked sum and subtraction:
  `uint32_t codecSpecificDataSize = aSample->Size() - totalSubSamplesSize;` then `newLeadingPlainSize += codecSpecificDataSize; plainSizes[0] = newLeadingPlainSize.value();`
  Between the check and this function, `AnnexB::ConvertAVCCSampleToAnnexB` / `ConvertHVCCSampleToAnnexB` (`dom/media/platforms/agnostic/bytestreams/AnnexB.cpp`) rebuild the sample from its NAL units with `while (reader.Remaining() >= 4)` and don't change the subsample sizes. 1 to 3 bytes after the last NAL unit are dropped. `ConvertNALUTo4BytesNALU` does the same for NAL length sizes 1 to 3 (`while (reader.Remaining() > aNALUSize)`).
- Path: page -> MSE `appendBuffer` with a fragmented encrypted H.264/HEVC MP4 whose sample has 1 to 3 bytes after its last NAL unit and whose `senc` sizes add up to the full sample size -> `SampleIterator::GetNext` -> `MediaFormatReader::DecodeDemuxedSamples` (check passes) -> `MediaChangeMonitor::Decode` -> `CheckForChange` (`ConvertNALUTo4BytesNALU` accepts the trailing bytes) -> `PrepareSample` -> `ConvertAVCCSampleToAnnexB` (`RemoteDataDecoder::NeedsConversion()` is `kNeedAnnexB`; the sample is now 1 to 3 bytes shorter) -> `RemoteDataDecoder::ProcessDecode` -> `GetCryptoInfoFromSample`: the difference is 0xFFFFFFFD..0xFFFFFFFF. If the first clear size is at least the number of dropped bytes, `CheckedUint32::value()` hits its release assertion, as in the original report; if it is smaller, `plainSizes[0]` becomes a value near 2^32, i.e. a negative int in the Java array.
- Refutation tried: `ConvertNALUTo4BytesNALU` rejects a NAL unit that runs past the end, so only the short trailing bytes work; it does accept them. Prepending SPS/PPS on key frames raises `mPlainSizes[0]` by the same amount as the size, so it doesn't hide the difference (non-key frames work as well). `MediaDrmRemoteCDMParent::CreateCryptoInfo` (the other consumer) checks the subtraction. ClearKey (`ClearKeyDecryptor::Decrypt`) checks every subsample against the buffer; Widevine gets the inconsistent sizes too, in the GMP process.
- Upstream: has it too.
- Fix: in `GetCryptoInfoFromSample` add the sizes up in a `CheckedUint32` and return `Err(NS_ERROR_DOM_MEDIA_DECODE_ERR)` if the sum is invalid or larger than `aSample->Size()`.

### 4. Any page can abort its content process: AV1 with temporal layers, constant bitrate mode and no bitrate

- Rating: CONFIRMED by reproduction (optimized browser with default prefs, and debug browser).
- Severity: low; a clean `abort()` of the page's own content process, no memory corruption. (With `media.use-remote-encoder.video.software`, off by default, it is the RDD process.)
- Original fix: found while testing the area of bug 2020030 (libaom's limits); it isn't a variant of one bug.
- Where: `media/ffvpx/libavcodec/libaomenc.c`, `aom_encode`:
  `res = aom_codec_control(&ctx->encoder, AV1E_SET_SVC_LAYER_ID, &layer_id); if (res != AOM_CODEC_OK) { ... return res; }`
  `res` is a positive `aom_codec_err_t`, not a negative AVERROR, and `ff_encode_encode_cb` in `encode.c` has `av_assert0(ret <= 0);`, which is active in every build.
- Path: `new VideoEncoder({output(){}, error(){}}).configure({codec: 'av01.0.04M.08', width: 64, height: 64, scalabilityMode: 'L1T2', bitrateMode: 'constant'})`, then `encode()` two frames. Without a bitrate `FFmpegVideoEncoder` leaves `bit_rate` at 0, so `aom_init` doesn't choose `AOM_CBR` and skips `AV1E_SET_SVC_PARAMS` (it is only sent for CBR). libaom then has one temporal layer, but `FFmpegVideoEncoder` still tags the second frame with `temporal_id` 1 -> `ctrl_set_layer_id` returns `AOM_CODEC_INVALID_PARAM` -> abort. `FFmpegVideoEncoder::InitEncoderInternal` refuses AV1 SVC only when the bitrate mode isn't constant.
- Refutation tried: with a bitrate, about 10000 random encoder configurations and size changes (sizes 1 to 240, debug browser; another 3200 with the remote encoder) and about 4000 with large sizes (half of them in the optimized browser) ran without an abort. VP8 and VP9 SVC without a bitrate work.
- Upstream: has the same code.
- Fix: `return AVERROR(EINVAL);` there, as for the other failed controls, and in `FFmpegVideoEncoder` refuse AV1 SVC (or choose a bitrate) when `mConfig.mBitrate` is 0.

## Weak leads

- `dom/media/webcodecs/VideoFrame.cpp` `AllocateBGRASurface` ignores the result of `gfx::SwizzleData`; the target surface isn't zeroed, so a source format that Swizzle doesn't support would expose uninitialized memory. No reachable source format found.
- `dom/media/mp4/SinfParser.cpp` `SinfParser::ParseTenc` accepts a constant IV of any length up to 255, where `CencSampleEncryptionInfoEntry::Init` (MoofParser.cpp) insists on 8 or 16. ClearKey and `MediaDrmRemoteCDMParent` refuse a wrong length and `RemoteDataDecoder` only asserts, but Widevine and `MFMediaEngineStream` get it as it is. Fix: the same check.
- `media/ffvpx/libavcodec/av1dec.c` / `cbs_av1`: 2058048 residue: when av1dec refuses a tile group (raw_frame_header = NULL), cbs keeps `seen_frame_header == 1`, and a following redundant frame header is then taken verify-only, so av1dec adopts an all-zero header. The tile-group checks (bug 2105917 and the fork's `tg_start` check) then refuse everything, so nothing is read out of bounds. Hardening: reset the cbs state on an av1dec error.
- `dom/webgpu/ExternalTexture.cpp` `ExternalTextureSourceHost::Create` takes offsets, strides and sizes of a `SurfaceDescriptorBuffer` from the content process; bad ones seem to reach release assertions (a crash of the GPU or parent process, compromised content only). Not followed to the end.
- `media/ffvpx/README_MOZILLA` doesn't list d3d11va-init-pool-textures, mediacodec_low_latency, vp8-reference-row-clamp, vp9-flush-unref-next-refs, vp9-hwaccel-tile-parse; they are in the tree, but could be lost at the next import.

## Not security, but wrong

- `dom/canvas/ImageBitmap.cpp` `CreateImageBitmapInternal`: with `premultiplyAlpha: 'none'` and `resizeWidth`/`resizeHeight` together, `AlphaPremultiplyDataSourceSurface(dataSurface, false)` works on the surface from before the scaling. The resize is lost and the rest of the bitmap is transparent (reproduced; upstream too). Fix: set `dataSurface` to the scaled surface first.
- Debug builds only: closing an `ImageDecoder` that is fed by a `ReadableStream` in mid-decode fails `MOZ_ASSERT(mAborted || AreAllPixelsWritten())` in `imgFrame::~imgFrame` (reproduced).

## Every bug of the group

"Read" means the fix and its siblings were read; "fuzz" names a run in the headless browser. No fix was found backed out: every revert was relanded.

| Bug | What it was | Result |
| --- | --- | --- |
| 2020030 | libaom read past a source frame (large sizes) | complete, no variants found (read; about 4000 encodes with large sizes). Finding 4 came up in this test |
| 2022257 | failed ArrayBuffer transfer left a bogus pointer in ImageDecoder | complete, no variants found (read, also AudioData; re-entrancy fuzz) |
| 2022604 | copyTo of a canvas-backed RGB frame: uninitialized bytes because of the stride | complete, no variants found (read; 5000 copyTo cases against a model, none wrong) |
| 2025883 | the same for YUV strides, and AudioData copyTo with buffers that are too large | complete, no variants found (as above) |
| 2031524 | copyTo between opaque and alpha formats | complete, no variants found (as above) |
| 2045380 | encoder didn't check the size of a frame before converting it | complete, no variants found (read; encoder fuzz, about 2200 MediaRecorder recordings with changing sizes) |
| 2047221 | subsample sizes larger than the sample | variant: see 3 |
| 2050150 | NV12 chroma row wider than the stride at odd widths (WMF encoder) | complete, no variants found (read; encoder and MediaRecorder fuzz) |
| 2050270 | pixels of VideoFrame (bug text not public) | complete, no variants found (patch read; copyTo fuzz) |
| 2050480 | encoder wrote into the pixels of a shared NV12 frame | complete, no variants found (read; 12632 encodes of small VP8, VP9 and AV1 frames: the frame, its clone and its structured clone were unchanged in all 37896 comparisons) |
| 2053174 | ConvertToRGBA with a surface of another size | complete, no variants found (read; encoder fuzz) |
| 2055674 | black image for muted video at the wrong size; MP4 display size without a limit | complete, no variants found (read; encoder and MediaRecorder fuzz) |
| 2056051 | ImageDecoder, script run from cycle collection | complete, no variants found (final version read; re-entrancy fuzz) |
| 2057118 | stale picture rect after the stream changed its size | complete, no variants found (read) |
| 2057995 | conversion read past a surface smaller than the image | complete, no variants found (all readers of `GetAsSourceSurface()` in dom/media, gfx/layers and ImageBitmap use the surface's own size; Windows not run) |
| 2058048 | dxva2 AV1 header out of step with the parser | the fix is there; related: see 2, and a weak lead. ffvpx has no H.264 or HEVC hardware code |
| 2058911 | second Init of a remote decoder (VideoToolbox) | complete, no variants found (read: Init, Decode, Flush, Drain and Shutdown of both actors; overlapping calls end in a release assertion of `Maybe::emplace`) |
| 2059965 | pixel buffer around memory that the caller frees | variant: see 1 |
| 2062451 | test helper allocated too little chroma | complete, no variants found (test code only) |
| 2063064 | ImageDecoder, second part of 2056051 | complete, no variants found (final version read; re-entrancy fuzz) |

The numbers of cases are for the parts that ran: only software decoders and encoders, and only VP8 for MediaRecorder. The VideoFrame constructor refuses I422 and I444 in this build, so frames in those formats were only read about, not run.
