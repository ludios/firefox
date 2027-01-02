# Group media-audio-webrtc

Files and lines are those of `/home/at/tmp/secaudit8-src` (3f28fee8843e). Scripts are in `/home/at/tmp/secaudit8/work/media-audio-webrtc/`.

## Findings

### 1. A content process can record the microphone and what other programs play, and the parent asks nobody (00e3aeb15b22 doesn't help on Linux)

- **Rating: CONFIRMED** (reproduced on Linux, optimised browser). [CP]. Loopback part: Linux. Microphone part: all platforms that use audioipc2 (Linux, macOS, Windows).
- **Severity guess: moderate.** It needs a compromised content process, and then gives it the microphone, or the sound of other programs (calls, other browsers), without a prompt and without the indicator. Cameras and screen capture have a check in the parent for exactly this case (`CamerasParent`, `HasCameraPermission`); audio input has none.
- **Original fix:** fork commit 00e3aeb15b22 ("audioipc2-server: refuse to record what other processes play"), from finding 7V1 of the seventh audit.
- **The variant:** `third_party/rust/audioipc2-server/src/server.rs`, `validate_stream_params` (line 366) refuses only one flag:

      // No client records what other processes play.
      && p.prefs & ffi::CUBEB_STREAM_PREF_LOOPBACK == 0

  cubeb-pulse never supported that flag (`third_party/rust/cubeb-pulse/src/backend/stream.rs`: "StreamPref::LOOPBACK unimplemented"). On Linux one records what is played from a *monitor source*, and `add_input_device` in `third_party/rust/cubeb-pulse/src/backend/context.rs` (line 439) lists those as ordinary `CUBEB_DEVICE_TYPE_INPUT` devices, without a look at `monitor_of_sink`.
- **Path:** content sends `ContextGetDeviceEnumeration(INPUT)` -> `DevIdMap::make_handle` gives it a handle for each source, monitors too -> `StreamCreate` with only `input_stream_params` and that `input_device` -> `validate_stream_create_params` accepts -> `StreamInit`, `process_stream_init`, `handle_to_id` -> `PulseStream::new`, `connect_record(device_name, ...)` -> the samples reach the content process through the shared memory of the stream. No step asks for a permission, a window or a principal. With the default device the same path records the microphone.
- **Reproduced:** `timeout 110 python3 t-monitor.py /home/at/tmp/secaudit8/ff/firefox 30832 30833`. It starts a private PulseAudio server with a sink "Speakers" that plays 440 Hz, and a source "Microphone" with 1000 Hz. A process script in the content process answers `getUserMedia:request` itself instead of asking the parent, as a compromised process would. Result: "Microphone" gives a peak at 1001 Hz, "Monitor of Speakers" one at 441 Hz, both with amplitude 0.5; `WebRTCParent` got no message, `showMicrophoneIndicator` is false.
- **Tried to refute:** no other check in `process_msg`, `process_stream_create`, `process_stream_init`, or in `AudioIPC` start-up in `CubebUtils.cpp`. The audits before mention it only as weak leads (first audit, Fixes/fe.md: "opening a microphone has no check for the window in the parent at all"; seventh, Findings/media-element-audio.md), and it isn't under "Known holes that are left". If you decide to leave the microphone part, it belongs in that list.
- **Upstream:** both parts; upstream doesn't have the check of the flag either.
- **Also without a compromised process:** monitor sources are in the list of microphones that the prompt offers ("Monitor of ..."). That is upstream's behaviour and the user's choice; Firefox's own loopback tests depend on it.
- **Fix:** small: have the server leave out sources with `monitor_of_sink` when it enumerates for a client and refuse their handles (keep them behind the pref `media.audio_loopback_dev` for tests). That isn't enough for the default device (handle 0): without a microphone, PulseAudio's default source is the monitor of the speakers, and `connect_record` without a name records it (shown with `parec` and PulseAudio 17, `pulsetest/rec.py`; not run in the browser). So the server must look up the default source too, and refuse it if it is a monitor. Complete: audioipc2-server refuses `input_stream_params` unless Gecko has told it that this client's process has a microphone grant; the parent knows that in `WebRTCParent` when the user allows the request, and for stored permissions from the permission manager, as `CamerasParent` does for cameras.

### 2. Web MIDI on Windows: closing an input during a SysEx message uses freed memory in the main process, or hangs

- **Rating: LIKELY.** Every line of ours is read; the unverified link is what Windows does in `midiInReset`/`midiInClose` with a callback that is still running. Not tested (Windows).
- **Severity guess: moderate.** Main process, and the freed memory holds a `Box<dyn FnMut>` that is called next. But the site needs the MIDI permission, and a device (or a virtual loopback port) that sends SysEx while the port closes. [WEB], Windows.
- **Original fix:** bug 2004652 (e99a6260dbfe, relanded as 6c5b18cb7d2b): CoreAudio called a listener after the function that owned its data had returned. Same mistake in another library that the browser gives a callback and a raw pointer.
- **The variant:** `third_party/rust/midir/src/backend/winmm/mod.rs`, `MidiInputConnection::close_internal`, holds `in_handle`'s lock while it resets, frees the SysEx buffers and closes:

      let in_handle_lock = self.handler_data.in_handle.as_ref().unwrap().0.lock();
      unsafe { midiInReset(*in_handle_lock); midiInStop(*in_handle_lock); }
      ... dealloc(lpData) ... let _ = Box::from_raw(self.handler_data.sysex_buffer.0[i]);
      unsafe { midiInClose(*in_handle_lock) };

  and `handler.rs`, `handle_input`, for a SysEx message on WinMM's thread waits for that same lock, and then goes on with what was freed:

      let in_handle = data.in_handle.as_ref().unwrap().0.lock();
      midiInAddBuffer(*in_handle, data.sysex_buffer.0[sysex.dwUser], ...);
      ...
      (data.callback)(data.message.timestamp, &data.message.bytes, data.user_data.as_mut().unwrap());

- **Path:** page calls `input.close()`, or its tab closes -> `PMIDIPort::Close` -> `midirMIDIPlatformService::ScheduleClose` -> `midir_impl_close_port` -> `MidirWrapper::close_port` -> `MidiInputConnection::close` -> `close_internal`. Any SysEx callback that starts while `close_internal` runs (not only a narrow moment: the whole reset, stop, unprepare and close) waits for the lock. Then `close` returns, `handler_data` (a `Box` whose address is the callback's `instance_ptr`) is dropped, and the callback reads the lock, the buffer pointers and the closure from freed memory.
- **Why it is a bug either way:** if Windows waits in `midiInReset` or `midiInClose` for a running callback, then the callback waits for the lock and `close_internal` for the callback, and the MIDI queue of the main process hangs. If it doesn't wait, it is the use after free. If Windows makes the callback on the closing thread, the lock lets it through (it is a `ReentrantMutex`): a partly filled buffer is queued again, `midiInUnprepareHeader` fails, which the code ignores ("Warning: Ignoring error"), and the buffer that the driver still has is freed.
- **Tried to refute:** no flag says that the port is closing; `handler_data` isn't reference-counted here (in the macOS backend it is an `Arc<Mutex<...>>`, in the ALSA backend the thread is joined, so those two have no use after free).
- **Upstream:** same (the fork changed nothing in midir).
- **Fix:** set an atomic "closing" flag first, and have `handle_input` return when it is set, before it takes the lock; call `midiInReset` without holding the lock; free buffers and `handler_data` only after `midiInClose` succeeded and the handler saw `MIM_CLOSE`. If that never comes, leak them.

### 3. A remote offer with two data channel sections moves the only data channel transceiver to the second one

- **Rating: CONFIRMED** (reproduced: debug assertion; in an optimised browser the negotiation fails). [WEB], all platforms.
- **Severity guess: low.** Content process only. I found no memory error in an optimised build.
- **Original fix:** bug 2014868 (f4cef2bfa7d6): the type of an m-section changed, and `SetLevel` was called on a transceiver that had a level already. Since rewritten.
- **The variant:** `dom/media/webrtc/jsep/JsepSessionImpl.cpp`, `GetTransceiverForRemote` (line 1792): for a data channel section at a level without a transceiver it takes the first data channel transceiver, without asking whether that one is in use at another level:

      for (auto& tx : mTransceivers) {
        if (tx.GetMediaTypeInfo().IsDataChannel()) {
          tx.RestartDatachannelTransceiver();
          transceiver = Some(tx);
          break;

  then `transceiver->SetLevel(level)`, which asserts `!HasLevel()`. `ParseSdp` and `ValidateRemoteDescription` don't refuse a second `m=application` section.
- **Effect:** debug: `Assertion failure: !HasLevel(), at dom/media/webrtc/jsep/JsepTransceiver.h:85`. Optimised: `setRemoteDescription` succeeds, `createAnswer` rejects with "OperationError: No transceiver for level 0"; after a rollback the connection works again.
- **Reproduced:** `timeout 100 python3 t-two-application.py BINARY 30830`, with `/home/at/tmp/secaudit8/ff/firefox` and `/home/at/tmp/secaudit7/ffdbg/firefox` (the debug browser sleeps after the assertion: kill it, and look in `run/prof*/out.log`).
- **Upstream:** same.
- **Fix:** take `tx` only if `!tx.HasLevel()`, and make a new, stopped transceiver for a further section so that the answer rejects it; or refuse such an offer in `ValidateRemoteDescription`.

## Weak leads

"Known" means that an earlier audit had it already, and it is still there.

- `GMPVideoDecoder::CreateFrame` (dom/media/platforms/agnostic/gmp/GMPVideoDecoder.cpp, 259-267): on 32-bit, a NAL length near 2^32 wraps `buf`, and the loop writes out of bounds. 64-bit is fine. Known (seventh audit), not fixed.
- `midirMIDIPlatformService`: `MidirWrapper::close_port` does `find(...).unwrap()`. If a device is unplugged and the list refreshed between `Open` and its `SetStatusRunnable`, that runnable marks the vanished port as open again, and closing it then panics in the main process. Narrow; [WEB] with the MIDI permission.
- midir, macOS: `MidiInputConnection::close` takes `user_data` out and only afterwards disposes of the port. A message that arrives in between reaches `user_data.as_mut().unwrap()` in `handle_input`, which panics inside CoreMIDI's callback: main process crash, no memory error. Dispose of the port first. WinMM's handler has the same `unwrap`.
- midir, macOS: `handle_input` slices `pdata[cur_byte..(cur_byte + size)]` without a check, so a truncated message (for example a lone 0x90 from another program's virtual source) panics in the main process. I don't know whether CoreMIDI ever passes one on.
- audioipc2-server, [CP]: panics that end the main process: an invalid device handle in `handle_to_id`, `process_register_device_collection_changed` before the setup message, a stream used before `StreamInit` ("uninitialized stream"). Known class; cubeb-pulse's `stream_name.unwrap()` with a missing or invalid name (stream.rs, about 1002) and the one without setup may be new cases.
- cubeb-coreaudio since 8434d491d78b, [CP], macOS: dropping a stream waits for its listener, and the listener waits for the content process to answer `DeviceChange`. A content process that doesn't answer can hold up the audio server's RPC thread, so sound in all tabs, until it ends. For an honest content process I found no deadlock: `AudioStream::ShutDown` destroys the stream without its monitor, and `AudioCallbackDriver::DeviceChangedCallback` takes no lock that the destroying thread holds.
- cubeb-coreaudio: the registry of valid pointers goes by address, so a late listener can find an entry that a new wait made at the same address. The three kinds of pair have the same size, and the write lands in the value or in padding: at worst one wait ends early.
- `CamerasParent`, [CP]: `FeasibilityDistance` with negative values reaches `MOZ_DIAGNOSTIC_ASSERT(requested >= 0)`, and `width * height` can overflow an int. Needs an allowed capture.
- `WebrtcTCPSocketParent::RecvAsyncOpen`, [CP]: checks the origin attributes of the proxy config, but not those in its `loadInfoArgs`, and a request without a config gets empty attributes.
- mDNS, [CP]: `RegisterMDNSHostname` accepts any UUID name with any address, so a process can answer for the name of another site's candidate if it knows it.
- `WebrtcGmpVideoEncoder::Encoded`: a forged frame type from the plugin ends in MOZ_CRASH. Content process only. Known.

## Ordinary bugs and simplifications

- `MediaBufferDecoder` doesn't check the result of `speex_resampler_init` (null dereference in the tab if out of memory), and `AsyncDecodeWebAudio` leaks the buffer if `task->Init()` fails.
- `CanvasCaptureMediaStream::Init` leaves its source track behind if the frame rate is negative (WebIDL code checks that first, as far as I can tell).
- `WebrtcGmpVideoEncoder::InitEncoderForSize` takes `unsigned short`: a frame 65536 wide would set up the encoder again for every frame (theoretical).
- CSP violations in worklets are blocked but not reported (TODO in WorkletThread.cpp).
- midir: a port that is unplugged while open leaves its connection in `connections` for good, and of two devices with the same name only the first is listed.
- Dead code: `MediaPacket::Serialize`, `Deserialize` and its `ParamTraits`, since media transport IPC was removed (2077172). `NrIceStunAddr` goes only from the parent to content now.

## Table

"Read" means the current code around the fix and its siblings, not only the diff.

| bug | what | verdict |
|---|---|---|
| 1988931 | UAF: iterator into `Graphs()` kept across `AddShutdownBlocker` | complete, no variants found (all users of `Graphs()` and callers of `GetInstance` read) |
| 2001637 | H.264 frames under 4 bytes in the GMP decoder | complete in the WebRTC path; the playback path has the 32-bit weak lead above |
| 2004652 | CoreAudio callbacks on freed memory (e99a6260dbfe, backed out, relanded as 6c5b18cb7d2b) | fix complete together with the fork's 8434d491d78b and 296ecae2d0c6; variant: see 2. Both landings have the same cubeb code. What the first changed in `coremidi` is only a deleted `.idea/.gitignore` and the checksum. `aggregate_device.rs`, all listeners in `mod.rs`, `coremidi`'s client, ports and packets, midir's CoreMIDI, WinMM and ALSA input, and dom/midi's parent side read; nothing compiled for macOS or Windows |
| 2012855 | CamerasChild callback left after a failed StartCapture | complete, no variants found (CamerasParent.cpp read whole) |
| 2014435 | fake video source copied options off-thread | complete, no variants found |
| 2014832 | channel count of decodeAudioData's resampler | complete, no variants found |
| 2014845 | PannerNode: NaN azimuth and elevation | complete, no variants found (every float-to-index conversion of Web Audio read with NaN and infinity in mind) |
| 2014860 | reentrancy in `registerProcessor` | complete, no variants found |
| 2014868 | JSEP: media type change of an m-section | variant: see 3 |
| 2014896 | PannerNode: NaN gain | complete, no variants found |
| 2014924 | STUN filter for TCP: underflow | complete; the filter is gone in the fork (196ecbe872a4), the UDP filter read |
| 2016105 | `mVolume` used on the main thread | complete, no variants found (sibling tracks skimmed) |
| 2016329 | CheckFrameData for GMP frames | complete, no variants found (files read whole) |
| 2016915 | CSP for worklets | complete, no variants found |
| 2017801 | unterminated strings in `NrIceStunAddr` | complete, no variants found |
| 2020617 | MediaPacket types over IPC | complete; dead code now |

Fork commits read as well, nothing wrong found: f2c3b0c6a713, 657f01bfb069, 5b768ec22e8a, 6a321646e90f, bfd04747cfd4, b02575707a02 (with bcfafdcea250 for cached and service worker documents), 3129a3f7d348, 203080013372, d0b3874cb378, e806669af196, 39b33149a159, 184ad0793ab9. 00e3aeb15b22: see 1.

Not examined: the rest of audioipc2's `ipccore.rs`, cubeb_oss.c, the AAudio and OpenSL backends beyond their data callbacks, midir's WinMM output, fork commits eaa0d3133809, 83fc5bfbc290 and d11dd805a80b. The ASan and debug builds of this audit weren't ready; finding 3 used the debug build of the seventh.
