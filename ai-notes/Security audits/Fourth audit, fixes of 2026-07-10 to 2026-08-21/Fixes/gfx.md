# Fixes: gfx (copy `~/tmp/ffperf-wk/s4-gfx`, branch `sec`)

Helper scripts and logs: `~/tmp/secaudit4/work/fix-gfx/`. Test logs on aclank: `~/tmp/ffperf-wk/sec-all-out/s4-gfx-*.log`.

## Findings

- I1: fixed, 1f26d1ab153b (both sites). `test_webgl2_draw_restart_indices_only.html`; the same page ends the unfixed browser with SIGSEGV, as t2.py does.
- I2: fixed, 5824539d5ae9. `test_webgl2_failed_draw_buffers.html`: 5 of 13 checks fail in the unfixed browser. I read the other state setters in WebGLFramebuffer.cpp and its neighbours (framebuffer operations, renderbuffers, transform feedback, queries, vertex arrays, samplers, buffers, textures, programs): no other real case. `PrepareTransformFeedback` zeroes `mActive_VertCapacity` before it validates, which only makes draws fail until the next resume.
- I3: fixed, abe613efe562. One method, `TextureClient::IsCompatibleWith`, covers all helpers, also the Windows ones. The race itself wasn't reproduced; the gtest destroys a pooled texture first.
- F1: fixed, adcf501658be.
- F2: fixed, ecc0e0bce9aa. The unfixed browser dies with SIGSEGV on the test's page.
- F3: APZ part fixed, a1047573762b. It keeps the first page's reference, not the one that the report proposed: the parent process already uses that one for the transform of the frame's events. Seen in the tree dump of the report's t1.py: the frame's subtree is there once instead of 6 times. No automatic test (nothing exposes the tree). WebRender part left: a limit on the number of builds that can't hide a frame in a long print preview doesn't bound the time either, because each build may be of a large display list.
- `CrossProcessPaint::QueuePaint`: fixed, 42256ae1477e. The report is wrong about the rejected promise (that calls `Clear`); the hang is in the resolved branch, when the frame has no window any more. No test.
- `CanvasTranslator::RecvSnapshotExternalCanvas`: fixed, 77fe0abe0b03. No test.
- createImageBitmap with `premultiplyAlpha: 'none'` and a resize: fixed, 8fe3f3e47b40. `test_imagebitmap_options.html` checks the pixels for all combinations of source, crop, resize, premultiplyAlpha, imageOrientation and colorSpaceConversion: 264 of 1920 fail in the unfixed browser. colorSpaceConversion was also checked by hand with the wide-gamut PNG of WPT (`cs.py`): no bug.

## New bugs found on the way

- d27297b402d7: the Mali workaround for blitFramebuffer (bug 2068592) missed `drawBuffers([NONE, COLOR_ATTACHMENT1])`. No test: only Mali shows it.
- 08c3c308b5ad: createImageBitmap of an SVG image with a crop rectangle and a resize cut out the wrong part (since 9583561d2357, bug 2019173).
- 6390a96f920e: translucent SVG images were too dark in createImageBitmap with `premultiplyAlpha: 'none'` and in WebGL textures (`svggl.py`: green came out as 128 or 64 instead of 255 or 128).

## Left

- `drawBuffers` with exactly the last color attachment in the wrong position gives INVALID_ENUM instead of INVALID_OPERATION (`<` instead of `<=` with `LastColorAttachmentEnum`). Only the kind of error.
- `MOZ_RELEASE_ASSERT(IsExtensionEnabled(...))` in WebGL's `ColorMask` and `Blend*` with a buffer index: only a compromised content process can hit it, and it can only crash the process that runs WebGL.
- After an ImageBridge restart, `SharedPlanarYCbCrImage` still has a safe crash in the content process if the texture goes away a moment later than in I3.
- "Weak leads" of both reports.

## Tests

Run on the build of f2631249524f, which differs from the final 6390a96f920e only in 3 lines of `DrawTargetSkia.cpp`; the print tests, `Layers.*`, `*RemoteImageHolder*` and `Moz2D*` ran again on the final build.

- gtest `Layers.*:*RemoteImageHolder*:APZ*:*WebRender*`: 331 pass. Final: 97 pass. With both fixes reverted, `YCbCrBufferSizeFitsInInt32` fails and `TextureDestroyWhilePooled` crashes.
- `toolkit/components/printing/tests`: all pass, twice.
- WebGL mochitests (`GL=1`, `webgl.force-enabled`, `gfx.blocklist.all=-1`): 7 files fail, the same 7 on `rb1231` (extensions that Mesa lacks, renderer strings, mp4). 45 conformance tests (draw buffers, blitFramebuffer, index validation, some SVG and canvas uploads): all pass.
- `dom/canvas/test/test_*.html`: `test_capture_throttled` and `test_offscreencanvas_todataurl_stride` fail, also on `rb1231`.
- WPT imagebitmap, drawing-images-to-the-canvas, imagebitmap-renderingcontext: one file fails, because that run had no WebGL.
- Reftests bugs, pagination, printing, apz: 14 unexpected, the same lines with the same pixel counts on `rb1231`. 1743533-1 and -2 are "unexpected pass" on both, because their fuzz expects a taller window.
- APZ mochitests (fission, hittest 1 to 3, autoscrolling in an OOP frame): the same 8 failed checks on `rb1231` (rounding).
