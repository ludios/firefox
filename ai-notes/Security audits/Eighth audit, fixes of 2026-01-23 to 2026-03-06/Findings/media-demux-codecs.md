# media-demux-codecs

File and line references are for `/home/at/tmp/secaudit8-src`. All 34 commits (25 bugs) of the group were examined.

Summary: no memory-safety variant was found. Two small gaps next to this window's fixes crash the content process from a web page (both reproduced), and two casts have the same off-by-one range check that was fixed elsewhere in the same class. Upstream `origin/main` has all three: `MoofParser.cpp`, `TimeUnits.cpp`, `TimeUnits.h` and `TrackBuffersManager.cpp` are identical there and in the fork.

`CheckedInt::value()` is a release assertion in this tree, so an invalid `TimeUnit` that reaches a comparison or a conversion is a safe crash. That is why findings 1 and 2 are rated low.

## Findings

### 1. TrackBuffersManager::ProcessFrames: the check of bug 2014870 comes too late, and `sequence` mode recomputes the timestamps without it

**CONFIRMED** (reproduced in the optimized and in the debug build).

**Severity:** low. [WEB], all platforms. It crashes the content process and does nothing worse, because every use of the invalid value asserts.

**Original fix:** bug 2014870, 985998495752. A `timestampOffset` set by the page near 2^63 microseconds made the interval of a sample overflow. The fix skips samples whose interval start, interval end or decode timestamp isn't valid (`dom/media/mediasource/TrackBuffersManager.cpp:2255`).

**Variant:** the same function, lines 2331 to 2345. After a discontinuity in `sequence` mode, the three values are computed again from the new offset, and nothing checks them:

```cpp
if (appendMode == SourceBufferAppendMode::Sequence) {
  timestampOffset = mSourceBufferAttributes->GetTimestampOffset().ToBase(sample->mTime);
  sampleInterval = ... : TimeInterval(timestampOffset + sampleTime,
                                      timestampOffset + sampleTime + sampleDuration);
  decodeTimestamp = ... : timestampOffset + sampleTimecode;
}
```

**Path:** the page sets `sb.mode = 'sequence'` and `sb.timestampOffset = 9223372036851.7`, and appends an fMP4 segment with two samples of 1 s (timescale 1000000). They fit. It then appends a segment that starts at 0 again, with samples of 1.5 s. The first check passes with the old offset. The discontinuity makes `CheckSequenceDiscontinuity` set the offset to the group end timestamp, and offset + 1.5 s overflows. The invalid end goes into the comparisons further down in the same function, which hit the release assertion.

**Second variant, in any mode** (a reviewer found it; reproduced in the optimized and in the debug build): the check comes too late if the offset doesn't even fit in the track's time base. `GetTimestampOffset().ToBase(sample->mTime)` then returns `TimeUnit::Invalid()`, whose base is 1000000, and the next `timestampOffset + …` calls `IsZero()` on it in `TimeUnit::operator+` (different bases), a release assertion. A track with a timescale of 10000000 and `sb.timestampOffset = 9e12` is enough: `python3 t1.py segments`.

**Tried to refute:** whether an earlier check catches the new offset (no: `CheckSequenceDiscontinuity` doesn't look at the duration of the sample); whether the invalid value can be used without an assertion (no such use found, so there is no wrong interval in the track buffer).

**Reproducer:** `cd /home/at/tmp/secaudit8/work/media-demux-codecs && python3 t1.py sequence [BINARY]` (needs port 30820; prints the tab's title and whether it crashed). In the debug build: `Assertion failure: IsValid() && aOther.IsValid(), at dom/media/TimeUnits.cpp:219`. `python3 t1.py control` appends the same segments in `segments` mode without an offset, and doesn't crash.

**Fix:** one lambda for both places, which checks `timestampOffset.IsValid()` right after `ToBase`, then computes the three values, and returns false if any is invalid; then `continue`. Checking only the three values leaves the second variant. Better still: let `operator+` and `operator-` of `TimeUnit` return an invalid value if one operand is invalid.

### 2. Moof::Moof: `TimeUnit::MultDouble` does MOZ_CRASH for a small crafted fMP4 (next to bug 2014850)

**CONFIRMED** (reproduced with a file of 1206 bytes, through MSE and as a plain media file, in the optimized and in the debug build).

**Severity:** low. [WEB], all platforms. An explicit `MOZ_CRASH` in the content process.

**Original fix:** bug 2014850, 5aff4da7cdb6. Decode times overflowed int64 in `Moof::ParseTrun`, and the fix returns an error for that. Decode times which are large but still fit in int64 go on to the code that spreads the decode span of the moof over its samples.

**Variant:** `dom/media/mp4/MoofParser.cpp:587`:

```cpp
sample.mDecodeTime = dtsOffset + compositionDuration.MultDouble(adjust);
```

and `dom/media/TimeUnits.cpp:327`:

```cpp
double multiplied = AssertedCast<double>(mTicks.value()) * aVal;
if (multiplied > std::pow(2, std::numeric_limits<double>::digits) - 1) {
  ...
  MOZ_CRASH();
}
return TimeUnit(static_cast<int64_t>(multiplied), mBase);
```

**Path:** `ParseTrun` leaves samples with size 0 out of `mIndex`, but still does `decodeTime += sampleDuration` for them. 32 truns with 2^18 such samples, each 0xFFFFFFFF ticks long (all from the defaults in the tfhd, so they take no space in the file), give a decode span of about 2^55 ticks. The two real samples last 1 tick each. So `adjust` is about 2^54, and `1 * adjust` is above 2^53 - 1.

`MultDouble` also has no lower bound: a product below -2^63 is cast to int64 without a check. I didn't construct a file for that. It would be a wrong decode time, not a memory error.

**Tried to refute:** whether the limit on the number of samples in a trun prevents it (no, several truns add up); whether the sum of durations includes the empty samples (no, it uses `mIndex`).

**Reproducer:** `python3 t1.py multdouble [BINARY]` (MSE) and `python3 t1.py multdouble-file [BINARY]` (plain file), in the same directory as above. Debug build: `TimeUnit tick count after multiplication 1 * 18014398505287680.000000 is too high ... Hit MOZ_CRASH() at dom/media/TimeUnits.cpp:336`.

**Fix:** let `MultDouble` return `TimeUnit::Invalid()` when the product is outside of +-2^53 or is NaN, and let `Moof::Moof` set `mValid = false` if that product isn't valid, before it adds it to `dtsOffset`: an invalid time has the base 1000000, so the addition asserts in `operator+` for any other timescale (see 1). Returning an invalid time alone isn't enough either, since later comparisons would assert. The only other callers of `TimeUnit::MultDouble` are in `MediaDecoderStateMachine.cpp`, which multiplies small thresholds by the playback rate.

### 3. TimeUnit: two more double-to-int64 casts that let exactly 2^63 pass (variant of bugs 2014865 and 2014895)

**CONFIRMED** by reading every link; not reproduced.

**Severity:** very low. [WEB]. Undefined behavior in the cast and a wrong time (on x86 the result is INT64_MIN, which this class treats as minus infinity). No effect on memory found.

**Original fixes:** bug 2014865, 79bfbc088d67 (`FromSeconds`) and bug 2014895, 6fe898185bf1 (`ToBase`). `static_cast<double>(INT64_MAX)` rounds up to 2^63, so a check with `>` lets the value 2^63 through, which doesn't fit in int64.

**Variants:**

- `dom/media/TimeUnits.h:233`, `ToBase`, which is the function that 6fe898185bf1 changed: `approx > static_cast<double>(INT64_MAX)`, and then `AssertedCast<int64_t>(rounded)`.
- `dom/media/TimeUnits.cpp:379`, `ToCommonUnit`: `approx > static_cast<double>(std::numeric_limits<int64_t>::max())`, and then `static_cast<int64_t>(approx)`.

**Path:** a time near 2^63 ticks (from `timestampOffset` or a container) which is converted to another base or to microseconds, where the product rounds to exactly 2^63.

**Fix:** `>=` in both, together with the fix of 1: until then, an invalid result of `ToBase` crashes the tab in `ProcessFrames`, where there is only a wrong time now. Other unchecked arithmetic in the same class, for the same commit: `FromHns` (`aValue * 100`), `Reduced()` (`abs(INT64_MIN)`), `ToTicksAtRate` (`mTicks.value() * aRate / mBase`).

## Weak leads

- `~AudioDecoder` (`AudioDecoder.cpp:398`), `~AudioEncoder` (`AudioEncoder.cpp:386`) and `~VideoEncoder` (`VideoEncoder.cpp:507`) still call `ResetInternal()`, which can queue a runnable with a `RefPtr` to the object that is being destroyed. Bug 1865376 (0fbde5b8dd6a) removed this from `VideoDecoder` only. I found no path: whenever the destructor can run, there is nothing left for `ResetInternal()` to queue. Removing the three calls is the safe cleanup.
- `FileMediaResource::ReadFromCache` (`FileMediaResource.cpp:164`), sibling of the short-read half of bug 2011946: the loop passes `aBuffer` and not `aBuffer + bytesRead`. After a short read the start of the buffer is overwritten, the tail stays uninitialized, and the function returns NS_OK. No overflow. I didn't find a stream here that really gives short reads before its end. Upstream too.
- MP3 VBRI header (`MP3FrameParser.cpp:543`): after bug 2014894, `entry * vbriSeekOffsetsScaleFactor` is still a signed overflow for entries of 8 bytes. The products are only logged.
- Vulkan decoder, fork commit 8d7cb71e3b88 and upstream: if `vkQueueSubmit` fails after `mResetFences`, the fence is never signalled, and `Cleanup()` waits for it without a limit (`FFmpegVulkanVideoDecoder.cpp:74`). A hang after a driver error.
- `FFmpegVideoEncoder.cpp:867`: `mFakePts += duration` (AV1) is a signed overflow with the durations that a page can give its `VideoFrame`s; `found.value()` at line 980 asserts if the encoder returns an unknown pts.
- `EncodedAudioChunk` with `transfer` (925a8c01e05a): the adopted buffer lacks the padding that `AlignedBuffer` promises at its end. Harmless where I looked, since remote decoding copies the data.
- `TrackBuffersManager::CodedFrameProcessing`: `To(length)` and `RemoveFront(length)` are only guarded by diagnostic assertions, which are off in the fork. The invariant holds for all three container parsers today.
- gmp-clearkey `VideoDecoder::SampleToVideoFrame` (Windows): a negative stride from `Lock2D`, and plane sizes that aren't compared to the length of the buffer. Needs odd behavior of the system's decoder.
- WMF ClearKey (Windows, behind `media.eme.wmf.clearkey.enabled`): `mSessionManager` is used without `mMutex` in `UpdateSession`, `CloseSession`, `GenerateRequest` and `RemoveSession`, while `Shutdown()` can clear it.
- `WAVTrackDemuxer::FindNextChunk`: if `mOffset` is past the end of the data, the negative length becomes a very large temporary allocation. Needs a stream of unknown length.
- Ogg: granule positions near INT64_MIN or INT64_MAX overflow in `VorbisState::ReconstructVorbisGranulepos` and `OpusState::Time`; `OggDemuxer::SeekBisection` can cast inf or NaN to int64, and clamps the result afterwards. Wrong times only.
- `AudioData::SetTrimWindow` has a release assertion that absurd timestamps can hit. Crash only.
- Android `RemoteAudioDecoder`: a sample rate of 0 from MediaCodec hits a release assertion.
- `MediaCapabilities.cpp:631` and `WMFVideoMFTManager.cpp:424` cast a framerate to uint32_t without an upper bound. Undefined cast and a wrong number only.
- ClearKey: `ClearKeySessionManager::SetServerCertificate` uses `mHost` without a null check.

## Ordinary bugs

- `TrackBuffersManager::EvictBefore`: `aTrack.mBufferedRanges[0]` (line 747) is a bounds crash if an earlier eviction of the same `DoEvictData` removed all ranges while frames without duration remain.
- `AudioTrimmer::HandleDecodedResult` (line 123): calls `aValue.RejectValue()` on a resolved value, which crashes if it is reached.
- `OggCodecState::AddVorbisComment` (line 149): `valueLength` is one too long, so the value includes the NUL. In bounds.
- `Moof::GetSampleEncryptionEntry`: the uint32 sum of sample counts can wrap, which selects the wrong sample group.
- `WaveDemuxer::Init` (line 162): `WaveFormat() & 0xFF00 >> 8` needs parentheses.
- `ClearKeySessionManager::PersistentSessionDataLoaded`: inserts the key and not its id into `mKeyIds`.
- `WebMBufferedState::UpdateIndex`: a uint32_t length truncates cached ranges of 4 GiB and more.
- MP4 `AtomParser` in `ContainerParser.cpp`: subtracts 8 and not 16 for boxes with a 64-bit size.
- `ADTS::StripHeader` (`Adts.cpp:95`): `header` is never parsed, so `crcPresent` is always false, and the 2 CRC bytes stay in the packet.
- `VBRHeader::Offset` (`MP3FrameParser.cpp:363`): `AssertedCast<int64_t>(fractional)` is always 0, so it never interpolates.
- `WMFVideoMFTManager::CreateBasicVideoFrame`: the returns for a bad stride and for a plane size overflow don't unlock the buffer.
- `VideoFrame` from a video element: the timestamp is in seconds, not microseconds, unless the page gives one.
- `AudioDecoderTraits::Validate`: prints the number of channels in the message about an invalid sample rate.

## Looked suspicious, and is fine

- `VPXChangeMonitor` and `AV1ChangeMonitor` rewrite `mCurrentConfig.mExtraData` in place, but the copy constructor of `VideoInfo` copies the buffer, so no other thread has it.
- `MediaKeySession::CompleteGenerateRequest` uses `mKeys` after an asynchronous step, but only sessions that have an id are closed, and this one has none yet.
- FFmpeg's `get_buffer2` and `mIsUsingShmemBufferForDecode`: FFmpeg serializes the calls.
- dav1d's `mDecodingBuffers` keyed by pointer; the self reference in `MediaKeys` after `RetrievePromise` (cycle-collected objects aren't deleted at once).
- Negative `width` and `height` in MIME types: `GetMaybeNumber` turns them into Nothing.

## Not reached

- mp4parse's main parser (`lib.rs`; only `unstable.rs` and the C API were read), and the arithmetic inside libvpx, libaom and dav1d apart from the libvpx encoder interfaces.
- `MFTEncoder`'s event loop, `AppleVTDecoder` outside of its output path, Android's `RemoteVideoDecoder`, `MediaKeySystemAccessManager`.
- Windows, macOS and Android code was only read, never run.
- Fork commits in the area that I didn't review: 01741c7421da, 0735a5d5851e, 2f3ec31700d7, c1d20c615c32, 2a36009b13b7, 366580d5defd, 1520c08f26f1.
- No fuzzing. The new ASan and debug builds weren't ready when I finished; the debug results are from `/home/at/tmp/secaudit7/ffdbg/firefox`.

## Table

"Complete" means that I read the fix, the code around it and the sibling places named.

| Bug | What it was | Verdict |
| --- | --- | --- |
| 1999402 | channel kept by the suspend agent after a redirect (use after free) | complete, no variants found (redirect code and `ChannelSuspendAgent` read) |
| 2011946 | `BufferMediaResource::ReadFromCache` underflow and short read | complete, no variants of the underflow (all media resources read); short read: see weak leads |
| 2012331 | `MediaKeys` could die while it settles a promise | complete, no variants found (`MediaKeys.cpp` read in full, `MediaKeySession.cpp` mostly) |
| 2014390 | libvpx VP9 superframe index overflow | complete, no variants found (VP8 and VP9 encoder interfaces read) |
| 2014824 | ClearKey AES key size not checked | complete, no variants found |
| 2014827 | use after free in mp4parse_capi | complete, no variants found |
| 2014836 | failed allocation in `EncodedAudioChunk` | complete, no variants found (`EncodedVideoChunk` checks it) |
| 2014841 | width or height 0 in `H264::CreateExtraData` | complete, no variants found (H265 clamps too) |
| 2014849 | track index with unknown codecs in `MP4Metadata` | complete, no variants found |
| 2014850 | decode time overflow in `ParseTrun` | complete for that sum; variant: see 2 |
| 2014856 | order of inserted timecodes in `WebMBufferedParser` | complete, no variants found |
| 2014861 | promise aggregation on the wrong thread in MediaCapabilities | complete, no variants found (all `Then` and `All` targets read) |
| 2014863 | 0 channels or sample rate; dead utility process | complete, no variants found in the other demuxers; `UtilityProcessManager` only the diff; Android: see weak leads |
| 2014865 | `FromSeconds` let 2^63 pass | variant: see 3 |
| 2014870 | overflow when `timestampOffset` is applied | variant: see 1 |
| 2014874 | width and height not validated in MediaCapabilities | complete, no variants found (encoding uses the same validation) |
| 2014878 | non-ASCII text in the message of a `MediaError` | not security |
| 2014883 | WebM partition offsets of encrypted blocks | complete, no variants found (MP4 subsamples checked) |
| 2014892 | closing a closed WebCodecs decoder or encoder | complete, no variants found (both templates read); destructors: see weak leads |
| 2014894 | MP3 VBRI entries of 8 bytes | complete in effect; one more multiplication, see weak leads |
| 2014895 | overflow in `TimeUnit::ToBase` | variant: see 3 |
| 2014898 | WebM sample rate cast to uint32_t | complete, no variants found |
| 2014899 | timecode overflow in `WebMBufferedParser` | complete, no variants found |
| 2016355 | buffer size in `WMFClearKeySession::GetKeyStatuses` | complete, no variants found (compared with gmp-clearkey) |
| 2020174 | size_t to uint32_t in `QuantizableBuffer` | complete, no variants found (`MediaData`, `BufferRecycleBin`, `NVImage`, dav1d, FFmpeg, and the WMF, Apple and Android copies read; `RemoteVideoDecoder` only skimmed) |
