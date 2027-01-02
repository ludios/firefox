# media-system (sixth audit)

Paths and lines are for `/home/at/tmp/secaudit6-src`. Everything below comes from reading code, except where a run is named.

## Findings

### 1. macOS: the start handler of a ScreenCaptureKit stream writes to a capturer that may be gone — LIKELY (every link in our code read; missing: whether ScreenCaptureKit calls the start handler during or after a stop)

- **Severity guess: low to moderate.** A one-byte write of `true` to freed memory, in the parent process. macOS 14 and later, in the default configuration (`media.getdisplaymedia.screencapturekit.enabled` and `.picker.enabled` are true). A page needs the user to allow screen sharing, and the start of the stream has to fail while the capture is torn down (the tab is closed, the track is stopped), which a page can only provoke indirectly. [WEB] with permission, or [CP].
- **Original fix:** bug 2029785 (1fbb1da37e71): D-Bus callbacks of the desktop portal ran after the object was destroyed; `PortalGuard` fixes it for Linux. This is the same mistake in the macOS capturer.
- **Variant:** `third_party/libwebrtc/modules/desktop_capture/mac/screen_capturer_sck.mm`, `ScreenCapturerSck::StartWithFilter` (from line 584):

  ```objc
  auto handler = ^(NSError* error) {
    if (error) {
      // It should be safe to access `this` here, because the C++ destructor
      // calls stopCaptureWithCompletionHandler on the stream, which cancels
      // this handler.
      permanent_error_ = true;
  ...
  [stream_ startCaptureWithCompletionHandler:handler];
  ```

  and the destructor (line 227):

  ```objc
  [stream_ stopCaptureWithCompletionHandler:nil];
  [helper_ releaseCapturer];
  ```

- **Path:** every other callback goes through `SckHelper`, whose `_capturer_lock` is held during the call and by `releaseCapturer`. This block captures the C++ `this` and takes no lock. (a) Nothing waits for a handler that is already running on the queue of ScreenCaptureKit when the destructor runs on the capture thread, even if the stop does cancel handlers that haven't started. (b) The destructor reads `stream_` without `lock_`, and stops it *before* `releaseCapturer`. If `onShareableContentCreated` or `didUpdateWithFilter` is inside `StartWithFilter` at that moment, the destructor stops nil, then waits in `releaseCapturer` until the new stream has been started, and then frees the object: that stream is never stopped by us, and its handler keeps the dangling `this`. In (b) the claim in the comment doesn't apply at all. The stream goes away only when its last reference does (`stream_` is released by the destructor).
- **Tried to refute:** the sentence in the comment is the only argument for safety; I know of no documentation by Apple which promises it, and can't test it on Linux. The comment in `StartOrReconfigureCapturer` in the same file says that capturing `this` in such a block "would crash (UAF)", and avoids it with `helper_`. Our patch stack changed only the log line (third_party/libwebrtc/moz-patch-stack/s0119.patch).
- **Upstream:** the file is identical in `origin/main` 249bbe33a9a0.
- **Fix:** give `SckHelper` a method such as `onCaptureStarted:` that takes `_capturer_lock` and calls the capturer if it's still there, and let the block capture `helper_` (a local copy, as in `StartOrReconfigureCapturer`). In the destructor, call `releaseCapturer` first, then stop `stream_`.

### 2. A content process with a camera or screen capture can abort the browser with a NaN frame rate — CONFIRMED (every link read; the arithmetic run in isolation with clang, not the browser)

- **Severity guess: low.** [CP], parent process abort only, no memory error; it needs a compromised content process with a capture that the user has allowed. All platforms.
- **Original fix:** bug 2027687 (459ccae62bdd, c4238a8d52a1): the values of `VideoCaptureCapability` that the child sends were not validated. The fix covers the capability; the constraints, a second argument of the same `StartCapture` message, are still read as raw numbers.
- **Variant:** `dom/media/systemservices/CamerasParent.cpp:739`, `AggregateCapturer::OnFrame`:

  ```cpp
  const double desiredFramerate =
      c.mResizeMode == VideoResizeModeEnum::Crop_and_scale
          ? c.mConstraints.mFrameRate.Get(maxFramerate)
          : maxFramerate;
  const double targetFramerate = std::clamp(desiredFramerate, 0.01, 120.);
  const auto targetInterval =
      media::TimeUnit(1000, static_cast<int64_t>(1000 * targetFramerate));
  ```

- **Path:** `PCameras::StartCapture(engine, id, caps, constraints, resizeMode)` → `ParamTraits<ConstraintRange<T>>::Read` (`dom/media/ipc/MediaIPCUtils.h`), which reads `mMin`, `mMax`, `mIdeal` as they come → `CamerasParent::RecvStartCapture` → `AggregateCapturer::StartStream` stores them (line 516) → next frame → `OnFrame`. `ConstraintRange::Get` is `std::clamp(mIdeal.valueOr(default), mMin, mMax)`, and a NaN passes through both clamps, because every comparison with it is false. C++ doesn't define `static_cast<int64_t>(NaN)`. clang on x86 gives INT64_MIN, and the instruction that ARM has for it gives 0 (not run); neither is above 0, and the constructor `TimeUnit(CheckedInt64, int64_t)` has `MOZ_RELEASE_ASSERT(mBase > 0)` (`dom/media/TimeUnits.h:81`). Also, `mMin > mMax` in `std::clamp` is undefined behaviour. `/home/at/tmp/secaudit6/work/media-system/nan.cpp` repeats the arithmetic (`clang++ -O2 -o nan nan.cpp && ./nan`): `base=-9223372036854775808`, and the assertion fails. gcc folds the comparison to true, so the result depends on the compiler, but our builds use clang.
- **Tried to refute:** a page can't send NaN (WebIDL `double` is restricted), so it takes a compromised process. `RecvStartCapture` checks the stream's owner, but nothing in the constraints. `mResizeMode` is validated as an enum, and `crop-and-scale` is a normal value. The fake capture engine and desktop capture deliver frames through the same `OnFrame`.
- **Upstream:** the same code is in `origin/main` 249bbe33a9a0.
- **Fix:** in `RecvStartCapture` (or in `ParamTraits<ConstraintRange<T>>::Read`), refuse a range that contains a NaN (`mMin`, `mMax` or `mIdeal`) or has `mMin > mMax`. Infinite bounds must stay allowed: `DoubleRange` starts with -infinity and +infinity, so nearly every honest capture sends them.

### 3. A shared window that closes can crash the browser: `DesktopCaptureImpl::OnCaptureResult` calls Cancel() on a null timer — CONFIRMED (run later, see below); a known item that is wider than we knew

- **Run (added after the agent's report):** `cd /home/at/tmp/secaudit6/work/main-session; timeout 100 python3 window_close.py 120,60` starts Xvfb and an xterm, captures its window at 120 and at 60 frames per second, and closes it: the parent process dies of signal 11. Control, `window_close.py 60,60`: both tracks end and the browser goes on.
- **Fixed** on 2027-01-01 by 742b00c96da9 "Don't change the frame rate of a desktop capture that has ended", which covers both ways below. With it, the browser survives `window_close.py 120,60`, and both tracks end.

- **Severity guess: low.** Null dereference in the parent process, so no memory error, but the whole browser goes. The fifth audit listed it as a weak lead for [CP]. It's [WEB]: a page needs the user's permission to share one window, and nothing else. All desktop platforms: the capturers for X11 windows, for the portal (`capturer_failed_`, e.g. after "stop sharing" in the panel of the desktop), for ScreenCaptureKit (`permanent_error_`) and for Windows all report ERROR_PERMANENT again on each later call. Not for a shared tab, whose capturer only reports temporary errors.
- **Original fix:** bug 2021925 and bug 2027687, as the nearest in the group (stream removal and reconfiguration in `AggregateCapturer`).
- **Variant:** `dom/media/systemservices/video_engine/desktop_capture_impl.cc:420`, in the ERROR_PERMANENT case of `OnCaptureResult`:

  ```cpp
  mCaptureTimer->Cancel();
  mCaptureTimer = nullptr;
  ```

  The second time, `mCaptureTimer` is null. `UpdateOnThread` (line 545) has only `MOZ_DIAGNOSTIC_ASSERT(mCaptureTimer)`, which is off in our builds, and calls `CaptureFrameOnThread` regardless.
- **Path:** the window goes away → `CaptureFrame` → ERROR_PERMANENT → the timer becomes null, and `mCaptureEndedEvent` is sent to the child. Until every stream of that capturer is stopped, `StartCapture` with another maxFPS dispatches `UpdateOnThread` → `CaptureFrameOnThread` → `mCapturer->CaptureFrame()` → ERROR_PERMANENT again → crash. The maxFPS of a desktop capture comes from the page: `MediaEngineRemoteVideoSource::ChooseCapability` sets it to the `frameRate` constraint, clamped to 60..120. Two ways to have a different one at that moment:
  1. The same window is captured twice (in one tab or in two), with `frameRate` 120 and 60. When the window closes, `DeviceListener::Stop` runs for the first stream → `AggregateCapturer::StopStream` → the combined capability falls from 120 to 60 → `UpdateDevice` → `StartCapture(60)`. Needs no race.
  2. One capture, where `track.applyConstraints({frameRate})` is on its way to the parent when the window closes. A page that switches between 60 and 120 all the time would hit this easily.
- **Tried to refute:** `CaptureFrameOnThread` does check `if (!mCaptureTimer)` (line 578), but only after it has called `CaptureFrame`, which has already crashed inside the callback.
- **Upstream:** identical in `origin/main` 249bbe33a9a0 (there the diagnostic assertion aborts in Nightly, and release builds crash as ours do).
- **Fix:** `if (!mCaptureTimer) return;` at the start of `UpdateOnThread`, and `if (mCaptureTimer)` around the two lines in `OnCaptureResult`.

### 4. A page can crash its content process with a simulcast layer of size 0 — CONFIRMED (run)

- **Severity guess: low.** An integer division by zero (VP8) or a failed `RTC_CHECK` (VP9), no memory error, and only in the content process of the page. [WEB], without a permission or a click; `media.webrtc.simulcast.vp9.enabled` is true by default, and VP8 has no such preference. All platforms for VP9; for VP8 the division traps on x86, but not on ARM, where the encoder then fails cleanly.
- **Original fix:** bug 2028182 and bug 2029443 (layer configuration of VP9 that isn't validated before it reaches the encoder). The hole comes from bug 1938047 (5cc214d786d6), which let `VideoStreamFactory` hand on layers of 0x0 because "libwebrtc handles this now".
- **Variant:** `VideoStreamFactory::CreateEncoderStreams` (`dom/media/webrtc/libwebrtcglue/VideoStreamFactory.cpp`) logs "ignored: has no resolution" for such a layer, but still pushes it. Then:
  - VP8: `LibvpxVp8Encoder::InitEncode` (`libvpx_vp8_encoder.cc:614`) calls `GCD(inst->simulcastStream[idx].width, inst->simulcastStream[idx - 1].width)`, whose first line is `int c = a % b;`. `SimulcastUtility::ValidSimulcastParameters` lets 0x0 pass, because its aspect ratio check multiplies crosswise.
  - VP9: `LibvpxVp9Encoder::InitAndSetControlSettings` (`libvpx_vp9_encoder.cc:858`): `RTC_CHECK_GT(layer.width, 0);`.
- **Path:** `addTransceiver(track, {sendEncodings: [{rid: 'r0', scaleResolutionDownBy: 1e4}, {rid: 'r1', scaleResolutionDownBy: 2}, {rid: 'r2'}]})`, or `setParameters` in the middle of a call, or ordinary factors (4, 2, 1) with a frame of less than 4 pixels; then a call with a second `RTCPeerConnection` in the same page. VP8 crashes whether or not the empty layer is active. VP9 crashes if it is inactive.
- **Run:** `timeout 110 python3 /home/at/tmp/secaudit6/work/media-system/t-rtc-layers.py VP8` (or `VP9`), optimised browser. VP8: signal in "zero, active, lowest", "zero, inactive, lowest" and "change in the call"; the core dumps show `GCD` ← `LibvpxVp8Encoder::InitEncode` ← `SimulcastEncoderAdapter::InitEncode`, and our handler for "Divide by zero". VP9: `Check failed: layer.width > 0 (0 vs. 0)`. AV1 has no such problem. H.264 wasn't tried (no OpenH264 in the test browser). 57 random configurations with non-empty layers (`t-rtc-random.py 1 85`) gave no crash. The runs set two ICE preferences (`media.peerconnection.ice.loopback`, and `ice.obfuscate_host_addresses` off) so that the two ends connect without a network; the layer code doesn't read them. Not run, because the machine was too busy: the same without those preferences (`t-rtc-layers.py VP8 noprefs`). The case of ordinary factors with a small frame crashed too, in a later run.
- **Upstream:** all files named here are identical in `origin/main` 249bbe33a9a0.
- **Fix:** refuse a stream with a width or height below 1 in both `InitEncode` functions with `WEBRTC_VIDEO_CODEC_ERR_PARAMETER`, next to the existing check of `inst->width`. `SimulcastEncoderAdapter::InitEncode` then falls back to one encoder per active layer, so an inactive empty layer costs nothing. An active one would still make its own encoder fail, and with it all layers. So also deactivate, or leave out, layers of size 0 in `VideoStreamFactory::CreateEncoderStreams`, next to the message that says "ignored".

### 5. A page can crash its content process with `SpeechRecognition.start(endedTrack)` — CONFIRMED (run)

- **Severity guess: low.** Null dereference in the content process of the page. [WEB], any secure page on desktop (`media.webspeech.recognition.enable` is on except on Android), without a permission or a click.
- **Original fix:** bug 2028526 (speech objects used after their end), and bug 2027159 (a track's state when it's used).
- **Variant:** `dom/media/webspeech/recognition/SpeechRecognition.cpp:819`, `SpeechRecognition::StartImpl`:

  ```cpp
  if (aAudioTrack) {
    graphRate = aAudioTrack->Graph()->GraphRate();
  ```

  It runs before the check `if (audioTrack->Ended()) { aRv.ThrowInvalidStateError(...)` (line 849). `MediaStreamTrack::SetReadyState(Ended)` sets `mTrack` to null, and `MediaStreamTrack::Graph()` has only `MOZ_DIAGNOSTIC_ASSERT(!Ended())` in front of `mTrack->Graph()`.
- **Run:** `timeout 90 python3 /home/at/tmp/secaudit6/work/media-system/t-speech-ended.py`, optimised browser: a live track starts without an exception, an ended one ends in "exited on signal 11" of the content process. The script does `const t = new AudioContext().createMediaStreamDestination().stream.getTracks()[0]; t.stop(); new SpeechRecognition().start(t)`.
- **Siblings:** the other callers of `Graph()` (MediaRecorder, MediaStreamWindowCapturer, AudioStreamTrack) check `Ended()` first.
- **Upstream:** identical in `origin/main` 249bbe33a9a0.
- **Fix:** move the block that computes `graphRate` below the validation of the track.

### 6. wmf-clearkey reads a string that is gone when it creates a session — CONFIRMED (every link read, not run; Windows); test-only

- **Severity guess: very low.** The library is for tests, and needs `media.eme.wmf.clearkey.enabled`, which is false by default. With it, a page that creates a clearkey session gets there. Worth a fix only because it's the same library and the same kind of mistake (a pointer into a temporary string) as the original.
- **Original fix:** bug 2034874 (34b094006d26): a `PRETTY_FUNC` macro returned a pointer into a temporary string.
- **Variant:** `media/wmf-clearkey/WMFClearKeyCDM.cpp`, `SessionManagerWrapper::GenerateRequest`: after `mSessionManager->CreateSession(...)` has returned, it does `auto* rv = std::get_if<const char*>(&checker.GetResult()); ... aSessionIdOut = std::string(*rv);`. That pointer comes from `OnResolveNewSessionPromise` → `SetResultConstChar(aSessionId)`, and points into `sessionId`, a local `std::string` of `ClearKeySessionManager::CreateSession` (`dom/media/eme/clearkey/ClearKeySessionManager.cpp`, from line 117): a read from a dead stack frame. Also, when there are no keys to ask for, `CreateSession` returns without resolving; the variant then still has its default, a null `const char*`, `get_if` succeeds, and `std::string(nullptr)` crashes.
- **Upstream:** identical in `origin/main` 249bbe33a9a0.
- **Fix:** keep a `std::string` in the variant, and treat "not resolved" as a failure.

## Older fixes that leave a functional bug

- **Bug 2027159 (91c964825cf4, 8fee718bdfdc), `DecodedStream::SetAudioDevice`, `dom/media/mediasink/DecodedStream.cpp`. Not security.** (a) The lambda that runs on the main thread calls `AddAudioOutput(this, aDevice)`, which registers the output with volume 1, and never applies `mVolume`: an element which is muted or quiet and captured with `mozCaptureStream` becomes audible at full volume after `setSinkId`. (b) `mInfo` is kept after `Stop()`, so `SetAudioDevice` registers an output although nothing plays; the next `Start()` registers the same key again (a debug assertion in `RegisterAudioOutput`), `DestroyData` removes only one, and the sound goes on to the old device. Keys are only compared and the tracks are held strongly, so this isn't a use-after-free. Read, not run.

## Weak leads

Read only; none was run.

- PipeWire camera, `VideoCaptureModulePipeWire::StartCapture`: when the first `pw_stream_connect` fails, a second start overwrites `stream_` and links `stream_listener_` again while the old stream's hook list still points to it. Needs PipeWire to fail.
- PipeWire camera, `BuildFormat`: `RTC_CHECK(format != SPA_VIDEO_FORMAT_UNKNOWN)` with a video type chosen by the child, if `mCapabilities` is empty: abort. [CP], Linux.
- `CamerasParent::mShmemPools`: entries are never erased per capture id, so a child can make the parent grow. [CP].
- `DeviceListener::Clone`: a failure after Allocate succeeded never deallocates the stream in the parent; the camera stays allocated.
- `WindowCapturerX11` / `XServerPixelBuffer`: XGetImage and XCopyArea on a window that vanished, without an error trap. Linux X11.
- Speech, Linux, `speechd_cb`: runs on the thread of libspeechd and takes `SpeechDispatcherService::GetInstance(false)` as a raw pointer, which races `ClearOnShutdown`. Same mistake as bug 2038551, but only at shutdown. The class already has a threadsafe refcount, so a RefPtr taken under a lock would do.
- Speech, macOS: `SpeechDelegate.mCallback` is never cleared by `~SpeechTaskCallback`, and `OnDidFinishSpeaking` uses members after `mTask->DispatchEnd`.
- Speech, Windows, [CP]: a volume above 1 makes each queued item fail, and SpeakNext → SpeakImpl → DispatchError → SpeakNext recurses once per queued item: stack overflow in the parent.
- Speech, [WEB]: an utterance that is paused before it starts, at the head of the global queue, and then cancelled or navigated away from, leaves the queue stuck for all sites until a restart (Linux, Windows, Android).
- Speech, Windows, [CP]: `SapiService::SpeechEventCallback` matches only by stream number, so a task that was ended by force may get the word boundaries of the next tab's utterance.
- Speech, [CP]: repeated ForceEnd, or Pause and Resume, drop or repeat the utterances of other tabs.
- Speech: `SpeechSynthesisRequestChild::RecvOnEnd` keeps a raw `actor` while script runs.
- Windows Graphics Capture (Nightly only), `WgcCaptureSession::ProcessFrame`: it recreates `mapped_texture_` and the frame pool for the new size, but a later failure (Map, `GetHmonitorFromDeviceIndex`) returns before `size_ = new_size`. If the content then returns to the old, taller size, rows are read past the mapped texture (only the width is compared with RowPitch).
- DirectShow camera, `TranslateMediaTypeToVideoCaptureCapability` (`third_party/libwebrtc/modules/video_capture/windows/sink_filter_ds.cc`): the condition is inverted (`else if (formattype != FORMAT_VideoInfo2)` reads other format blocks as VIDEOINFOHEADER2, and refuses real ones), and `cbFormat` is never checked. Only a camera driver controls it.
- `WindowCapturerWinGdi::CaptureFrame`: `cropped_frame` can be null (only an RTC_DCHECK) and is used when owned windows are composited. Parent crash, unlikely.
- `VideoCaptureDS::StartCapture` stores `_requestedCapability` even if `SetCameraOutput` fails, so the next start with the same capability runs a graph that isn't connected (functional).
- `CubebUtils::GetForcedOutputDevice()` returns the raw `char*` of a StaticAutoPtr after unlocking `sMutex`; `PrefChanged` on the main thread can free it while `AudioCallbackDriver::Init` converts it. Needs a change of `media.cubeb.output_device` at that moment.
- `AudioCallbackDriver::Init`: if `StartStream()` fails, the state stays Starting, without a fallback (functional).
- macOS window lists (`IsWindowValid` and others) call CFRelease on an array that may be null. Crash only, rare.
- Windows, `CreateMFTDecoderOnMTA` (`MFMediaEngineDecoderModule.cpp`): a function-static `std::unordered_map` without a lock. Safe only if `EnsureMTA` always runs it on one thread; not verified.
- Windows, `MFCDMParent::RecvCreateSessionAndGenerateRequest`: if `GenerateRequest` fails with DRM_E_TEE_INVALID_HWDRM_STATE, `MFCDMSession::Close` evaluates `*mSessionId` before the session has an ID, which is a release assertion in `Maybe`. The same after a success without a session ID. Crash of the CDM utility process only, and it needs a reset of the DRM hardware.
- Windows, `DeviceInfoDS::CreateCapabilityMap` clears `_captureCapabilities` but not `_captureCapabilitiesWindows`, so after a second device the indices of the two lists differ (functional).
- macOS, `AudioCallbackDriver::DeviceChangedCallback` → `CreateFallbackSystemClockDriver` → `mScratchBuffer.Empty()` can race a data callback that is running. Only for a stream that isn't remoted by audioipc, so not in a content process.

## What was checked

| bug | what | result |
|---|---|---|
| 2016329 | plane offsets of GMPVideoi420Frame | complete, no variants found (GMPVideoi420FrameImpl read whole) |
| 2021925 | AggregateCapturer callbacks race stream removal | complete; CamerasParent read whole; see 3 for the capturer behind it |
| 2025512 | AsyncLogger start/stop | complete, no variants found |
| 2027154 | FrameRelay callbacks dangle after DeviceListener::Clone | complete, no variants found; our follow-up c4244a462f64 is right |
| 2027159 | DecodedStream calls main-thread-only APIs elsewhere | complete as to threads; leaves a functional bug, see above. AudioSink, AudioStream, GraphDriver, DeviceInputTrack and the statics of dom/media read |
| 2027687 | VideoCaptureCapability over IPC | variant: see 2 |
| 2027690 | cleanup of MediaTransport IPC | complete, read only the diff and the handler that it changes |
| 2028182 | VP9 SVC layer counts from a pref | complete; variant: see 4 |
| 2028526 | SpeechTaskChild::mActor after teardown | complete; weak leads in all platform services; speech recognition read whole, see 5 |
| 2029428 | portal signal subscription | complete, still applied |
| 2029443 | VP9 with several spatial layers | complete; our patch is gone since the libvpx update 6fc50303b5f4, because upstream libvpx has the fix in a wider form |
| 2029444 | size of the PipeWire cursor | complete, still applied |
| 2029447 | data race on the PipeWire cursor | complete, still applied |
| 2029703 | AutoOrtStatus copy | complete, no variants found (scan of releasing classes in dom/onnx, dom/media, widget, toolkit, xpcom, gfx, netwerk) |
| 2029760 | PipeWire buffer geometry | complete, still applied |
| 2029785 | D-Bus callbacks after destruction | complete, still applied; variant: see 1 |
| 2029894 | map offset added twice | complete, still applied |
| 2029899 | uninitialised string in RecvGetCaptureDevice | complete, no variants found |
| 2033275 | stream ids of another CamerasParent | complete, no variants found |
| 2034233 | nsAVIFDecoder clones AOM frames | complete, no variants found; the AOM path is still built, but off by default (`image.avif.use-dav1d`) |
| 2034786 | cleanup of ChromiumCDM IPC | complete; ChromiumCDMParent and ChromiumCDMChild read whole |
| 2034874 | wmf-clearkey PRETTY_FUNC | complete; variant: see 6. MFMediaEngineParent, MFMediaSource, the MFMediaEngine streams, MFCDMSession, MFCDMProxy and MFContentProtectionManager read whole, MFCDMParent half: one weak lead |
| 2038551 | CubebDeviceEnumerator singleton | complete; one weak lead (`speechd_cb`) |
| 2040112 | overflow in the size of the cursor bitmap | complete, still applied |

Not reached: `MFTEncoder`, the DXVA code and `MFCDMChild`; `GMPServiceChild`; the rest of the MediaTransport messages (2027690); H.264 reconfiguration (no OpenH264 in the test browser); field trials. `MediaFormatReader`, `MediaDecoderStateMachine` and `MediaManager` were only searched for calls across threads, not read whole. The random WebRTC test (`t-rtc-random.py`) ran only in the optimised browser, because the machine was too busy for the debug one.
