# Fixes of the agent gfx

Working copy `~/tmp/ffperf-wk/s6-gfx`, branch `sec`. Scratch files `~/tmp/secaudit7/work/fix-gfx/` (fonts, survey, drafts, `repro-unfixed.txt`, `repro-fixed.txt`).

## Commits, in order

- ee2983ba78bc Clear the surface before a WebGL canvas is read into it (6I1)
- 51b01a35ccd7 Notice a lost WebGL context when its reset status can't be read (new, see below)
- 8f89a42ef10c Check for a lost WebGL context more than once (6I1)
- 293fe5c661f3 Don't crash on copies to a LUMINANCE or ALPHA texture (7N1)
- fd8347698840 WebGPU: Don't panic on errors that a page can cause (7N2, 7N3)
- 91042a3c0942 OTS: Refuse CFF fonts with ambiguous Private DICTs (7M1)
- 4fdd1e73a4ca Hold a reference to the texture forwarder while using it (7P1)
- 4858384830e1 Wayland: Guard the DRM format of the root layer with a lock (7P2)
- b8fa5266fb26 DMABufSurface: Make room for the modifiers of all planes (7P3)
- f18087938283 DMABufSurface: Don't return a surface whose readback failed (6I2)
- 584aa5cbfe46 WebGPU: Keep the semaphore of the last successful submission (7N4)
- 510f594f7031 Don't crash on D3D11 video frames with an sRGB color space (7N5)
- c158037bd217 Ignore malformed character maps from content processes (7Q1)
- c48363b9abfb Guard the system font options with a lock (7Q2)
- 608078503484 WebRender: Don't panic on glyph or font indices that are too large (7Q3)
- ffaa22a7c518 Don't crash on WOFF2 fonts when there is no sandbox for them (7Q3)
- 42051d97e0af ICO: Prefer an entry that is large enough over one with more colors (ordinary bug)

## Notes on each finding

- 6I1, old memory: "Clear the surface before a WebGL canvas is read into it". The surface is zeroed, because a lost context reports no error that we could return.
- 6I1, no event: "Check for a lost WebGL context more than once". Clearly right: 8b7b0903cc85 had the ClearTimer() call, d04fb7be7cb2 (bug 1477756) dropped it in a big refactoring and left the function without a caller.
- New, found while testing 6I1: **a page can crash the browser after its WebGL context was lost.** Once a GL error has told GLContext that it is lost, MakeCurrent() refuses it, and glGetGraphicsResetStatus() asks whichever context is current (e.g. the accelerated 2D canvas). If that one wasn't reset, CheckForContextLoss() does nothing, and WebGLContext::GetError() calls itself until the stack overflows, in the parent process on Linux (core dump: GetError frames without end). The code is from 2018 (4514a08257d7, bug 1492580), upstream has it too. A page needs a GPU reset that hits only its context, one draw call after it, another GL context in use, and getError(). Fixed in "Notice a lost WebGL context when its reset status can't be read". The reason is then "unknown", so the page may restore such a context, even if it was guilty.
- 7N1: "Don't crash on copies to a LUMINANCE or ALPHA texture". Also the third crash in the same function (temporary framebuffer incomplete, i.e. no memory).
- 7N2, 7N3: "WebGPU: Don't panic on errors that a page can cause". Went through all other panics, unwraps and asserts in server.rs: nothing else that a page can reach.
- 7M1: "OTS: Refuse CFF fonts with ambiguous Private DICTs". Two more variants of the same kind found and refused: a Font DICT without a Private operator, and a Private DICT with two Subrs operators. Recorded as gfx/ots/ots-cff-dicts.patch in moz.yaml. 2098 font files (458 different CFF tables, 57 CID-keyed) on this machine: none has any of these.
- 7P1: "Hold a reference to the texture forwarder while using it". Removes GetLayersIPCActor().
- 7P2: "Wayland: Guard the DRM format of the root layer with a lock".
- 7P3: "DMABufSurface: Make room for the modifiers of all planes".
- 6I2: "DMABufSurface: Don't return a surface whose readback failed". Also zeroes the surfaces, as for 6I1.
- 7N4: "WebGPU: Keep the semaphore of the last successful submission".
- 7N5 (Windows, not compiled): "Don't crash on D3D11 video frames with an sRGB color space".
- 7Q1: "Ignore malformed character maps from content processes".
- 7Q2: "Guard the system font options with a lock". The reader is a worker that draws text on an OffscreenCanvas.
- 7Q3: "WebRender: Don't panic on glyph or font indices that are too large" and "Don't crash on WOFF2 fonts when there is no sandbox for them". The finding's suggestion to refuse a fontIndex other than 0 everywhere would be wrong: on Windows and Linux, fonts from a collection have one legitimately. Only the macOS rasterizer asserted, so only that changed (not compiled).
- Ordinary bug: "ICO: Prefer an entry that is large enough over one with more colors".

## Left, or noticed on the way

- gfxFcPlatformFontList::UpdateSystemFontOptions() calls SetSubpixelOrderFromCairo() and then ClearSystemFontOptions(), which resets the order to UNKNOWN. So the parent process never has a subpixel order (ordinary bug, one line to move; upstream has the same code).
- wgpu_server_buffer_map_blocking may wait forever on the WebGPU thread of the parent when the device is really lost (not tried).
- PersistentBufferProvider calls GetTextureForwarder() twice in a row in a few places; only on the main thread, where it can't change between the calls.
- ReadBackSurface() and GLReadTexImageHelper::ReadTexImage() also read into surfaces that aren't cleared. Their callers are the compositor and Android, no page gets the result.

## Build

- Vendored crates (third_party/rust) changed: none. Rust changes are only in gfx/wgpu_bindings and gfx/wr, so Cargo sees them.

## Tests

Build: aclank `~/tmp/ffperf-wk/s6-gfx`, exit 0. Its source is the same as the last commit. The reftests and the conformance tests other than copyteximage2d ran on a build that differs only in the new gtests. Logs there in `~/tmp/ffperf-wk/sec-all-out/s6-gfx-*.log`. Unfixed means `s5-all` (suites) and `~/tmp/secaudit7/ff` (reproducers).

Reproducers (`~/tmp/secaudit7/work/fix-gfx/`, `FF=` chooses the browser), unfixed / fixed:

- `lostctx.py draw` and without argument: 54 of 54 draws show old memory / 0
- `lostctx.py early`: 9 of 54 / 0
- `lostctx.py anim nolook` (page keeps drawing): no webglcontextlost / the event about 1 s after the loss
- `lostctx.py anim` (keeps drawing, and a 2D canvas reads it): browser crashes in getError() / the event, no crash
- `snap.py shim`: 40 of 40 draws show old memory / 0
- `copylum.py int`, `float`: browser crashes / INVALID_OPERATION for int, works for float
- `wgpu.py map`, `bigcanvas:sync`: browser crashes (panic in server.rs) / works
- `t-fonts.py`: 4 of 5 malformed CFF fonts accepted / all refused; the 2 good ones accepted by both
- `ico.py`: 4 of 4 icons not decoded (0x0) / all decoded

If the canvas is never drawn to after the loss (`lostctx.py draw`), the page still gets the event only when it draws or calls getError(), because only draw calls schedule the check. That is how it was before 2018, too.

Suites:

- gtests (graphics, fonts, images, WebGL; 869): all pass
- mochitests gfx/tests/mochitest, dom/webgpu/tests/mochitest (with lavapipe) and the new WebGL test: only test_font_whitelist.html fails, on the unfixed build too
- mochitests dom/canvas/test/webgl-mochitest, all: 7 files fail (OVR_multiview2, etc1, pvrtc, provoking_vertex, has_rbab, renderer_strings, video_fastpath_mp4), the same as on earlier unfixed builds
- WebGL conformance, all 18 files about copyTexImage and copyTexSubImage: pass (the two deqp files need `--timeout 1500` with the software driver)
- reftests font-face, font-loading-api, text, canvas, image/test/reftest/ico: 29 of 685 fail, the same ones with the same pixel counts on the unfixed build
- web platform tests css/css-fonts, html/canvas/offscreen/text and drawing-images-to-the-canvas (891 files): 6 unexpected results, the same as on the unfixed build
- crashtests of gfx, dom/canvas and image: pass
- media (playback, video to canvas, suspended background video, cloned video, webcodecs; reftests dom/media/test/reftest): pass

New gtests on a build of this tree with only the fixes of 6I1, the getError() recursion, the ICO entry and 7Q1 taken out (`unfix.py`): WebGLContextLoss.SnapshotIsClear, WebGLContextLoss.IsCheckedForAgain and ImageDecoders.MixedDepthsICODownscaleDuringDecode fail, SparseBitSet.SetCharacterMapIgnoresInvalid crashes. WebGLContextLoss.GetErrorReportsIt was left out of that run because it would end the process; the core dump of `lostctx.py anim` shows the same recursion. The new mochitests do what `copylum.py`, `wgpu.py` and `t-fonts.py` do, which fail on the unfixed browser.

Not tested, because there is no way to trigger it here: 7P1, 7P2, 7Q2 (races), 7P3, 6I2, 7N4 (need a real GPU driver), 7Q3. Not compiled: 7N5 (Windows) and the macOS rasterizer in 7Q3.

Doubt: with an accelerated 2D canvas on a real GPU, the WebGL canvas is copied with GL into a shared surface (GetBackBufferSnapshotSharedSurface()). If the context is lost in between, a new surface could show what was in that video memory before, unless the driver or the kernel clears new buffers (not checked). Not handled. Asking glGetError() after the copy would close it, at the cost of one more synchronous call per drawImage().
