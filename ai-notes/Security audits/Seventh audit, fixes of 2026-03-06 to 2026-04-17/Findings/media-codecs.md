# media-codecs: seventh audit

Status: done. Line numbers are for /home/at/tmp/secaudit7-src.

## Findings

None. No confirmed or likely security variant was found in this group; what follows are weak leads, mostly functional.

## Weak leads

- `FlacFrameParser::DecodeHeaderBlock` (dom/media/flac/FlacFrameParser.cpp): `memcmp(br.Read(4), "FLAC", 4)` without a null check. An Ogg file whose first FLAC packet is 4 bytes long (`7F 46 4C 41`), while the page body goes on with `C`, passes `OggCodecState::Create`; `Read(4)` returns null. Run (`work/media-codecs/oggflac.py`, `t1.py`): the optimized and ASan builds don't crash (clang folds the null away, which leaves a read of one byte past the packet that can't be observed), so this is undefined behaviour and a debug-build crash only.
- `MP3TrackDemuxer::Duration(int64_t)`: unchecked `aNumFrames * mSamplesPerFrame` (sibling of 2030916); wrong time only.
- `OggCodecState::AddVorbisComment`: the value is one byte too long. Every caller passes a NUL-terminated buffer, so it only appends a NUL (functional).
- `ADTSTrackDemuxer::FindNextFrame`: `uint64_t advance = read - 7` with a uint32 `read` < 7 wraps and jumps about 4 GiB ahead (functional; files over 4 GiB).
- `H265::ParseStRefPicSet`: `refSet.deltaPocS1[j] + deltaRps` is computed in uint32, so `d_poc < 0` is never true (wrong split between negative and positive sets; counts and bounds unaffected).
- `H265RaslSkipper` (macOS): kept parameter sets use the length size of the skipped sample, and `PrependKeptParameterSets` doesn't adjust `mCrypto.mPlainSizes` (corrupt stream only).
- `H264::ExtractExtraData`, `H265::ExtractHVCCExtraData`, `H265::CreateNewExtraData`: counts over 31 and lengths over 65535 are cut when written (malformed extradata only; the parsers check bounds).
- `SkeletonState::DecodeHeader`: float to int64 cast and `* USECS_PER_S` can overflow (UBSan only).
- ffvpx VP9: if `ff_set_dimensions` itself fails, the codec context's size becomes 0x0 without rollback (functional). ffvpx FLAC: near-null write if only the buffer for 33 bits per sample can't be allocated.
- Bug 2022085 was weakened by 6868ade819ba (bug 2034722, in upstream and here): `AggregateCapturer::CombinedCapability` (dom/media/systemservices/CamerasParent.cpp) again returns the content process's own width, height, frame rate and video type when the camera reports no capabilities. [CP] only. The sink of 2022085 (`FakeVideoSource`) now has checked arithmetic, and the V4L2 and PipeWire modules take the size from the driver's answer and not from the request, so nothing misbehaves; a clamp (width and height in 1..16384, rate in 1..240) in `RecvStartCapture` would restore the guarantee. By reading: on Windows `VideoCaptureDS::SetCameraOutput` fails without a matching capability, macOS `startCaptureWithCapability` checks its limits, and Android uses the matched capability, so none of them uses the request unchecked.
- `MFTEncoder::SetMediaTypes` (Windows) calls `GetOutputStreamInfo(mInputStreamID, ...)`; it should be `mOutputStreamID` (functional; the two are the same unless an encoder numbers its streams).
- `HLSTrackDemuxer::ExtractCryptoSample` (Android): `crypto.mPlainSizes[0] -= aSampleSize - subSamplesNum` wraps, and stops at a bounds check if ExoPlayer gives a `CryptoInfo` without subsamples (encrypted HLS isn't supported, so it isn't reached with a working stream).
- `MediaBufferDecoder` (decodeAudioData): a file whose channel count changes while it is being resampled leaves zeroed or misaligned samples in the result (functional; buffers are zeroed and writes bounded).
- `AudioTrimmer::HandleDecodedResult`: for a decoded buffer with an invalid duration it calls `RejectValue()` on a resolved value, which is a release assertion (content process or RDD abort, no corruption). No decoder was found that returns such a buffer.
- `VideoSink::MaybeResolveEndPromise` (dom/media/mediasink/VideoSink.cpp; upstream has it too): `int64_t delta = (mVideoFrameEndTime - clockTime).ToMicroseconds() / mAudioSink->PlaybackRate();`. `ToMicroseconds()` clamps to INT64_MAX, the division by a double makes that 2^63, and the cast back gives INT64_MIN, so the wait target underflows to a null `TimeStamp`. A debug build asserts in `MediaTimer::IsExpired` ("Cannot compute with a null value"); a release build resolves the end promise at once, so nothing worse than an early "ended". Reproduced with a `tfdt` decode time of 0x0300000000000000 (`f/13784.mp4`): `python3 -u fz.py /home/at/tmp/secaudit7/ffdbg/firefox 13784 1 1 m 30`. The assertion and its stack are observed, this caller is by reading. Fix: pass the double to `TimeDuration::FromMicroseconds`, as `UpdateRenderedVideoFrames` does; it saturates.

## What was run

Scripts are in `/home/at/tmp/secaudit7/work/media-codecs/`; they use ports 31160 and 31161. Run them from that directory.

- `python3 -u fz.py BINARY FIRST_SEED COUNT PARALLEL [KIND] [SECONDS]`: one headless browser, page `f/fuzz.html`, mutated copies of small files (MP3, AAC, FLAC, Ogg, WAV, MP4, WebM, MKV) and raw streams (VP8, VP9, AV1, H.264, HEVC). Kinds: `m` media element and MSE, `d` decodeAudioData, `w` VideoDecoder and copyTo, `e` VideoEncoder, `a` audio encoder, decoder and AudioData, empty for a mix. A seed always gives the same input. `sh loop.sh BINARY FIRST_SEED` runs 700 seeds of each kind.
- Optimized build: about 3,200 seeds, no tab crash (a crash of the RDD process would have been missed).
- Debug build of 2026-12-29 (`ffdbg`; `ffdbg-new` wasn't ready): seeds 1-600 and 10000 to about 13788. One failed assertion, the `VideoSink` lead above. It also prints "Potential deadlock detected" in the RDD process (`TextureClient::mMutex`, `LockedUserData::mLock`, `TextureClientRecycleAllocatorImp.mLock`). Read only briefly: one side of the cycle appears to hold the lock of a surface that is being destroyed, which no other thread can want, so it looks like a false alarm.
- ASan build of this tree (`ffasan`): about 5,400 seeds (20000-23802, 24200-24842, 40000-40378, 50000-50619) over all kinds, and `null.ogg`: no report, no crash. The batches were short because of the load on the machine, so this is a smoke test and no proof.
- `node mut.mjs SEED` writes the mutated file that a seed of kind `m` uses to `f/SEED.EXT` and lists the changed bytes.
- `oggflac.py` and `t1.py`: the Ogg FLAC lead above, optimized and ASan builds, media error and no crash.

## Not covered

- Windows (WMF, MFT), macOS (VideoToolbox), Android (MediaCodec, HLS), Vulkan and VA-API decoding were only read.
- The copies of libyuv inside vendored codecs, and products of header values inside libvpx, libaom and dav1d, were not examined beyond the patched places.
- The two libyuv patches for the gyp files were not compared (build files). All other local patches of the decoders in this group are applied.

## Bugs of the group

"Complete" means: fix and its current code read, callers and sibling places searched, no variant found.

| Bug | What it was | Result |
|---|---|---|
| 1536243 | extradata without padding | complete, no variants found |
| 1603271 | pointer overflow in FFmpeg's videodsp | not security (UBSan); local patch is applied |
| 1859400 | SEI filtering | complete, no variants found |
| 2014827 | MP4 sample tables | complete, no variants found (reverted once, relanded) |
| 2018102 | alpha and chroma planes | complete, no variants found |
| 2020538 | mp4parse results | complete, no variants found |
| 2021788 | WMF geometry change | complete, no variants found (read only, Windows) |
| 2022085 | size and rate of a capture request | sink complete; capability check weakened by 6868ade819ba, see weak leads |
| 2022604 | WebCodecs copyTo | complete, no variants found |
| 2022746 | WebM BlockAdditional | complete, no variants found (reverted once, relanded) |
| 2023046 | Ogg skeleton | complete, no variants found; see weak leads |
| 2024441 | black images | complete, no variants found |
| 2025422 | ADTS header | complete, no variants found; see weak leads |
| 2025461 | AdjustOpenH264NALUSequence | complete, no variants found |
| 2025468 | H.265 short-term reference sets | complete, no variants found; see weak leads |
| 2025479 | remote audio buffers | complete, no variants found |
| 2025485 | audio buffers | complete, no variants found |
| 2025496 | audio input processing | complete, no variants found (reverted once, relanded) |
| 2025883 | WebCodecs copyTo | complete, no variants found |
| 2027147 | HEVCChangeMonitor | complete, no variants found |
| 2027160 | MP3 VBR headers | complete here: 1182b07a1ae5, the fork's fix of 5J4 that hasn't landed on `prime` yet, does what was left |
| 2027433 | silent chunks with null channels | complete, no variants found |
| 2027564 | To8BitPerChannel | complete, no variants found |
| 2028551 | channel count of decoded audio | complete, no variants found |
| 2029062 | FLAC decoder after a failed allocation | complete, no variants found; see weak leads |
| 2029290 | WMF geometry change | complete, no variants found (read only, Windows) |
| 2029291 | YUV scaler | complete, no variants found |
| 2029296 | VP9 after ff_get_format fails | complete, no variants found; see weak leads |
| 2029422 | libaom CDEF | complete, no variants found |
| 2029423 | VP8 post-processing | complete, no variants found |
| 2029700 | inverted trim window after a seek | complete, no variants found |
| 2030916 | ADTS and MP3 frame counts | complete, no variants found; see weak leads |
