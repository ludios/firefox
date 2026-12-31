# gfx4: fixes in WebGL, graphics and media

Working copy `~/tmp/ffperf-wk/sec-gfx4`, branch `sec`, base 3e6740940888. Hashes are of that copy. `sec-gfx4-old` is the base with only the new tests. Adapted reproducers: `~/tmp/secvar2-2026-12-26/gfx4-work/check/` (`run.sh COPY DIR CMD` on aclank, in `~/tmp/ffperf-wk/sec-gfx4-check/`).

## Commits

1. 8b1e0dbfb18a Lock the cache of glyph widths of a gfxDWriteFont (gfx-canvas-image 1)
2. 184edf46e40c WebGL: Fetch the right vertices for all columns of a matrix (gfx-canvas-image 2)
3. 1482813b752d WebGL: Don't filter in undefined texels in an sRGB blit (gfx-canvas-image 3)
4. f85d736d95f6 SWGL: Clamp the depth of fragments to 24 bits (gfx-layers-webrender 1)
5. 2647393e1ed3 Don't destroy a TextureClient that another thread is drawing to (gfx-layers-webrender 3)
6. e7f4265ebe77 WebRTC: Don't expose the address of a host candidate without a name (media 1)
7. 17eb5d63fd37 WebRTC: Keep the address out of the SDP with a candidate pool (new, found on the way)
8. 1c3a49445ba7 Don't let input pile up in SoundTouch (media 2)
9. a5c27a158408 Camera: Check the length of a frame against its stride (media 3)
10. 7afc5bcadfcf OTS: Limit the total work for a font (gfx-layers-webrender 2)
11. 1934ff49f963 WebRTC: Keep a peer reflexive address out of the SDP (follow-up 1)
12. b81191d9f0b8 Camera: Don't ask for padding after the last row of a frame (follow-up 2)
13. bab770e7157f Copy audio chunks for SoundTouch only if they are sliced (follow-up 5)
14. f7519426a8b6 WebRTC: Hide the address in icecandidateerror with a relay policy (follow-up 6)

No commit names one of the 211 pending commits. Commit 3 needs 2 (manifest), 7 needs 6 (test and context), 11 needs 7, 12 needs 9, 13 needs 8, 14 needs 6.

Three messages name a commit of this branch, so correct them if its hash changes: 11 names 17eb5d63fd37, 12 names a5c27a158408, 13 names 1c3a49445ba7.

## Follow-up (commits 11 to 14)

1. Default candidate in the SDP: right, fixed in 11. nICEr prefers a peer reflexive candidate as the default. With a second connection in the page, a NAT and a STUN server that doesn't answer, `c=` got 192.168.77.2 after 11 s, with mDNS names and with `no_host`; now `0.0.0.0`. `a=rtcp` didn't get it in my test.
2. Padding of the last row: right, fixed in 12.
3. NaN in SWGL's depth on ARM: dropped, the comment is true. NEON's min and max do keep the NaN, but the conversion to an integer after them makes it 0. Checked in the code that clang 23 generates with SWGL's flags (`fcvtzs` on aarch64, `vcvt.s32.f32` on armv7).
4. TextureClient after the shutdown of ImageBridge: dropped. The log line and the leak are real, but only happen while a process exits: in the parent process, or in content processes of builds that check for leaks. Release content processes exit before that. When the GPU process restarts, the thread of ImageBridge stays, and the destructor cleans up as usual. A destroy in Unlock() wouldn't close the gap either, because the thread ends right after the shutdown. By reading, not measured.
5. Copy of each AudioChunk: right, fixed in 13. `WriteChunk()` allocates in the same way, before and after, so this halves these allocations and doesn't end them.
6. `icecandidateerror` with a relay policy: right, fixed in 14. The check is now in `NrIceCtx::candidate_error()`, on the policy flags, and replaces the one for `no_host` in `OnCandidateError()`. With `proxy_only` I saw no such event at all, with or without a proxy, so it's not covered.

## Findings

- gfx-canvas-image 1 (DirectWrite glyph widths): fixed. The lock costs little: `gfxHarfBuzzShaper` has a cache of 256 widths in front, so it's only taken on a miss there, in Graphite shaping and in MathML. The width is measured outside the lock. No test: Windows only, and a race.
- gfx-canvas-image 2 (instanced draws, macOS with Intel): fixed for every column of a matrix, and also if all attributes are instanced, where the workaround was skipped. The test forces the workaround with an environment variable; without the driver bug it shows only that the workaround draws the right thing.
- gfx-canvas-image 3 (sRGB blit, macOS): fixed. By reading I found a stronger variant: the scissor of the page also clipped the internal copy, so whole undefined areas could reach the page. Fixed in the same commit.
- gfx-layers-webrender 1 (matrix3d hangs SWGL): fixed by clamping the depth to 0..1 when it's packed.
- gfx-layers-webrender 2 (slow fonts): fixed, it took few lines. One count for all glyphs of a CFF font, which includes operands (they weren't counted at all; CFF2 allows 513 for each operator), limit 128M. Noto Sans CJK VF with 65535 glyphs has 26.2M (4.6M operators). Nested components in glyf: limit 16M for a font.
- gfx-layers-webrender 3 (OffscreenCanvas in a worker and TextureClient::Destroy): fixed. The race is shown by reading: Lock() waits for a task on the ImageBridge thread, and ShutdownStep1 can run around it.
- media 1 (getStats): fixed, see below.
- media 2 (SoundTouch): fixed at both ends, slices of 65536 frames and a check of the size in the library.
- media 3 (PipeWire stride): fixed in `VideoCaptureImpl::IncomingFrame`, so for every caller.

## getStats and honest sites

- mDNS names: unchanged once a candidate has its name. Before that, `address` is null for some milliseconds; it was the real address before.
- Permission for the camera or microphone, or a host in `obfuscate_host_addresses.blocklist`: real addresses as before.
- TURN only: there are no host candidates; relayed and server reflexive addresses are never hidden.
- `RTCIceCandidatePairStats`: all candidates stay in the report with the same IDs, only `address` is null.
- `media.peerconnection.ice.no_host` (set by extensions): host and local peer reflexive addresses are hidden always, also with permission for the camera, because that is what the pref is for. Also in the selected pair and in `icecandidateerror`, which gave the address to pages with the permission.
- Relay only (`iceTransportPolicy: "relay"` or `media.peerconnection.ice.relay_only`): `icecandidateerror` has `null` as address and port, also with permission for the camera.

## Found on the way

- `iceCandidatePoolSize` of 2 or more with an audio or video transceiver, default prefs: `pc.localDescription.sdp` had the real address in `a=rtcp:` while the first candidate was announced. Any page could read it. Confirmed on `sec-fin` (`work/media/www/pool2.html`), fixed.

## Weak leads

Left, none looked serious.

## Reproducers

On aclank, `sec-fin` (without the fixes) against `sec-gfx4`:

| Reproducer | sec-fin | sec-gfx4 |
| --- | --- | --- |
| `ice.html` (getStats while gathering), default prefs | real address 92 times | `null` 96 times, else mDNS names |
| the same with `no_host` | real address in all 119,588 results | only `null` |
| `pool2.html` (candidate pool, SDP) | `a=rtcp:... 192.168...` 12 times | only `0.0.0.0` and names |
| `t5.py` (matrix3d) | no paint for 5 s, Renderer thread busy, also after leaving the page | every page painted |
| `t6.py` (`f24.otf`, `t200.ttf`) | repaint after 7939 and 6690 ms | both refused, repaint after 21 and 7 ms; `plain.otf` and `t0.ttf` still load |
| `st.py 768000 1 120` (SoundTouch) | content process dead after 62 s, out of memory | 1.2 GB, stable for 100 s |
| `matrix(3)` with `MOZ_WEBGL_WORKAROUND_FIRST_AFFECTS_INSTANCE_ID=1` | 255,0,255,255 | 255,255,255,255 |
| `blit()` with softpipe and GL 4.1 | 57600 of 65536 pixels green | all green |

Not reproduced: the glyph width race (Windows), the TextureClient race (only the gtest), the PipeWire stride (only the gtest).

## Tests

Build `sec-gfx4` on aclank, with the first ten commits. `sec-gfx4-old` is the base with only the new tests.

New tests, all fail on `sec-gfx4-old` for the expected reason and pass on `sec-gfx4`:

- gtests `AudioDecoderInputTrack.FillsTimeStretcherWithSlicesOfLargeChunk` (4192895 samples in SoundTouch instead of at most 1048576), `Layers.TextureDestroyDuringLock`, `VideoCaptureTest.IncomingFrameChecksLengthWithStride`
- WPT `mdns-candidate-obfuscation.html`: four new subtests. The old build shows 192.168.77.2 in stats, in `a=rtcp`, in the selected pair and in `icecandidateerror`.
- mochitests `test_webgl2_draw_first_instanced_attribs.html`, `test_webgl2_blit_srgb_subrect.html`, `test_font_sanitizer_limits.html`
- reftest `matrix3d-overflow-depth.html`: on the old build the Renderer thread was at 99 % for 8 minutes, until I stopped it.

Existing tests on `sec-gfx4`:

| Tests | Label | Result |
| --- | --- | --- |
| gtests for audio track, camera, layers, textures (52) | gfx4-gt | pass |
| WPT webrtc, webrtc-stats, _mozilla/webrtc, playing-the-media-resource, preserves-pitch, css-fonts/variations (339 files) | gfx4-wpts | 6 files unexpected (22 results), the same on `sec-gfx4-old` (mp4, WebGL, no audio device, screen sharing, a font) |
| `dom/canvas/test/webgl-mochitest` with OpenGL (96) | gfx4-gl | 6 files fail (14 results), the same on `sec-fin` (extensions and strings of llvmpipe, mp4) |
| `dom/canvas/test/mochitest.toml`, `gfx/tests/mochitest` | gfx4-moch-canvas | 4 files fail: `test_font_whitelist.html` also on `ipc` and `sec-fin`; the other three need OpenGL and pass with it |
| OffscreenCanvas mochitests with OpenGL | gfx4-off | pass |
| reftests `gfx/tests`, `transform`, `transform-3d`, `font-*` | gfx4-refs | 24 failures in `font-face` and `font-matching`, the same 24 as in g3-r4 and g3-s4 (system fonts) |
| WebRTC mochitests about stats, ICE, mDNS and TURN (19) | gfx4-rtc | 17 pass, also a connection that only works through TURN (`basicAudioNATRelay`); 2 are disabled in the manifest |
| mochitests about playback rate and media element sources (7) | gfx4-rtc | 4 files fail, the same on `sec-gfx4-old` (3 need mp4, `test_captureStream_audioLoopBack.html` a loopback device) |
| `preserves-pitch.html` with a PulseAudio null sink | check/work/pitch | pass on both builds |

Follow-up, on a build of `sec-gfx4` with all 14 commits unless noted:

| Tests | Label | Result |
| --- | --- | --- |
| `prflx.html` (reproducer for 11; build with 1 to 12) | check/work/wptpage | address on `sec-gfx4-old`, `0.0.0.0` on the new build; the control with real addresses still shows it |
| `iceerror.html` (reproducer for 14) | check/work/wptpage | address with both relay settings on the build with 1 to 12, `null` on the new build; the controls still show it |
| WPT `mdns-candidate-obfuscation.html`, `RTCPeerConnection-onicecandidateerror.https.html` | gfx4-wpt4 | pass, with `sectest-lan.sh`; without a network the second one times out |
| gtests `VideoCaptureTest.*`, `AudioDecoderInputTrack.*`, `Layers.*` (14; build with 1 to 12) | gfx4-gt2 | pass |
| gtests `AudioDecoderInputTrack.*` | gfx4-gt3 | pass |
| gtests `WebRtcIceGatherTest.*CandidatePool*` | gfx4-gt5 | pass (14 tests) |
| WebRTC mochitests about stats, ICE, mDNS and TURN (10; build with 1 to 12) | gfx4-rtc2 | pass |
| `test_peerConnection_gatherWithSetConfiguration.html`, `test_peerConnection_basicAudioNATRelay.html` | gfx4-rtc3 | pass |

The ICE gtests crash without a network, also on an older build (`gfx3-old-gtest.log`), so `gtest1.sh` can't run them. `gfx4-work/gtest1-lan.sh` gives them a dummy interface.

Windows: `gfxDWriteFonts.obj` and `TextureClient.obj` compile with the clang-cl build (`sec-gfx4.win.sh`), without a warning, with `-Wthread-safety`. macOS: the changed WebGL code is common code.

Not run: WebGL conformance tests (see below), anything on Windows or macOS, a real PipeWire camera.

mDNS doesn't work on aclank's own network, because the firewall drops UDP 5353; every WebRTC connection between mDNS names times out there, with or without fixes. `gfx4-work/sectest-lan.sh` is `sectest.sh` in a network namespace with a dummy interface, a null audio sink and the TURN server for the WebRTC mochitests. The first round couldn't run these mochitests, because `mach` installs Python packages from PyPI for them; the script uses a Python from Nix instead, only inside the overlay.

## WebGL conformance manifests to run

In `dom/canvas/test/webgl-conf/generated/`, prefix `generated-mochitest-`:

- `webgl2-core-conformance2.toml` (blits, instancing, vertex-id)
- `webgl1-core-conformance-extensions.toml` (ANGLE_instanced_arrays)
- `webgl1-core-conformance-attribs.toml`
- `webgl2-deqp-deqp-functional-gles3-framebufferblit.toml`
- `webgl2-deqp-deqp-functional-gles3-draw.toml`
- `webgl2-deqp-deqp-functional-gles3-vertexarrays.toml`

The changed code only runs with the workarounds for macOS. On Linux it's reached with `MOZ_WEBGL_WORKAROUND_FIRST_AFFECTS_INSTANCE_ID=1` for the draws and `MESA_GL_VERSION_OVERRIDE=4.1` for the blits, so a run with these two in the environment says more than one without.

## Behaviour changes

- `getStats()` has `null` as the address of a local host candidate for some milliseconds, until it has its mDNS name. With the pref `media.peerconnection.ice.no_host` (set by extensions) it stays `null`, also for sites with permission for the camera.
- A web font that needs more than 128M charstring operators and operands or 16M nested components is refused; the largest honest font I found needs 26M.
- A camera frame from PipeWire whose stride is smaller than a row, or whose buffer is too short for its stride, is dropped. The padding after the last row may be missing.
- `drawArraysInstanced` with `first > 0` uses the workaround on macOS with Intel in more cases, which costs some GL calls for each draw.
- An sRGB to linear blit with scaling copies the whole source on macOS, not only the rectangle.

## Doubts

- The driver bugs of fixes 2 and 3 exist only on macOS. The tests show the workarounds on Mesa.
- Fix 5 leaves a texture that is locked during the shutdown of ImageBridge to its destructor. If that comes after the end of the ImageBridge thread, it logs "Texture deallocated too late during shutdown" and leaks the data, while the process exits (see follow-up 4).
- Fix 9 changes `third_party/libwebrtc` without a `moz-patch-stack` entry; a vendor update would drop it.
- Fix 10 bounds the work for one font, not for a page. Until the limit it takes 0.5 s (charstrings) or 0.2 s (components), and a page can load many fonts.
