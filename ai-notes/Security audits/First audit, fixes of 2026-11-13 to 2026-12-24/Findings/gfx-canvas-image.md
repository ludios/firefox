# Group gfx-canvas-image: variant analysis

Read at HEAD d126de8347ce. The tests ran on Linux with llvmpipe, using an optimized build of this fork (~/tmp/ffperf-src/obj-perf, 20261225014605). None of the fork's own commits touches the fixed WebGL, canvas recording or image decoder code; two font commits (622d340cb7aa, 58f082612834) change `gfxFontGroup::ComputeRanges` and don't affect any fix here.

## 1. Internal WebGL blits still run while the page's transform feedback is active (copyTexImage2D / copyTexSubImage2D / blitFramebuffer / present)

- Rating: CONFIRMED (reproduced for copyTexImage2D and blitFramebuffer; the present/snapshot path is read only)
- Severity guess: high-ish. The page gets a texture marked "initialised" whose content is GPU memory that nothing ever wrote. The WebGL host lives in the GPU/parent process, shared by all origins. Whether stale data shows up depends on the driver: llvmpipe gave zeros.
- Original fix: bug 2094517, 057190adb411. While transform feedback (TF) is active and not paused, `glUseProgram` fails with INVALID_OPERATION, so `GLBlitHelper`'s internal draw doesn't happen (or runs the page's program). The fix pauses and resumes TF, but only in `WebGLContext::TexImage` (dom/canvas/WebGLContextTextures.cpp).
- Variants (all at HEAD):
  - A. `ScopedCopyTexImageSource` ctor, dom/canvas/WebGLTextureUpload.cpp ~1440-1566, from `WebGLContext::CopyTexImage` -> `WebGLTexture::CopyTexImage` -> `DoCopyTexOrSubImage`. If the destination is LUMINANCE/ALPHA/LUMINANCE_ALPHA emulated with a swizzle (`dstUsage->textureSwizzleRGBA`, core-profile desktop GL: `AddLegacyFormats_LA8` with `gl->IsCoreProfile()`), it makes a renderbuffer with `fRenderbufferStorage`, never clears it, and calls `gl->BlitHelper()->DrawBlitTextureToFramebuffer(scopedTex.Texture(), srcSize, srcSize);`. The draw fails, the never-written renderbuffer is then copied to the page's texture, and the texture is marked initialised. The `LocalErrorScope` around the copy doesn't see the earlier error.
  - B. `WebGLFramebuffer::BlitFramebuffer`, dom/canvas/WebGLFramebuffer.cpp ~1676-1752: sRGB mismatch and `!gl->IsGLES() && gl->Version() < 440` (mostly macOS CGL). `fbC` gets `fTexStorage2D`, no clear, then DrawBlit (fails), then is blitted to the destination.
  - C. (read only) `WebGLContext::BlitThroughColorLut`, dom/canvas/WebGLContext.cpp ~1073-1125, from `PresentInto` and `FrontBufferInCanvasColorSpace` when the output colour space differs. If TF is active when the frame is presented, the front buffer / `mFrontBufferSnapshotFB` is never written.
- Reproduction (Linux, EGL, core profile, llvmpipe; /tmp/secvar/work/gfx-canvas-image/tf.html, tfblit.html, run.sh): source filled with 200.
  - copyTexImage2D without TF: 200s for RGBA, LUMINANCE, ALPHA, LUMINANCE_ALPHA, no error. With TF active (POINTS): RGBA correct; L/A/LA give getError 0x502 and pixels 0,0,0,255 / 0,0,0,0 / 0,0,0,0.
  - blitFramebuffer RGBA8 -> SRGB8_ALPHA8 with MESA_GL_VERSION_OVERRIDE=4.1: 229,229,229,200 without TF; 0x502 and 0,0,0,0 with TF.
- Refutation attempts: `ScopedDrawBlitState` (gfx/gl/GLBlitHelper.cpp:464-545) saves blend, cull, depth, scissor, stencil, rasterizer discard, colour mask, viewport and clip control, but not TF; no caller above rejects an active TF for these entry points (the WebGL 2 spec doesn't ask for it either).
- Suggested fix: put the pause/resume in the blit helper, as RAII before `ScopedBindProgram` in `DrawBlitProg::Draw` (query GL_TRANSFORM_FEEDBACK_ACTIVE / _PAUSED if transform_feedback2 is supported), and also around `BlitThroughColorLut`, which calls fUseProgram itself. The special case in `TexImage` can then go. Alternatively a small WebGL-level RAII class used in TexImage, CopyTexImage, BlitFramebuffer, PresentInto and the snapshot.

## 2. The fix for bug 2094595 is not in the tree

- Rating: CONFIRMED (state of the tree)
- Severity guess: not assessed beyond upstream having treated it as a security fix.
- baf898c5039e was backed out on 2026-12-14 by 429b396384fb (gtest failures at WebGLTextureMaxLevel) and was not relanded in origin/main 878c1c96d855. HEAD still passes `ClampMipmapLevelForDriver(mMaxMipmapLevel)` straight to the driver for mutable textures.
- Suggested fix: reland it with whatever the gtest needs, or watch for the upstream reland.

## 3. Canvas noise is skipped or diluted when the page passes an oversized view to readPixels / getBufferSubData (sibling of bug 2028529)

- Rating: CONFIRMED (reproduced over http://127.0.0.1)
- Severity guess: low; a fingerprinting-protection bypass, no memory error. It only matters when `ImageExtractionResult` gives `Randomize`: CanvasRandomization on and EfficientCanvasRandomization off (an override; not a default configuration).
- Original fix: bug 2028529, da4f72f923ff. `FillPlaceholderCanvas` / `GeneratePlaceholderCanvasData` took a `uint32_t` size and indexed with an `int`, so for a multi-GiB view the length was truncated and the offset could overflow. Both are `size_t` now.
- Variant: the other branch of the same two callers. `ClientWebGLContext::ReadPixels` and `ClientWebGLContext::GetBufferSubData` (dom/canvas/ClientWebGLContext.cpp) call `nsRFPService::RandomizeElements(..., range->size_bytes(), ...)` / `(..., destView->size_bytes(), ...)`, whose parameter is still `uint32_t aSizeInBytes` (toolkit/components/resistfingerprinting/nsRFPService.cpp).
  - 2^32 bytes becomes 0, `groupCount <= 1`, and it returns without adding noise. No out-of-bounds access: the truncated length is always shorter than the view.
  - Separately, the length is that of the whole destination view, not of the bytes read. At most 255 noise bits are spread over the view, so a large view leaves the pixels almost untouched.
- Reproduction (/tmp/secvar/work/gfx-canvas-image/noise.html, runh.sh; 256x256 RGBA read; overrides `+CanvasRandomization,-EfficientCanvasRandomization,...`), bytes of the pixels changed by noise: exact view 152; 256 MiB view 1; 4 GiB view 0; 4 GiB + 4 view 0.
- Suggested fix: make the size and group arithmetic in `RandomizeElements`, `RandomizePixels` and `GenerateCanvasKeyFromImageData` `size_t`, and in ReadPixels pass only the bytes that the read covers. GetBufferSubData should pass only the copied range.
- Note: with the default strict set (both targets on) `ImageExtractionResult` returns `EfficientRandomize`, which readPixels, getBufferSubData and getImageData ignore (0 bytes changed in the exact view too). It is applied only in the toDataURL/toBlob encoders. The tests treat the two modes as separate, so this looks intended.

## Weak leads

- D3D `arrayIndex` from IPC (`SurfaceDescriptorD3D10`) is range-checked only in `GLBlitHelper::BlitDescriptor` (2058987). `RenderDXGITextureHost::EnsureLockable` (gfx/webrender_bindings/RenderD3D11TextureHost.cpp), `DXGITextureHostD3D11::GetAsSurfaceWithDevice` (gfx/layers/d3d11/TextureD3D11.cpp), DCLayerTree.cpp and VideoProcessorD3D11.cpp pass it on unchecked. The D3D11 runtime is expected to reject it (not verified).
- `GLBlitHelper::BlitAngleYCbCr` (gfx/gl/GLBlitHelperD3D.cpp) never checks `bindPlanes.Success()`, unlike `BlitDescriptor`.
- `TexUnpackBytes::TexOrSubImage` paranoid path (dom/canvas/TexUnpackBlob.cpp ~640-700): the last upload's error overwrites the earlier ones', so an early failure would leave rows uninitialised but marked initialised (NVIDIA with a PBO only).

- 2088561, `DrawEventRecorderPrivate::mStoredFonts` holds raw `ScaledFont*` (gfx/2d/DrawEventRecorder.h). `DetachResources` calls `font->RemoveUserData` on each before `ProcessPendingDeletions()`, so a font destroyed on a worker whose removal is still queued would be used after free. This needs the last gfxFont reference to be dropped on a worker after `gfxFontCache::Flush` (system font list or font pref change) and the recorder to be detached in that window. I tried to make a worker destroy such a font and could not. Hardening: store ThreadSafeWeakPtr as for `mStoredSurfaces`, or process pending deletions first.
- 2088561, `NS_IsMainThread()` is used instead of "the recorder's owning thread" in RecordingFontUserDataDestroyFunc, RecordingSourceSurfaceUserDataFunc, ~SourceSurfaceRecording and ~SourceSurfaceCanvasRecording. This is harmless today: OffscreenCanvas never gets a recorder, because `ImageBridgeChild` doesn't override `TextureForwarder::GetCanvasChild()` (confirmed under gdb: only the main thread creates one). If that is ever wired up (`gfx.canvas.remote.allow-offscreen` is already true), these become cross-thread races, and `ReleaseOnMainThread` would hit its MOZ_RELEASE_ASSERT in workers.
- `SharedContextWebgl::DrawRectAccel` (dom/canvas/DrawTargetWebgl.cpp): the `GetCompatibleSnapshot(underlyingSurface, &handle)` branch doesn't require a standalone handle for repeat modes, unlike the user-data branch, so a shared handle with ExtendMode::REPEAT would sample the whole atlas page. Not reachable from web APIs now; pages are per content process.
- `SharedContextWebgl::ImportSurfaceDescriptor`: the TexImage result is ignored, so a failed upload would show old texels of the shared page.
- `SharedContextWebgl::UploadSurface`: nothing checks that the zero-filled `mZeroBuffer` was allocated, so after a GPU OOM the zeroing added by 2097535 does nothing.
- The canvas filter shader's `check_bounds` is inclusive to the texel edge with linear filtering, so a fractional offset would blend in an atlas neighbour (what 2097531 fixed for blur). Web content only produces integer offsets here.
- 2082239 refuses TEXTURE_BASE_LEVEL > 0 on llvmpipe/softpipe only in `WebGLTexture::TexParameter`. `AutoRestoreMipmapState` (dom/canvas/TexUnpackBlob.cpp) still sets the driver's base level to the upload level for GPU-surface uploads. I didn't check whether that path is reachable on those renderers.
- 2100489: its commit message says that the first-line problem behind it "is tracked elsewhere", so the underlying layout bug may still be open. I didn't look for it.
- `nsAVIFDecoder` treats any ICC profile that isn't gray as RGB, where PNG and WebP reject a mismatch. A CMYK profile gives wrong colours only: qcms's table keeps its full size, so there is no out-of-bounds read.
- 2105131: `ScriptLoader::EmulateNetworkEvents` adds the timing entry for a cached script without the triggering-principal check that `LoadInfo::GetPerformanceStorage` makes for a network load. It would differ only for scripts inserted with another principal (an extension's), whose element the page can usually see anyway.

## Every bug in the group

"Compared" means that I read the fix, the code at HEAD and the sibling code. "Diff" means that I read little more than the diff.

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 2025390 | attribute count checks | complete, no variants found | compared |
| 2028529 | 32-bit size in placeholder canvas data | variant: see 3 | compared, reproduced |
| 2035464 | total vertices in instanced draws | complete, no variants found | compared |
| 2058987 | D3D blit array index | weak lead only | compared; Windows code, not run |
| 2073135 | depth-stencil clears on resolve | complete, no variants found | compared |
| 2080142 | PACK_SKIP_ROWS range | complete, no variants found | compared; also ReadPixelsPbo, CopyBufferSubData, GetBufferSubData, VertexAttribPointer |
| 2082239 | base level on software renderers | weak lead only | compared |
| 2086014 | font descriptor validation | complete, no variants found | diff, plus its callers |
| 2088561 | fonts destroyed off the main thread | weak leads only | compared, tested under gdb |
| 2089679 | dangling text perf pointer in font groups | complete, no variants found | compared; `mFontVisibilityProvider` is also a raw pointer, but canvas compares it before use |
| 2094517 | transform feedback breaks internal blits | variant: see 1 | compared, reproduced |
| 2094595 | max texture level | variant: see 2 (backed out) | compared |
| 2095610 | multipart vector parts | complete, no variants found | compared |
| 2095616 | COLRv1 bounds and backend | complete, no variants found | diff, plus the bounds functions |
| 2097531 | blur samples atlas neighbours | weak lead only | compared |
| 2097534 | write-only canvas read-back | complete, no variants found | compared, all read-back paths listed in the brief |
| 2097535 | stale texels in shared pages | weak leads only | compared |
| 2097537 | DrawTargetWebgl cache | weak leads only | compared |
| 2098461 | copyTexImage feedback on cube maps | complete, no variants found | compared with the sampling and blit checks |
| 2098470 | canvas data surface aliasing | complete, no variants found | compared |
| 2099372 | GL state around resource clears | complete, no variants found | compared |
| 2100447 | fontconfig match and FT size errors | complete, no variants found | diff, plus the list of other FT_Set_Char_Size callers |
| 2100489 | SVG glyph documents without an svg root | weak lead only | diff, plus SVGDocumentWrapper by search |
| 2101641 | build flag | not security | diff |
| 2101679 | uniform target validation order | complete, no variants found | compared |
| 2101768 | prefs ignored in offscreen canvas | not security | diff |
| 2102684 | int loop variables in software filters | complete, no variants found | compared |
| 2103313 | transform feedback varying names | complete, no variants found | compared |
| 2104113 | JPEG gray output without a transform | complete, no variants found | compared with PNG, AVIF, JXL and WebP; BMP partly |
| 2104786 | multipart state checks | complete, no variants found | diff |
| 2105131 | timing entries for cached images | complete, no variants found | compared; the stylesheet loader skips sheets imported by a non-origin-clean parent; see the weak lead on scripts |
