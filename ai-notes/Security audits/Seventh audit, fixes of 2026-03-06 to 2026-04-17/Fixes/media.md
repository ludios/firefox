# media: fixes

Working copy `/home/at/tmp/ffperf-wk/s6-media`, branch `sec`, on top of 1bb77efa6c1d.

## Findings

| Finding | State | Commit |
|---|---|---|
| 7V1 WASAPI loopback stream after a reconfigure | fixed, not tested (Windows) | d0b3874cb378; defence in the parent: 00e3aeb15b22 |
| 7V2 cubeb_jack, failed refill | fixed | e806669af196 |
| 7V3 cubeb-coreaudio listeners | fixed, not tested (macOS) | 8434d491d78b, 296ecae2d0c6 |
| 7W2 Vorbis encoder | fixed | e38e85218ac1 |
| Opus with 44100 Hz after `flush()` | fixed | d412d8e90917 |
| 6K1 screen capture on macOS | fixed, not tested (macOS) | e13dd0f20342 |
| 6K2 NaN as frame rate | fixed | 37f6e38df20a |
| 6K3 | was fixed already | |
| 6K4 simulcast layer of size 0 | fixed | 203080013372 |
| 6K5 SpeechRecognition with an ended track | fixed | 2d76c90e3f27 |
| 6K6 WMFClearKeyCDM session id | fixed, not tested (Windows) | 931e682f87c2 |
| value curve hangs the audio thread | fixed | 6869523966c6 |
| WAV frame sizes | fixed | 86563087aa35 |
| `setSinkId()` and volume | fixed | 09ebb8d89c6a |
| `VideoFrame` with `init.layout` | fixed | 9e66a26525d1 |
| `VideoSink` overflow | fixed | b3af433734bb |

## Notes

- Loopback: nothing in the tree sets `CUBEB_STREAM_PREF_LOOPBACK`, so audioipc2-server now refuses it from every client. Tab sharing with sound doesn't use it.
- **Vendored crates changed in third_party/rust: `audioipc2-server` (00e3aeb15b22) and `cubeb-coreaudio` (8434d491d78b, 296ecae2d0c6; only built on macOS).** Cargo takes vendored crates as unchanged, so an incremental build keeps the old code. Before such a build, delete in the objdir `x86_64-unknown-linux-gnu/release/libgkrust.a` and `x86_64-unknown-linux-gnu/release/.fingerprint/audioipc2-server-*` (on macOS also `cubeb-coreaudio-*`, under that target's directory). Done for s6-media before its build reached Cargo.
- Other cubeb backends, same mistake as cubeb_jack (negative frame count used as a size): read, none has it.
- Upstream (mozilla/cubeb-coreaudio-rs) needs both commits; its own tests that make an `AudioUnitContext` with `new()` and then wait for a listener (device_change.rs, manual.rs) need `init()` instead, because only `init()` registers the context. The vendored crate has no list of local patches; the checksum file is updated. libcubeb: patches 0006 and 0007 in `media/libcubeb/moz.yaml`. audioipc2-server: upstream isn't wrong, the check is ours.
- No regression tests for: cubeb_wasapi, cubeb-coreaudio, screen_capturer_sck.mm, WMFClearKeyCDM (they don't build on Linux), cubeb_jack (isn't built; checked with the ASan harness), audioipc2-server (only a compromised content process can ask for it).

## Found on the way, not fixed

- `FFmpegDataEncoder::DrainWithModernAPIs` (dom/media/platforms/ffmpeg/FFmpegDataEncoder.cpp): `AudioEncoder.flush()` rejects with EncodingError for Opus with `opus: {usedtx: true}` if the input ends in silence, because a DTX packet that isn't returned counts as a failure there; `EncodeWithModernAPIs` skips it with `continue`, and the drain should too. Seen on the unfixed browser: `python3 /home/at/tmp/secaudit7/fixes/media-work/pages.py FIREFOX dtx.html`.
- `AudioDecoder` for Vorbis outputs an `AudioData` with 0 frames for the first packet, and `copyTo()` of that throws a RangeError. So a page that copies every output gets an exception. Seen in the new Vorbis test, which skips it. Not checked whether the specification allows it.
- cubeb_jack, input-only streams: `needed_frames` is 0, so `done_frames > needed_frames` may report an error in every cycle. By reading only.

## Tests

- JACK: the harnesses `jack` and `jack2` with AddressSanitizer, compiled from the fixed sources: S16 and float both report the error state once and end cleanly (S16 overflowed before).
- On the unfixed browser (`/home/at/tmp/secaudit7/ff/firefox`, with a stub of SimpleTest: `/home/at/tmp/secaudit7/fixes/media-work/pages.py`) the new mochitests fail as they should: Opus "not supported" after the first flush at 44100 Hz; Vorbis level 0; value curve never finishes; content process dies with signal 11 for the ended track; WAV loses frames with 5 and 7 channels of 16 bits and 3 channels of 24 bits.
- Build: `FRESH=1 rbuild s6-media s5-all`, `exit 0`, with `Compiling audioipc2-server` in the log.
- gtests (`s6-media-g1`): 230 tests of 22 suites pass, with the new `TestAggregateCapturer.StartStreamInvalidFrameRate`, `VideoStreamFactory.SimulcastLayerWithoutResolutionIsInactive`, `TestVideoSinkPause.EndPromiseWaitsForFarEndTime`.
- Mochitests (`s6-media-m1`): all of dom/media/webcodecs/test and dom/media/webaudio/test, three of webspeech, playback, seeking, WAV and capture tests in dom/media/test. Failures: `test_audioEncoder_vorbis.html` (new; the test was wrong, corrected, passes in m4 and m7), `test_notAllowedToStartAudioContextGC.html` (a passing check that came after `SimpleTest.finish()`; passes in m7), and the three loopback tests, which only lacked prefs (next point).
- **The loopback tests on the list of known failures pass** if they get what `--use-test-media-devices` sets: `--setpref=media.audio_loopback_dev="Monitor of Null Output" --setpref=media.cubeb.output_device="Null Output" --setpref=media.volume_scale=1.0`. The tools split their argument at spaces, so this needs `/home/at/tmp/secaudit7/fixes/media-work/sectest-media-q.sh`, a copy of sectest-media.sh that respects quotes. With it, `test_captureStream_setSinkId.html` (new), `test_captureStream_audioLoopBack.html` and `test_setSinkId_after_loop.html` pass (`s6-media-m6`).
- WebRTC mochitests (`s6-media-m7`): 40 files for simulcast, scaleResolutionDownBy, setParameters, getUserMedia. Failures: `test_getUserMedia_audioConstraints.html` (wants test devices) and three that share a screen, which headless doesn't have. With `X=1` (`s6-media-x-s6-media`, `s6-media-x-s5-all`) both builds give the same: window sharing, scarySources and simulcast of a screen pass, `test_getUserMedia_basicScreenshare.html` times out ("Fullscreen request aborted", no window manager).
- WPT (`s6-media-w1` and the same on s5-all): webcodecs, AudioParam, mediacapture-fromelement, audio-output. 586 results that aren't a pass, 585 on s5-all; the one more depends on AAC, which that tool lacks. With FFmpeg and sound (`s6-media-w2`, without AudioParam) only 37 WebGL subtests fail, all of which also fail on s5-all. `videoFrame-construction-layout.any.js` passes.
- Reproducers with the fixed build: `t-vorbis.py` (the sine has its level, silence is silent), `t-curve.py` (finishes in 10 ms), `t-speech-ended.py` (InvalidStateError), `t-rtc-layers.py` VP8 and VP9 and `t-rtc-random.py 71 50 zero` (no crash, the other layers send), `vf.py` (no wrong samples with a layout; its complaints about NV12 with an odd size and RGBX are errors of the script, the same as before).
- Not run again: `fz.py` with seed 13784, because the assertion needs a debug build of the fixed source. The gtest covers that overflow.
- Counter-check: a build of the same copy with the old CamerasParent.cpp, VideoStreamFactory.cpp, DecodedStream.cpp and VideoSink.cpp (`exit 0`). `test_captureStream_setSinkId.html` fails there as it should (`s6-media-r1`: "still silent after setSinkId() - got 0.0508, expected 0"). **The three new gtests were not run on it**: the job waited 46 minutes for a test slot while it held a build slot, so I stopped it. So that they fail without the fixes is by reading only. Afterwards the copy on aclank was synchronised with the last commit and built again.

## Behaviour that the owner could notice

- `setSinkId()` no longer makes a muted captured element loud. A device chosen before a captured element plays is used when it starts.
- `VideoFrame` with `init.layout` needs one more copy of the pixels, also if the layout is tightly packed.
- A simulcast layer that is too small to have a size is sent as inactive, instead of crashing the tab.
- WAV files with e.g. 5 or 7 channels play correctly.
- audioipc2-server refuses loopback streams from every client. Nothing in the tree asks for one.
- A camera or screen whose constraints have an invalid frame rate fails to start. Only a compromised content process can send such constraints.

## Doubts

- The changes to cubeb_wasapi, cubeb-coreaudio, screen_capturer_sck.mm and WMFClearKeyCDM were neither compiled nor run, since none of that builds on Linux. They need a build for Windows and macOS before they can be trusted. The lock for each pointer in cubeb-coreaudio is the largest of them: dropping a stream now waits for its running listener, which waits for the content process's answer. By reading, this adds no new wait: Firefox unregisters the callback before it destroys a stream, which already waits on the backend's own lock while the callback runs, and audioipc2-client refuses stream calls from inside a callback.
- The cubeb_jack fix was tested with a fake JACK server only.
