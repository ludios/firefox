# Group gfx-canvas-image: variant analysis, fixes of 2026-04-17 to 2026-05-29

Read in `/home/at/tmp/secaudit6-src` (726541c48b9e). Lines are for that tree. Scripts are in `/home/at/tmp/secaudit6/work/gfx-canvas-image/t/`.

## 1. Drawing a WebGL canvas whose GL context was lost into a 2D canvas returns uninitialised heap of the parent or GPU process, and the host doesn't notice the loss by itself

- Rating: CONFIRMED with a simulated loss and with a simulated `glReadPixels` error (optimized build, Linux, llvmpipe). Not reproduced with a real GPU reset; that link is LIKELY.
- Severity guess: high if a real reset behaves like the simulation. Web content reads malloc'ed memory of the parent process (on Linux WebGL normally runs there; elsewhere in the GPU process) through `getImageData`, as often as it likes. What keeps it from being worse is that it needs a lost GL context or a failed readback, which depends on the driver.
- Who: [WEB]. Any page with a WebGL canvas and an accelerated 2D canvas.
- Original fixes: bug 2022610 (test 7fcac6ea3be9 of bug 2038907) and bug 2031524 (fix 9225ae77810d, `VideoFrame.copyTo`): part of a malloc'ed buffer stays unwritten, and script gets it.
- Upstream: yes, `origin/main` has the same code for all three parts below. The fork's two commits to WebGLContext.cpp (d6318f1d88d2, 6570f63a442c) don't touch it.

### The variant

(a) `WebGLContext::GetBackBufferSnapshot`, dom/canvas/WebGLContext.cpp ~1738, allocates without zeroing (B8G8R8A8 when the context has alpha; only B8G8R8X8 is filled):

    RefPtr<gfx::DataSourceSurface> dataSurf =
        gfx::Factory::CreateDataSourceSurface(
            gfx::IntSize(surfSize.x, surfSize.y), surfFormat);

(b) `WebGLContext::SnapshotInto`, same file ~1704, doesn't look at the result, and always returns a size:

    gl->fReadPixels(0, 0, size.width, size.height, LOCAL_GL_RGBA,
                    LOCAL_GL_UNSIGNED_BYTE, dstPtr);
    ...
    return Some(*uvec2::FromSize(size));

(c) The only guard is `WebGLContext::IsContextLost()`, a flag that `CheckForContextLoss` sets. That runs from `GetError` and from `WebGLContextLossHandler::RunTimer` (dom/canvas/WebGLContextLossHandler.cpp 28-36), which each draw call invokes:

    if (mTimerIsScheduled.compareExchange(false, true)) {
      ... DelayedDispatch(do_AddRef(mRunnable), kDelayMS);   // 1000 ms

`ClearTimer()`, which sets `mTimerIsScheduled` to false again, has no caller. So the host checks once, one second after the first draw call, and never again. 8b7b0903cc85 (bug 1477756, 2020-01-08) called it from WebGLContext.cpp; d04fb7be7cb2 of the same day lost the call. Since then a page only gets `webglcontextlost` for a GPU reset if it calls `gl.getError()`. This is also a plain functional bug.

### Path

`ctx2d.drawImage(webglCanvas)` -> `nsICanvasRenderingContextInternal::GetOptimizedSnapshot` -> `DrawTargetRecording::SnapshotExternalCanvas` -> `CanvasChild::SnapshotExternalCanvas` -> `CanvasTranslator::RecvSnapshotExternalCanvas` -> `CaptureExternalWebGLSnapshot` (gfx/layers/ipc/CanvasTranslator.cpp 1910-1947): if `mWebglTextureType` is Unknown, or no shared surface could be made, `snapshot.mData = webgl->GetBackBufferSnapshot(true)` -> `ResolveExternalSnapshot` -> drawn into the 2D canvas -> `getImageData`.

The readback is the normal path on Linux when DMABUF WebGL is unavailable (`TexTypeForWebgl`, gfx/layers/CanvasRenderer.cpp 88), and the fallback elsewhere. Prefs are at their defaults (`gfx.canvas.accelerated`, `gfx.canvas.remote.use-canvas-translator-event`, `gfx.canvas.accelerated.allow-in-parent` on Linux); my runs had to force acceleration on because llvmpipe is blocklisted.

### Reproduction

    cd /home/at/tmp/secaudit6/work/gfx-canvas-image/t
    gcc -shared -fPIC -O1 -o lostctx.so lostctx.c -ldl; gcc -shared -fPIC -O1 -o failread.so failread.c -ldl
    timeout 100 python3 lostctx.py draw     # also: early, or no argument
    timeout 100 python3 snap.py shim        # without "shim": control

`lostctx.c` simulates what EGL_LOSE_CONTEXT_ON_RESET asks for, in the page's WebGL context only: `glReadPixels` writes nothing, `glGetError` returns GL_CONTEXT_LOST, the reset status is "guilty". The WebGL canvas is transparent black, so a correct copy has only zero bytes.

| run | draws that had non-zero bytes | `webglcontextlost` |
|---|---|---|
| `draw`: lost 1.5 s after the first draw call | 59 of 59, for the 6 s that I watched | never; after `gl.getError()` at once, and then zeros |
| `early`: lost right after the first draw call | 10 of 59, the last one after 923 ms | after 1056 ms, from the one check |
| no argument: the page never made a draw call | 57 of 58 | never, until `gl.getError()` |
| `snap.py shim`: only the `glReadPixels` call fails (GL error) | 40 of 40 and 39 of 40 (two runs); up to 77999 of 78000 bytes non-zero, 255 distinct values | never |
| `snap.py`: control without the shim | 0 of 40 | |

The process that ran the failing call was the parent process (command line printed by failread.c).

### Refutation tried

- `readBuffer(NONE)`, pixel pack state, a bound PBO, a bound framebuffer, rasterizer discard and active transform feedback can't make the read fail or the blit a no-op: `mDefaultFB_ReadBuffer` stays in Gecko, `SnapshotInto` resets the rest, `ScopedPrepForResourceClear` and `ScopedDrawBlitState` turn off discard, and the fork's 6570f63a442c pauses transform feedback in `ScopedBindProgram`, which the one draw in GLBlitHelper uses. So I know no trigger without a driver error or a loss.
- The back buffer itself is never shown uncleared: `GetDefaultFBForRead` -> `ValidateAndInitFB` clears it while `mDefaultFB_IsInvalid`.
- `loseContext()` of WEBGL_lose_context sets Gecko's flag first, so it doesn't lead here.
- On a real lost context other calls fail as well. With antialiasing, `GetDefaultFBForRead` may have to create `mResolvedDefaultFB`, which should fail its completeness check, and then nothing is drawn; with `antialias: false` there is no such check. I infer this from the code and haven't seen it on a driver.
- The accelerated 2D canvas has its own GL context. It has to survive, otherwise `SharedContextWebgl::ReadInto` notices. That is plausible where only the guilty context is lost (some Linux drivers), less so on Windows, where removing the D3D device hits all of them.
- The siblings do it right: `SharedContextWebgl::ReadInto` checks `GetError()` ("Pixels that weren't read are still uninitialized"), and ClientWebGLContext's `BackBufferSnapshot` and `GetFrontBufferSnapshot` pass `/*zero=*/true`. `WebGLParent::RecvGetFrontBufferSnapshot` reads into a new shmem, which is zero; `PushRemoteTexture` ignores the error too, but is only displayed.

### Suggested fix (two independent commits)

1. In `GetBackBufferSnapshot`, pass `/* aZero = */ true`. This covers every cause. A `LocalErrorScope` around `fReadPixels` isn't enough by itself: its `GetError()` deliberately returns 0 for CONTEXT_LOST.
2. In the runnable of `WebGLContextLossHandler`, call `ClearTimer()` before `CheckForContextLoss()`, so that later draw calls schedule the next check.

## 2. `DMABufSurface::ReadIntoBuffer` reports success when the readback failed

- Rating: missing check CONFIRMED by reading; reaching it LIKELY only after a GL error in exactly that call. Not reproduced (needs DMABUF hardware).
- Severity guess: low. Same class as 1, but in the content process, so the page would mostly see its own process's heap. Linux only.
- Original fixes: as for 1. Upstream: the same.
- widget/gtk/DMABufSurface.cpp 605-607:

      ScopedBindFramebuffer bind(aGLContext, autoFBForTex.FB());
      ReadPixelsIntoBuffer(aGLContext, aData, aStride, aSize, aFormat);
      return NS_OK;

- Path: [WEB] `drawImage(video)` or `createImageBitmap` with a DMABUF video frame -> `DMABUFSurfaceImage::GetAsSourceSurface` -> `DMABufSurface::GetAsSourceSurface` (610-650), whose B8G8R8A8 surface isn't zeroed -> `ReadIntoBuffer` -> canvas -> `getImageData`.
- Refutation tried: a context that was lost earlier probably fails at `autoFBForTex.IsComplete()` or in `Blit`, both of which are checked. What remains is an error in `glReadPixels` itself, such as out of memory.
- Fix: return NS_ERROR_FAILURE if `ReadPixelsIntoBuffer` returns false, and pass `/* aZero = */ true` in `GetAsSourceSurface`, because `ReadPixelsIntoBuffer` returns true on CONTEXT_LOST (`LocalErrorScope` again). The other callers are fine: `GLReadTexImageHelper::ReadTexImage` (all the Android ones) checks the error again afterwards; `CompositorOGL.cpp` 1535 ignores the result but isn't visible to pages.

## Weak leads

- `gfxUtils::CopySurfaceToDataSourceSurfaceWithFormat` (gfx/thebes/gfxUtils.cpp 914-933) draws with OP_OVER onto a surface that isn't zeroed, so translucent pixels mix with old heap. From script only through ImageCapture.takePhoto, which is off by default (`dom.imagecapture.enabled`). Fix: pass `true`; `imgTools::EncodeScaledImage` zeroes for this reason.
- `gfxDWriteFontEntry::GetVariationAxesInternal` (gfx/thebes/gfxDWriteFontList.cpp ~641) ignores the results of `GetDefaultFontAxisValues` and `GetFontAxisRanges`; on failure the axis values are uninitialised. Not visible to script as such.
- `gfxDWriteFontEntry::HasVariationsInternal` and `CTFontEntry::HasVariationsInternal` set "initialized" before the value, so another thread can briefly take a variable font for a static one. Wrong rendering only. `FT2FontEntry::GetMMVar` doesn't look again under the lock; two threads leak one `FT_MM_Var`.
- Bug 2031921's fix depends on ANGLE. `webgl.max-bytes-per-row` only caps one row; ANGLE's fast copy (`CopyBGRA8ToRGBA8Fast`, third_party/angle/src/image_util/copyimage.cpp) multiplies row and stride in `int`, so three rows with a 1 GiB stride would still wrap: built from ANGLE's own source (`t/angle/wrap.cpp`, `extract.cpp`) with clang 23 `-O2 -fwrapv`, its default for Windows targets, row 2 lands 2 GiB before the buffer. Not reachable now, because the current ANGLE's `ValidatePixelPack` refuses an end byte above INT_MAX; the ANGLE of April 2026 had no such check. Possible hardening: also limit the total bytes of a readPixels to INT_MAX in Gecko.

## The bugs of the group

| Bug | What | Result | Depth |
|---|---|---|---|
| 1983677 (9851e0e8a8b1, 2dcc342e1ac0) | cached ellipsis text run shared between threads | complete, no variants found | diff; the other reference-counted members of font groups and font objects |
| 2022610 / 2038907 (7fcac6ea3be9) | toDataURL encoded uninitialised stride padding | variant: see 1 and 2; itself complete | every readback, snapshot and encoder path in dom/canvas, gfx/gl, gfx/2d, image/encoders that I could list |
| 2027269 / 2034069 (75ba258f1e98) | A8 opacity filter missed the x offset | complete, no variants found | all software filters, scalar code; FilterProcessingSIMD-inl.h not read |
| 2028886 (333866edf2af) | Graphite on worker threads | complete, no variants found | all callers of the Graphite face; the known weak lead of audit 4 remains |
| 2031921 (6e91660130b0) | row stride above INT_MAX passed to the driver | complete in this tree | see the weak lead; ANGLE's copy function run outside the browser |
| 2033270 (3d8823811254) | overflow in pixel pack/unpack metrics | complete, no variants found | all PACK_*/UNPACK_* uses, host and client, TexUnpackBlob, compressed uploads, PBO offsets; ANGLE's upload side partly |
| 2035964 (8daa21340ea5) | wrong return type of eglQueryString | complete, no variants found | `glsig.py` compared 385 declared pointers with ANGLE's headers, 15 desktop-only ones read by eye; calling conventions checked |
| 2039463 (428b661d8054) | wrong type of glGetString | complete, no variants found | as above |
| 2035966 (3f3c19c8e159) | new `mFaceNamesRead` entries uninitialised | complete, no variants found | other `SetLength`/`AppendElements(n)` uses in gfx/thebes, gfx/2d, image, dom/canvas; part of them only from a listing |
| 2037323 (00fa289fdf52, 38c866f4629e) | index cache stale after copyBufferSubData | complete, no variants found | WebGLBuffer, WebGL2ContextBuffers, WebGLContextBuffers, WebGLContextDraw read whole |
| 2038302 (a32cb067287d) | index cache ranges | complete, no variants found | as above |
| 2038444 (05cd902dc0f3) | transform feedback capacity | complete, no variants found | WebGLTransformFeedback.cpp and the draw checks read whole |
| 2037772 (b504342c4587) | imgLoader::sMemReporter lifetime | not security | reverted upstream by 12ac70c709c7 for leaks, never relanded; the pointer can only dangle at or after xpcom-shutdown |
| 2022252 / 2038910 (2c27af2ed0d8) | size arithmetic of BMPs in ICO files; see also main-session.md | complete, no variants found | ICO and BMP decoders, DecodedSurfaceProvider; SurfacePipe and Downscaler internals only where the fix is |
| 2031524 (9225ae77810d) | VideoFrame.copyTo left bytes uninitialised | variant: see 1 and 2; itself complete | VideoFrame.cpp, Swizzle.cpp |
| 2034978 (7c1b0c5970fc) | race on the frame count of AnonymousDecoder | complete, no variants found | ImageUtils.cpp, ImageDecoder.cpp, ImageTrack.cpp, AnimationSurfaceProvider, AnimationFrameBuffer, DecodePool, SourceBuffer, nsJXLDecoder |

## Not examined

- RasterImage.cpp, SurfacePipe/SurfaceFilters and the rest of Downscaler.cpp; the PNG, JPEG, GIF, WebP and AVIF decoders (audits 1, 4 and 5 covered parts of them).
- The font list classes of Windows, macOS and Android beyond their font entries.
- FilterProcessingSIMD-inl.h.
- A real GPU reset, and Windows and macOS for finding 1.
