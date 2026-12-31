# gfx3: fixes in WebGL, graphics and media

Working copy `~/tmp/ffperf-wk/sec-gfx3`, branch `sec`, base 3e6740940888. Hashes are of that copy.

## Commits

1. 8d5e53131c3c Refuse WebGL uploads of surfaces that no client sends (gfx-layers-webrender 1)
2. d3a467cce037 Don't keep a WebGL image whose upload failed (gfx-canvas-image 1 and 2)
3. 2e0445e0f52b Clear the media fragment when the decoder goes away (media 1)
4. b0bfc83e16ca Taint captured media that was redirected through another origin (origin-policy-ipc 1)
5. 0bbf4100fb2a Hide the load error of media that another origin redirected to (new, sibling of the one before)
6. 0def27012119 Don't connect to a TURN redirect target that was refused (media 2)
7. 08d3a1e16803 Cherry-pick upstream libwebrtc commit 3aee3a8085 (media 3; author Johannes Kron)
8. 35d54dd364d2 Upload the right part of a large raw image with staging textures (weak lead, Windows)
9. 4f4d686ff995 Find the UV plane of an NV12 texture by the texture's height (weak lead, Windows, not compiled)
10. 3900f55a2236 Lock DWriteFontFileStream::Release from the decrement on (weak lead, Windows, not compiled)
11. e8aef87e381e Forget a layer's mask if there is no image for it (weak lead)
12. 683328fcc724 Release the data of an AV1 sample that dav1d refuses (weak lead)
13. 9eeaf61e7b98 Forget the ICE consent timer once it's canceled (weak lead)

The D3D and ANGLE parts of 1 and all of 9 and 10 are only compiled on Windows; nothing here compiled them.

## WebGL descriptors: who sends what

- `ClientWebGLContext::TexImage` is the only sender of `PWebGL::TexImage`. It sends a descriptor only if its type is in `uploadableSdTypes`, which the host gives it at creation; everything else becomes a shmem. So a smaller mask means a CPU upload, not an error.
- Accepted from a client now: Buffer with a shmem, CanvasSurface, GPUVideo, ExternalImage, MacIOSurface (macOS), SurfaceTexture (Android).
- Not accepted any more: D3D10, DXGIYCbCr, AndroidImageReaderImage, DMABuf, and a Buffer with an address. No honest sender found: decoded frames in the child are `SurfaceDescriptorGPUVideo`. The host still uploads these types when it finds them by its own, owner-checked lookup.
- A refused descriptor gives INVALID_OPERATION and a critical note, not `IPC_FAIL`.
- Same mistake elsewhere: none on Windows and Linux. WebGPU external textures take only a shmem and GPUVideo looked up with the content ID; `SharedSurfacesHolder::Get` checks the namespace; remote textures, canvas snapshots and the video bridge check the content ID.

## Left

- Android: `SurfaceTextureDescriptor.handle` can still be guessed, in WebGL and in PTexture. `RemoteDataDecoder` in the content process really sends it and there is no CPU fallback; it needs an owner in `GeckoSurfaceTexture`. macOS has the same with `SurfaceDescriptorMacIOSurface.surfaceId`.
- `FT_Load_Sfnt_Table` without the lock of the shared face (sibling of bug 2082006): real, but not small. The lock isn't recursive and `gfxFT2FontBase::GetFTGlyphExtents` calls `HasFontTable` while it holds it, so a lock in `FaceHasTable` would deadlock; `FT_Get_MM_Var` has the same gap.
- Only a compromised content process that crashes or hangs the compositor, upstream's design: `render_as_image` unwrap, asserts of the interner, `UpdatePlanes`, `EraseLayerState`, DMABuf fence, VRManager.
- `RemoteTextureTxnScheduler` erases by key: a rare race that only skips a wait; the safe fix risks a deadlock.
- `DispatchInputOnControllerThread` (Android, no caller outside tests) and the null `mAPZC` (null dereference only): widget/.
- `SwCompositor`'s i8 bands (window higher than 8128 px), swgl's clamp, font list rebuilds under workers, contract of `NVImage::SetData`, `ReadFileFragment` (only DirectWrite calls it): not reachable or not small.
- cbcr stride 0 in `PlanarYCbCrData`: refuted, `size.width > stride` rejects it.
- GMP `ExtractHostName`, STUN attributes after MESSAGE-INTEGRITY, `nr_ice_candidate_pair_start`, FFmpegAudioDecoder, Apple and Android media items, `FileBlockCache::Flush`, `EMEMediaDataDecoderProxy::Shutdown`: not reachable, unverified or a risk for interoperability.
- Weak leads of origin-policy-ipc.md are in docshell/, dom/ipc and netwerk/: not my directories.

## New

- `RenderDXGITextureHost::MapPlane` maps slice 0 and ignores `mArrayIndex` (read only; it matters only if a decoder's texture array reaches software WebRender).

## Tests

Builds: `sec-gfx3` (all commits, `exit 0`), `sec-gfx3-old` (the same tests, but the fixes in dom/canvas, HTMLMediaElement, ChannelMediaResource and nICEr reverted), `sec-fin` (base). The final build is of 9eeaf61e7b98; after the tested build only `midflight-redirect.sjs` and commit messages had changed. My extra copy `sec-gfx3-old` (here and on aclank) and `/tmp/gfx3-repro*` can go.

New tests, on both:

| Test | sec-gfx3 | without the fixes |
|---|---|---|
| gtest `WebGLTexImageDescriptors.*` (3) | pass | 1 fails, `RefusesBufferAtAnAddress` crashes the process, so the third doesn't run |
| gtest `WebGLTextureUploadInit.DescriptorTo3DTextureFails` | pass | fails |
| test_fragment_end_reset.html | pass | content process crashes |
| test_streams_capture_redirect_origin.html | pass | 3 assertions fail |
| test_media_error_redirect_redaction.html | pass | the new assertion fails |

- The new case in test_peerConnection_gatherWithStun300.html was NOT run: all WebRTC mochitests need twisted, cryptography etc. from PyPI, which would go into the virtualenv that all agents share on aclank. Instead: the TURN reproducer with a second, usable ALTERNATE-SERVER.
- gtests of WebGL, draw targets, AV1 and others: 266 ran, no failure. Two ICE suites (`WebRtcIceConnectTest`, `WebRtcIceGatherTest`) crash in their first test, with and without my nICEr changes, so they say nothing. Instead for the consent timer: two peer connections with a data channel stayed connected for 49 s (the consent timeout is 30 s).

Reproducers (`/tmp/gfx3-repro` on aclank, copies of those in /tmp/secvar2/work):

| Reproducer | sec-fin | sec-gfx3 |
|---|---|---|
| frag2.html | tab crashes | plays on |
| turn.py | TCP connection to 127.0.0.1:29954 | no connection |
| turn2.py (new: a usable target after the refused one) | connects to loopback only | connects to the usable target |
| gfx-canvas-image/repro (patches the content process's memory) | not run | not run; the new gtest covers the same path |
| media.html (redirect through another site) | captured stream readable, MediaRecorder gives data | SecurityError for both |

WebGL conformance manifests to run on the final build (`dom/canvas/test/webgl-conf/generated/generated-mochitest-…`), because commits 1 and 2 change every upload of an image, canvas or video:

- webgl1-core-conformance-textures, webgl1-ext-conformance-textures, webgl2-core-conformance-textures, webgl2-ext-conformance-textures
- webgl2-ext-conformance2-textures-{canvas, canvas_sub_rectangle, webgl_canvas, image, svg_image, image_data, video} and -image_bitmap_from_{blob, canvas, image, image_bitmap, image_data, video}
- webgl1-core-conformance-extensions, webgl2-core-conformance-extensions, webgl2-core-conformance2, webgl1-core-conformance-offscreencanvas, webgl2-core-conformance-offscreencanvas
- webgl2-deqp-deqp-functional-gles3-texturespecification

Media mochitests on `sec-gfx3` (labels gfx3-m*, base gfx3-b*): the whole directory can't be run, since every test that needs sound or MP4 waits for its timeout on aclank. Of the 50 or so tests that touch redirects, capture, errors, loads, fragments and EME, these don't pass, and each fails in the same way on `sec-fin`, with the same counts except for load_candidates (it hangs after 28 checks here, after 25 there): load, load_source, load_candidates, reset_src, streams_element_capture, streams_element_capture_mediatrack, cloneElementVisually_resource_change, eme_playback, eme_detach_media_keys, the WebAudio tests with media elements (4).

- midflight_redirect_blocked and eme_non_mse_fails pass or fail on both builds, depending on what ran before them: a fresh content process says "maybe" to audio/mp4 for about 300 ms and then "no" (`mp4.py`).
- So createMediaElementSource after a redirect was never heard or measured; it uses the principal of the same tracks as mozCaptureStream, which is tested.

WebGL mochitests on `sec-gfx3` (GL=1, llvmpipe; label gfx3-webgl): 97 tests: 88 pass, 3 are skipped, 6 don't pass. test_video_fastpath_vp8 and _vp9 pass; they fail unless a decoded frame is copied on the GPU, so that path still works with the smaller list of accepted surfaces. test_video_fastpath_mp4 times out (no H.264 there). Five more fail: etc1, pvrtc and provoking_vertex, which the driver lacks (`sec-fin` offers the same extensions), and has_rbab and renderer_strings, which ask about the driver; those two were not run on the base.

## What the owner could notice

- Media without `crossorigin` that went through another site's redirect, even if it ends on the page's own site: mozCaptureStream and MediaRecorder give a SecurityError, WebAudio should give silence, error messages are generic. That is how a direct cross-site load already behaves.
- WebGL: nothing expected. An unusual surface is copied by the CPU instead of the GPU.

## Doubts

- Windows: I compiled nothing of commits 1 to 13 there. The coordinator's cross-build has them, and MP4, VP9 and AV1 play in winvm. Not tried as far as I know: the D3D parts of commit 1 with video in WebGL, and the offset of commit 8 in use. Watch video in WebGL (VR players, maps with video) and pages under software WebRender after the first Windows build.
- Whether a Windows page ever sent D3D10 or DXGIYCbCr was only checked by reading.

## Follow-up: five more commits

On top of 9eeaf61e7b98:

14. 15f2224492be Keep the old WebGL image if an upload fails early
15. 4b2435470c80 Hide the load error of media if a later request was redirected
16. b183801dfffb Treat IPv4-mapped addresses like IPv4 ones in nICEr's checks
17. 6139b0bf2e2d Add a reference in QueryInterface of the font file streams
18. 5e8609707816 Log when a redirect taints the captured tracks of media

What the checks of the claims gave:

- 14: right. Only `BlitSd` can fail after it reallocated the image (when it falls back to a CPU upload of a canvas surface and that fails too), so it now forgets that one image itself. Real driver errors still forget the whole texture, as upstream does.
- 15: right. Without the fix, the page gets "NS_ERROR_DOM_MEDIA_METADATA_ERR (0x806e0006)".
- 16: right only with an HTTP proxy. A direct connection fails: our socket is bound to an IPv6 address, and Linux then refuses mapped targets, over TCP and UDP (tried in the browser, in a network namespace of its own). Windows should refuse them too, since its IPv6 sockets are IPv6-only by default and nothing changes that for these; I didn't try it. But an HTTP proxy was asked for `[::ffff:7f00:1]:29954`, and a proxy on 127.0.0.1 connected to it. `::ffff:0.0.0.0` got through in the same way, so the wildcard check has it as well.
- 17: right, and `gfxDWriteFontFileStream` (gfxDWriteCommon.h) had the same mistake. The other COM classes in gfx/ add a reference; the two font file loaders are singletons that aren't counted.
- 18: added.

Tests, on a build of these sources (`exit 0`):

- gtests `WebGLTex*:TransportAddr*:TurnClient*`: 32 ran, no failure. New: `WebGLTextureUploadInit.FailedUploadOfNewSizeKeepsOldImage`, `TransportAddr.IPv4MappedAddresses`. I didn't run these two without the fixes. The `TurnClient` ones do nothing without a configured TURN server.
- test_media_error_redirect_redaction.html passes; its new case fails on `sec-gfx3-old`. The three tests of capture and fragments pass. midflight_redirect_blocked fails on both builds in the same check (small-shot.m4a, see above).
- WebGL mochitests of uploads (large uploads, PBO, float, uninitialized data, fuzzing bugs, VP8 and VP9 fast path, toImageBitmap): 8 pass, 1 is skipped.
- TURN: with the fix the HTTP proxy isn't asked for the mapped addresses, and an ordinary redirect over IPv6 still works (`/tmp/gfx3c/turn6.sh`); turn.py and turn2.py as before.
- Windows: the objects of NativeFontResourceDWrite.cpp, gfxDWriteCommon.cpp and transport_addr.cpp compile on aclank without a warning (`sec-gfx3.win.sh`); not linked or run.
