# media-element-audio: findings (seventh audit)

Tree: /home/at/tmp/secaudit7-src.

## 1. WASAPI loopback stream forgets `has_dummy_output` at a reconfigure: heap buffer overflow in the parent process

- **Rating:** CONFIRMED by reading every link (not run: Windows only).
- **Severity guess:** sec-moderate/high. [CP], Windows only; needs the default output device to change or the session to be disconnected (headphones, Bluetooth profile, format change) while the stream runs. The write is in the parent process (audioipc2-server runs there).
- **Original fixes:** 2027239 (71bb82b81be1, untrusted sizes in audioipc), 2029067 and 2029281 (channel counts that the backend doesn't check): stream parameters from the content process that a backend trusts.
- **Where:** `media/libcubeb/src/cubeb_wasapi.cpp`, `setup_wasapi_stream` (l.2644) and `refill` (l.1067).

      stm->has_dummy_output = false;
      if (!has_output(stm) &&
          stm->input_stream_params.prefs & CUBEB_STREAM_PREF_LOOPBACK) {
        stm->output_stream_params.rate = stm->input_stream_params.rate;
        stm->output_stream_params.channels = stm->input_stream_params.channels;
        stm->output_stream_params.layout = stm->input_stream_params.layout;
        ...
        stm->has_dummy_output = true;

  `has_output()` is `output_stream_params.rate != 0` (l.948). `close_wasapi_stream` doesn't reset `output_stream_params`, so the second `setup_wasapi_stream` of the same stream sees `has_output()` true and leaves `has_dummy_output` false: the dummy output is now a real one. Its `format` was never copied, so it is still the default `CUBEB_SAMPLE_FLOAT32NE`, while `bytes_per_sample` is that of the input (2 for S16NE). `refill` then does, in a buffer of `out_samples * 2` bytes:

      if (has_output(stm) && !stm->has_dummy_output && volume != 1.0) {
        long out_samples = out_frames * stm->output_stream_params.channels;
        ...
        switch (stm->output_stream_params.format) {
        case CUBEB_SAMPLE_FLOAT32NE: {
          float * buf = static_cast<float *>(dest);
          for (long i = 0; i < out_samples; ++i) { buf[i] *= volume; }

  which reads and writes up to 100% past the end of `mix_buffer` (a heap vector) or of the WASAPI buffer, multiplying each float by a volume that content chooses.
- **Path:** compromised content process → audioipc `StreamCreate` with only input params: S16NE, `prefs = LOOPBACK`, default device (`validate_stream_create_params` in audioipc2-server/src/server.rs checks format, rate and channels, not `prefs`) → `StreamInit` → `cubeb_stream_init` → `wasapi_stream_init` → first `setup_wasapi_stream`, which makes the dummy output → `StreamSetVolume(0.5)` (cubeb.c checks only the range) → `StreamStart` → the default device changes → `wasapi_endpoint_notification_client::OnDefaultDeviceChanged` sets `reconfigure_event` → render loop: `close_wasapi_stream`, `setup_wasapi_stream` → `refill_callback_duplex` → `refill`.
- **Tried to refute:** no other place resets `output_stream_params` or sets the format (rg over the file); the server's check `frames > nframes` doesn't help since the callback returns exactly `nframes`; cubeb.c's `cubeb_stream_init` refuses nothing about LOOPBACK. Gecko itself never asks for LOOPBACK (rg over dom/media), so a web page can't reach it.
- **Besides:** after such a reconfigure the callback gets a non-null output buffer although the client opened only an input.
- **Upstream:** same (file identical to origin/main 249bbe33a9a0).
- **Fix:** in `setup_wasapi_stream`, reset what the dummy set before testing: `if (stm->has_dummy_output) stm->output_stream_params.rate = 0;`, and copy `format` too. In audioipc2-server, refuse or mask `prefs` that Gecko doesn't use (LOOPBACK; also lets a compromised content process record what the system plays).

## 2. cubeb JACK: an error of the data callback on an S16 stream makes `s16ne_to_float` write 2^64 samples: heap overflow in the parent process

- **Rating:** CONFIRMED, reproduced under ASan with the tree's `cubeb_jack.cpp` and a fake libjack (`/home/at/tmp/secaudit7/work/media-element-audio/jack/build.sh`, then `timeout 20 ./t`; `./t f` runs the same with a float stream). The float stream writes out of bounds as well, which this test hides because its port buffer is a global; `jack2/` next to it has one on the heap, and there ASan reports the write in `cbjack_deinterleave_playback_refill_float`.
- **Severity guess:** sec-moderate, as upstream rated 2029281: [CP]; only builds with `--enable-jack` (Arch, Debian, Fedora, NixOS; not Mozilla's) that use the JACK backend (pref `media.cubeb.backend`, or PulseAudio missing). It always ends in a crash, but other threads of the parent run while the heap is being overwritten.
- **Original fix:** 2029281 (3c3b772134a3): the same file trusted the channel count.
- **Where:** `media/libcubeb/src/cubeb_jack.cpp`, `cbjack_deinterleave_playback_refill_s16ne` (l.600-623).

      done_frames = cubeb_resampler_fill(...);
      s16ne_to_float(stream->context->out_resampled_interleaved_buffer_float,
                     stream->context->out_resampled_interleaved_buffer_s16ne,
                     done_frames * stream->out_params.channels);

  `s16ne_to_float` takes a `size_t n`; `done_frames` is `CUBEB_ERROR` (-1) when the callback fails, so `n` is 2^64 - channels. The check for `done_frames < 0` comes only at the end of the function. The buffers lie in the calloc'ed `cubeb` context, before its streams with their callback pointers.
- **Path:** compromised content process → audioipc `StreamCreate` with format S16NE, 1-8 channels → `StreamInit`, `StreamStart` → JACK thread of the parent: `cbjack_process` → `cbjack_deinterleave_playback_refill_s16ne` → `cubeb_resampler_fill` → passthrough resampler → `data_cb_c` of audioipc2-server → content closes its end of the callback connection or answers with a negative or too large frame count → `data_callback` returns `CUBEB_ERROR`.
- **Tried to refute:** Gecko's own streams are all float (AudioStream, GraphDriver, CubebInputStream), so an honest content process that merely crashes doesn't get there. The server's checks are what returns the -1. That only holds for `s16ne_to_float`: both versions of the function then fill the rest of each port buffer with silence, `for (long f = done_frames; f < needed_frames; f++)`, which starts at -1. So they write one 0.0f in front of each port buffer (JACK's shared memory), and for float streams that happens whenever the content process goes away while it plays.
- **Upstream:** same (file identical to origin/main).
- **Fix:** in both functions, treat `done_frames < 0` right after `cubeb_resampler_fill`: silence for the whole buffer, then the error state. Converting only `if (done_frames > 0)` isn't enough.

## 3. cubeb-coreaudio: the listeners of streams and of the context don't have the protection against late callbacks that bug 2004652 gave the other three

- **Rating:** LIKELY. Not verified: whether `AudioObjectRemovePropertyListener` can return while a listener call is still running or queued. Upstream's own code says so for three other listeners (below); no Mac here.
- **Severity guess:** sec-moderate. Use after free in the parent process on macOS; race between the end of a stream and a change of the audio device. A page decides when streams end, and can also cause a device change itself (starting the microphone of a Bluetooth headset changes its profile).
- **Original fixes:** 2028896 (7c45d530f240, sec-high: the mutex of the aggregate device's listener was freed while locked), which was a regression of 2004652 (6c5b18cb7d2b): a listener that is called after its removal uses its freed user data.
- **Where:** `third_party/rust/cubeb-coreaudio/src/backend/mod.rs`. `set_buffer_size_sync` and the two listeners in `aggregate_device.rs` go through `with_sync_callback_ptr` and `SYNC_CALLBACK_REGISTRY` ("Unregister blocks if callback is in-flight", "Safe to drop: callback has either completed or will exit early"). These don't: `audiounit_property_listener_callback` (l.1079), whose user pointer is the `AudioUnitStream`, and `audiounit_collection_changed_callback`, `audiounit_default_device_changed_callback` (l.2152, 2198), whose user pointer is the `AudioUnitContext`:

      let stm = unsafe { &mut *(user as *mut AudioUnitStream) };
      let addrs = ...;
      if stm.switching_device.load(Ordering::SeqCst) {
      ...
      device_changed_callback(stm.user_ptr);
      ...
      stm.reinit_async();   // clones stm.queue

- **Path:** `cubeb_stream_destroy` → `AudioUnitStream::drop` → `destroy` on the stream's queue: `uninstall_system_changed_callback`, `uninstall_device_changed_callback` (`AudioObjectRemovePropertyListener`) → the box is freed; at the same time the HAL's notification thread is inside `audiounit_property_listener_callback` for the default-output, data-source or is-alive property. The stream's `destroy_pending` and the queue's `should_cancel` flag protect only the tasks that the listener posts, not the listener itself.
- **Upstream:** same (the fork has no change in this crate).
- **Fix:** register the stream's (and context's) pointer in the same registry for as long as a listener is installed, and run the body of the three callbacks in `with_sync_callback_ptr`; take care that the stream's destructor doesn't hold the registry's lock while it waits for the queue.

## Ordinary bug (not security): `setValueCurveAtTime` can hang the graph thread for ever

- CONFIRMED, reproduced: `python3 /home/at/tmp/secaudit7/work/media-element-audio/t-curve.py` (rendering of 1 s with `setValueCurveAtTime(new Float32Array(104), 0, 1.236)` at 44100 Hz never ends and keeps a core busy; lengths 103 or 1.2 s take 1-3 ms). [WEB], no sound needed; the same loop runs on the realtime graph thread. Upstream has the same file.
- `dom/media/webaudio/AudioEventTimeline.cpp`, `AudioTimelineEvent::FillFromValueCurve`: when a tick lies exactly on a node of the curve, `floor(stepPos)` can round down to the node before; then `fillEnd` equals `fillStart`, an empty span is filled, and the `for` loop makes no progress.
- Fix: make `fillEnd` at least `fillStart + 1`.

## Weak leads

- `WebVTTListener::OnStopRequest`/`OnCue`/`ParseChunk`: script run by `mParserWrapper->Flush()` can null `mElement`/`mParserWrapper`; null dereference.
- `HTMLMediaElement::FireTimeUpdate`: `mDecoder->SetFragmentEndTime()` after `Pause()` without a null check (probably unreachable).
- `HTMLMediaElement::ChangeDelayLoadStatus` re-entered from a load event leaves `mLoadBlockedDoc` null while `mDelayingLoadEvent` is true (functional, null dereference later).
- `MediaStreamTrackSource::{MutedChanged,OverrideEnded,PrincipalChanged,ConstraintsChanged}`: no null check of the cloned `WeakPtr<Sink>`s (null-pointer virtual call).
- `ChannelMediaResource::UpdatePrincipal` iterates the live `mSharedInfo->mResources` while a load event can run (bounds-checked: safe crash).
- `AutoTracer`'s template constructor leaves `mBuffer` uninitialised when tracing is off; if tracing starts within the scope, the destructor logs it.
- `DelayBuffer::NextBlock`/`EnsureBuffer`: division by zero after an allocation failure.
- `nsSpeechTask::DispatchErrorImpl` uses `mUtterance` after `OnEnd` without a local reference (cycle-collected, so not freed at once); `nsSynthVoiceRegistry::SpeakUtterance` doesn't check `mSpeechSynthChild` for null.
- `wasapi_stream_start` has an XASSERT(output_client || input_client): parent crash when a stream is started after a failed reconfiguration.
- audioipc2-server: the parent asks nobody before it gives a content process microphone or LOOPBACK capture.
- A NaN volume passes `cubeb_stream_set_volume`'s range check.
- cubeb-coreaudio `audiounit_default_device_changed_callback` copies one address, then makes a slice of `in_number_addresses`.
- cubeb-pulse `register_device_collection_changed` writes the callback fields without the mainloop lock and `update_collection` unwraps them (parent panic); its LOOPBACK check is `==`, not a flag test (functional).
- cubeb JACK: `cbjack_process` reads a stream's ports before it takes the stream's mutex, racing `cbjack_stream_destroy`.
- audioipc2: the shared memory's memfd isn't sealed, so a compromised content process can truncate it: SIGBUS in the parent (crash only). `assert_eq!(magic)` and `assert!(n <= MAX_MESSAGE_LEN)` also let it crash the parent.
- cubeb sndio: an error path frees `pbuf` instead of `rbuf` (unreachable); aaudio: a reinit resets the volume to 1.0 (functional).
- `MediaTrackGraphImpl::PlayAudio` (`dom/media/MediaTrackGraph.cpp`) calls `output.Mix(mMixer, ...)` inside its `while (t < mStateComputedTime)` loop, with the accumulated `output`. If a track with an audio output were blocked for only a part of the interval, the second `AudioMixer::Mix` (which only MOZ_ASSERTs `aFrames == mChunk.mDuration`) would write past the mixer's buffer. Not reachable today: only ForwardedInputTrack, CrossGraphReceiver and the AudioDestinationNode's track get audio outputs, and none of them ends in the middle of an interval. Hardening: move the call after the loop.
- `MediaStreamTrack`'s constructor: for a destroyed input track, `MediaTrackGraph::GetInstanceIfExists(..., DEFAULT_OUTPUT_DEVICE)` can return null, which only a diagnostic assert checks (null dereference).
- cubeb ALSA: `alsa_stream_destroy` has only a C `assert` (off in release) that the stream is stopped; a running one would be a use after free. Not reachable: the Rust wrapper `wrapped_cubeb_stream_destroy` (cubeb-core) always calls `cubeb_stream_stop` first, and that waits for the callback.

Dead code, could go: the window-capture part of `MediaTrackGraph` (`RegisterCaptureTrackForWindow`, `CreateAudioCaptureTrack`, `mCaptureTrackSink`) has no callers any more.

## Every bug in the group

Unless it says otherwise: I read the fix, its place in the tree (all of the fixes are still there, also in the vendored copies), the callers, and the siblings named.

| Bug | What it was | Result |
|---|---|---|
| 1897052 | a track that wasn't in the list that its suspend count names stayed in the graph's other list after its removal | complete, no variants found (MediaTrackGraph.cpp read nearly whole; no bug file, so judged from the diff and the code) |
| 2021157 | three parts: telemetry for media errors | not security (looked only at the titles and file lists) |
| 2021222 | speech synthesis went on after the page was left | complete, no variants found |
| 2024424 | `mozreportmediaerror` was dispatched synchronously in the middle of decoder code | complete, no variants found (every trusted-event dispatch in dom/media listed; weak leads on `MediaStreamTrackSource` and others) |
| 2024470 | `SpeechSynthesis::Cancel`, `nsSpeechTask::Cancel`: event handlers could free `this` | complete, no variants found |
| 2024771 | the same in `nsSpeechTask::Pause` and `Resume` | complete, no variants found (weak lead: `DispatchErrorImpl`) |
| 2024774 | `nsSynthVoiceRegistry::RemoveVoice` used a voice that it had just removed | complete, no variants found |
| 2025427 | `BaseMediaResource`: changing the load flags moved the channel to another load group, and events of that could free the resource | complete, no variants found (weak leads: `ChangeDelayLoadStatus`, `UpdatePrincipal`) |
| 2025475 | `MediaSession`'s listeners stayed connected after its destruction | complete, no variants found |
| 2025483 | `AudioBufferSourceNode`: failures of the speex resampler were ignored | complete, no variants found (also read: the other users of resamplers in dom/media) |
| 2025488 | FFmpeg's log formats contain `#`, which Mozilla's printf didn't consume, so that arguments were misread | complete, no variants found (`%a`, `%lc`, `%I64d` still aren't understood, but no caller found that passes them) |
| 2025492 | `ImageDecoder::CheckOutstandingDecodes`: resolving a promise with a dictionary runs script (`then` getter), which can close the decoder | complete, no variants found (all value resolutions in dom/media outside webrtc/ and tests listed, and the code after those with an object read; also the new partial-frame code) |
| 2025505 | `ImageDecoder::Close` could free itself | complete, no variants found |
| 2025511 | `AsyncLogger`: length of a formatted message wasn't limited to its buffer | complete, no variants found |
| 2025512 | `AsyncLogger`: start and stop of its thread raced | complete, no variants found (weak lead: `AutoTracer`) |
| 2025949 | `TextTrackManager::HonorUserPreferencesForTrackSelection` held a raw track while events ran | complete, no variants found |
| 2027152 | `ImageDecoderReadRequest::Destroy` and a second `ImageDecoder::Close` from cancel callbacks | complete, no variants found (WebCodecs decoder and encoder templates read as well) |
| 2027239 | audioipc: frame sizes and counts from the other process weren't checked against the shared memory | the fix is complete; variant: see 1 and 2 (stream parameters and error returns that the backends trust) |
| 2028896 | cubeb-coreaudio: a mutex was freed while a listener held it (regression of 2004652) | the fix is complete; variant: see 3 |
| 2029067 | cubeb resampler: latency in frames wasn't divided by the channel count in a fixed buffer | complete, no variants found in the resampler; see 1 and 2 for the backends |
| 2029281 | cubeb JACK: channel count above the number of ports | the fix is complete; variant: see 2 |
| 2029440 | `TextTrackManager`: cue events could free the manager in `MaybeRunTimeMarchesOn` | complete, no variants found |
| 2029800 | `AudioData` constructor ignored a failed `StealArrayBufferContents` | complete, no variants found (every other caller in dom/media checks it: `ImageDecoder`, `EncodedAudioChunk`, `decodeAudioData`; `CopyTo` read) |
| 2029809 | profiler labels pointed into temporary strings | complete, no variants found (all non-literal labels in the main directories listed) |
| 2030201 | cubeb-pulse: operations cancelled or still running at teardown could call back into a freed context | complete, no variants found (restricted bug without a file, so judged from the diff and the code) |
| 2030467 | `ImageDecoder`: destroyed with decodes outstanding, null dereference | complete, no variants found |

## Not examined, or only partly

- No run with a real or PulseAudio device, and none on Windows, macOS or Android; finding 1 and 3 rest on reading. The ASan build of the browser wasn't there yet; findings 1-3 can't be reached from a page in it anyway.
- `cubeb_opensl.cpp` (Android before AAudio) and `cubeb_oss.c` (BSD, `--enable-oss`): not read, except `oss_stream_destroy`.
- MediaSource: only the events and promises of `SourceBuffer`, `MediaSource` and the lists; not `TrackBuffersManager` and the demuxers.
- `AudioContext.cpp` after `CloseInternal` (muting, memory reports): not read.
- `dom/media/webrtc`: only what the graph and the audio input share with it; its promise resolutions weren't listed.
