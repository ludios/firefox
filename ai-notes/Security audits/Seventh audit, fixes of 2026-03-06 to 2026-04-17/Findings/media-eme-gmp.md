# media-eme-gmp

No confirmed or likely security finding. Every fix in the group holds, and its siblings were either fixed too or could be refuted. One ordinary bug was reproduced. The weak leads are crashes of a sandboxed process, leftovers on disk, or need a misbehaving driver or CDM.

File and line references are for `/home/at/tmp/secaudit7-src`. Nearly all of this is from reading code; "What was run" lists the exceptions.

## Ordinary bug (not security)

### AudioEncoder: Opus stops working after the first flush() if the input rate isn't one that Opus supports

- Rating: CONFIRMED (reproduced in `ff`). Severity: none for security; the page's encoder is closed with an EncodingError.
- Where: `dom/media/platforms/ffmpeg/FFmpegAudioEncoder.cpp`, `FFmpegAudioEncoder::InitEncoder`: `mInputSampleRate = AssertedCast<int>(mConfig.mSampleRate);`, and further down `mConfig.mSampleRate = rate;`.
- Path: `AudioEncoder.flush()` -> `EncoderTemplate` -> `FFmpegAudioEncoder::DrainWithModernAPIs` -> `FFmpegDataEncoder::DrainWithModernAPIs`, which calls `InitEncoder()` again. The first call replaced 44100 with 48000 in `mConfig`, so the second one takes 48000 as the input rate. `EncodeInputWithModernAPIs` then rejects the page's 44100 Hz samples, because the old `mResampler` is still set and `sample->mRate != mInputSampleRate`.
- Seen: at 48000 Hz three rounds of encode and flush work; at 44100 Hz round 0 works and round 1 fails with "EncodingError: The given encoding is not supported."
- Not a memory bug: the output capacity is passed to speex, and the packetizer's frame size depends on the codec's rate, which doesn't change.
- Upstream: `origin/main` has the same lines.
- Fix: keep the rate of the original configuration in its own member, set once; clear `mResampler` at the start of `InitEncoder`.
- Reproduce: `nice -n 10 timeout 110 python3 /home/at/tmp/secaudit7/work/media-eme-gmp/t.py ff enc.html` (ports 31170 and 31171).

## Weak leads (one line each; not verified further)

Windows, Linux or all desktop platforms:

- `MFCDMParent::RecvCreateSessionAndGenerateRequest` (dom/media/ipc/MFCDMParent.cpp:1669) [Windows]: `sessionId` is a reference into `session`; if the CDM returns an ID that is already in `mSessions`, `emplace` can destroy the session and `aResolver(*sessionId)` reads freed memory in the CDM utility process. Needs a CDM that repeats IDs. Fix: copy the ID first and handle a failed `emplace`.
- `VADisplayHolder` (dom/media/platforms/ffmpeg/VALibWrapper.cpp) [Linux, RDD]: since 2025513 the last `vaTerminate` runs without the `sDisplayHolder` lock, so it can overlap another thread's `vaGetDisplayDRM`/`vaInitialize`, which the comment about bug 1850615 wanted to avoid. Needs a driver that shares state between displays.
- `GMPVideoDecoder::CreateFrame` (dom/media/platforms/agnostic/gmp/GMPVideoDecoder.cpp:263) [WEB, content]: the NAL length from the sample is added to `buf` unchecked. On 64-bit the loop just ends; on 32-bit `buf` can wrap and the loop would write out of bounds. An empty sample would read near null. Fix: compare the length with the bytes that are left.
- ClearKey JSON parser, `SkipToken`/`SkipObject`/`SkipArray` (dom/media/eme/clearkey/ClearKeyUtils.cpp:329-420) [WEB]: recursion without a depth limit, so a deeply nested license can exhaust the stack of the GMP process (crash of that process only).
- `GeckoMediaPluginServiceParent::ClearStorage`/`ClearNodeIdAndPlugin` (dom/media/gmp/GMPServiceParent.cpp): `GMPParent::CloseActive(false)` only asks the plugin to close, so a record written before it does makes `GetGMPStorageDir` create `storage/$nodeId` again after the deletion. Clearing by site or by time goes through `id/`, so it no longer finds that directory. Leftover on disk, not tied to the site's next node ID.
- `ExtractHostName` (dom/media/gmp/GMPServiceParent.cpp:2083): `RFind(":")` cuts an IPv6 origin that has no port, so clearing that one host misses its node ID.
- `RemoteVideoDecoderChild::ProcessOutput` (dom/media/ipc/RemoteVideoDecoder.cpp:93) [PA]: the result of `TransferToImage` isn't checked before it is used (null dereference in content).
- `MFCDMChild::RecvOnSession*` [PA, Windows]: `mProxyCallback` is only checked by `MOZ_ASSERT` (null dereference in content).
- `MediaKeySession::CompleteGenerateRequest` [PA]: `mKeys` can be null if the CDM closes the session first (null dereference in content).
- `ChromiumCDMParent::ActorDestroy` (dom/media/gmp/ChromiumCDMParent.cpp:1147): `MOZ_ASSERT(aWhy == AbnormalShutdown)` failed in the debug build when I killed the GMP process while `createMediaKeys()` calls were running. By reading, this is a constructor sent on a dead channel (`FailedConstructor`), which `GetChromiumCDM` handles; the reason value itself wasn't logged. Debug builds only; the assertion is too strict. Upstream has it too.
- Hardening: `RemoteVideoDecoder.cpp:406`, `RemoteAudioDecoder.cpp:157` and `AudioTrimmer.cpp:161` still use `static_cast` on `MediaData` with only a debug assertion; `As<>()` would be safer. I found no way to reach them with the wrong type.

Android:

- `MediaKeySession::Load` calls `mKeys->GetCDMProxy()->LoadSession` without a null check; only key systems with persistent licenses get there (Widevine on Android, or ClearKey with a pref that is off).
- `MediaKeySystemAccessManager`: the list of pending app approvals is walked while page script can run; only with `media.eme.require-app-approval` (null dereference).

## What was run

Scripts are in `/home/at/tmp/secaudit7/work/media-eme-gmp/` (`t.py`, `www/`). For the EME pages set `MOZ_GMP_PATH` to the `gmp-clearkey/0.1` directory of the build that is used.

- `eme.html`: frames that go away at each step of ClearKey EME (request, createMediaKeys, setMediaKeys, generateRequest, update, close, setMediaKeys(null), navigation). 40 frames in `ffdbg` without an assertion; 800 frames in `ff` while 15 GMP processes were killed: no crash, and every promise settled.
- `create.html`: 30 `createMediaKeys()` calls while GMP processes are killed: all settled in `ff` (2 kills); in `ffdbg` the assertion above failed.
- No encrypted media was played, nothing ran under ASan (that build wasn't ready), and nothing ran on Windows, macOS or Android.

## Bugs of the group

"Complete" means that I read the fix, the code around it and the siblings named in the brief.

| Bug | What it was | Result |
| --- | --- | --- |
| 1999158 | Widevine file I/O and GMP storage child lifetimes | complete, no variants found |
| 2001319 | MediaDrm provisioning by origin ID (Android) | read only the diff; the bug text is restricted |
| 2014888 | data requested during a demuxer seek | not security (sec-other); complete, sibling seeking states read |
| 2022373 | ChromiumCDM messages and callbacks | complete, no variants found |
| 2022390 | GMP service storage race | complete, no variants found (see the weak lead on clearing) |
| 2023880 | remote encoder given samples of the wrong type | complete, no variants found |
| 2024238 | GMP video encoder child bounds | complete, no variants found |
| 2024447 | diagnostics used after a failed CDM install | complete, no variants found |
| 2024618 | `MediaData::As` with a release assertion | complete; three unchecked casts are left, not reachable with a wrong type |
| 2025281 | MediaIPCUtils validation | complete, no variants found |
| 2025429 | ChromiumCDMChild use after free | complete, no variants found |
| 2025430 | CDM shut down before Init answers | complete, no variants found |
| 2025434 | ClearKey base64 bounds | complete, no variants found |
| 2025458 | SetCDMProxy off the task queue | complete, no variants found |
| 2025463 | temporal layer ID bounds | complete, no variants found |
| 2025466 | MFCDMChild self reference (Windows) | complete, no variants found |
| 2025467 | MFMediaEngineChild lifetime (Windows) | complete, no variants found |
| 2025471 | MediaDrm provisioning helper (Android) | Android only: diff read, no variant looked for elsewhere |
| 2025472 | JS members not cleared in Unlink | complete; other classes that drop their JS holder in Unlink (IndexedDB, URLPattern, ImageData) are safe |
| 2025477 | RemoteCDMChild keeps mKeys (Android) | Android only: read, no variants found |
| 2025481 | WMFCDMProxy after shutdown (Windows) | complete, no variants found |
| 2025489 | negative plane heights | complete, no variants found |
| 2025493 | MCSInfo singleton race | complete, no variants found (PDMFactory, PEMFactory and PDMFactorySupport read too) |
| 2025495 | MediaDataEncoderProxy race | complete, no variants found |
| 2025497 | MediaSystemResourceManager race | complete, no variants found |
| 2025502 | MediaSystemResourceService shutdown | complete, no variants found |
| 2025506 | FFmpeg library handle on two threads | complete, no variants found |
| 2025513 | VA display on two threads | complete; see the weak lead |
| 2025578 | remote media data counts | complete, no variants found |
| 2025583 | remote media data counts (DoS) | complete, no variants found |
| 2027151 | i420 buffer growth | complete, no variants found |
| 2027161 | GMP plugin and actor lifetimes | complete, no variants found |
| 2027342 | Construct called twice | complete, no variants found |
| 2029723 | ClearKey plugin codecs | complete, no variants found |

## Not examined

- `media/wmf-clearkey/*` (test only, behind `media.eme.wmf.clearkey.enabled`; an earlier audit reported 6K6 there).
- The Windows and macOS platform encoders and decoders (WMF, VideoToolbox) beyond how they are called.
- Most of the Android code: `RemoteCDMParent`, `RemoteCDMChild`, MediaDrm.
- Encrypted playback, and GMP or utility processes that send hostile messages, were checked by reading only.
