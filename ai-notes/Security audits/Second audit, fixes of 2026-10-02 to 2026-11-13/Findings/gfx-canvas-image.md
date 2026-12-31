# gfx-canvas-image

[CP] means that a compromised content process is needed. File and line references are for `/home/at/tmp/secvar2-src`.

## Findings

### 1. `TexUnpackSurface::BlitSd` draws into a framebuffer that it couldn't attach or that is incomplete, and the texture is then marked as initialised [CP]

- **Rating**: CONFIRMED, reproduced in the parent process of the b12 build (see the end of this finding), and every link read in the tree.
- **Severity guess**: medium (sec-moderate). A compromised content process reads GPU memory that was never written, up to the maximum size of a texture, from the process that does WebGL for all sites (the GPU process, or the parent process where there is none): a leak across sites, no memory corruption. The honest client can't reach it.
- **Original fix**: bug 2075815 (2d4b6d569d08): a texture or renderbuffer whose driver call failed was still recorded as having its new size and initialised contents. Same class as items 4, 76 and 77 of `known.md`.
- **Variant**: `dom/canvas/TexUnpackBlob.cpp`, `TexUnpackSurface::BlitSd`, lines 960-996:

```cpp
  if (needsRespec) {
    *out_error = DoTexOrSubImage(isSubImage, gl, target, level, dui, ..., nullptr);   // allocates without data
    if (*out_error) return true;
  }
  ...
      gl->fFramebufferTexture2D(LOCAL_GL_FRAMEBUFFER, LOCAL_GL_COLOR_ATTACHMENT0, target, tex->mGLName, level);
      const auto err = errorScope.GetError();
      if (err) {
        if (allowFallback) return false;
        MOZ_DIAGNOSTIC_CRASH("BlitSd failed attaching texture to framebuffer");   // no-op in release builds
      }
  ...
    if (status != LOCAL_GL_FRAMEBUFFER_COMPLETE) {
      if (allowFallback) return false;
      MOZ_DIAGNOSTIC_CRASH("BlitSd framebuffer is not complete");                 // no-op in release builds
    }
```

- **Path**:
  1. The child sends `PWebGL::TexImage` with `imageTarget` = `TEXTURE_3D`, size {W, H, 1}, offset 0, `RGBA`/`UNSIGNED_BYTE`, and `sd` = a `SurfaceDescriptorBuffer` with a `YCbCrDescriptor` in a shmem (uploadable on every platform). `ParamTraits<TexUnpackBlobDesc>::Read` doesn't check the target.
  2. `WebGLParent::RecvTexImage`, `HostWebGLContext::TexImage`, `WebGLContext::TexImage` and `WebGLTexture::TexImage` accept it: a 3D texture of depth 1 is valid, and `TexUnpackSurface::Validate` only looks at the packing info and `structuredSrcSize`.
  3. `TexUnpackSurface::TexOrSubImage`, last branch (line 1223): `AllowBlitSd(..., false, true, true, /* allow3D */ true) && BlitSd(...)` without `allowFallback`. The branch for `SDIsRemoteDecoderDirectUpload` (line 1209) also passes `allow3D = true`. The client passes `allow3D = false` (the default) in `ClientWebGLContext::TexImage`, and the comment in `BlitPreventReason` says why: "the framebuffer attachment required to blit the descriptor may be determined incomplete".
  4. `BlitSd` allocates the image without data. `glFramebufferTexture2D` with a 3D target gives an error, so nothing is attached, and both `MOZ_DIAGNOSTIC_CRASH` are no-ops.
  5. `BlitSdToFramebuffer` → `GLBlitHelper::BlitPlanarYCbCr` draws into the incomplete framebuffer (the driver drops the draw with `GL_INVALID_FRAMEBUFFER_OPERATION`) and returns true whatever happened. `*out_error` stays 0; the driver's error only comes out of a later `getError()`. (Where the blit does return false, the "clear to [0.2, 0.0, 0.2, 1.0]" doesn't reach the texture either.)
  6. `WebGLTexture::TexImage` (WebGLTextureUpload.cpp:1104-1168) stores a new `ImageInfo` without `mUninitializedSlices`, because `blob->HasData()` is true for every surface. With `texStorage3D` first and `texSubImage3D` after, `ClearSliceUninitAfterFullUpload()` clears the flag instead.
  7. The page attaches layer 0 with `framebufferTextureLayer` and calls `readPixels`: nothing clears the texture any more.
  - `TEXTURE_2D_ARRAY` takes the same path, and by the GL specification it isn't a valid target for `glFramebufferTexture2D` either, but Mesa accepts it and draws the frame into layer 0 (tested), so there it is harmless. Not tested on ANGLE or other drivers.
  - A cube map face passes the same checks (`!is2D` is only tested if `!allow3D`), and by the comment above is incomplete on some drivers while the other faces are missing: the same result. Not verified on a driver.
- **Reproduction** (`/tmp/secvar2/work/gfx-canvas-image/repro/`, `python3 run.py 6d9d410 GALLIUM_DRIVER=softpipe`): headless b12 build, WebGL in the parent process on Mesa. The page plays a WebM video that is decoded in the content process (prefs, so that the frame is in a shmem). To stand in for the compromised child, the script overwrites `BlitPreventReason` in the memory of the content process only, so that it returns null and the client sends the descriptor. Then `texImage3D(TEXTURE_3D, 0, RGBA, W, H, 1, 0, RGBA, UNSIGNED_BYTE, video)` followed by `readPixels` of layer 0 gives 179136 of 179200 pixels `deadbeef`, which another WebGL context had uploaded to textures that it then deleted, and 64 pixels `e5e5e5e5`, the allocator's poison of the parent process. The first such upload gave the previous video frame. `texStorage3D` + `texSubImage3D` gives the same. Controls: without the overwrite the texture has the right frame, and `texImage3D(..., null)` reads as zeros. With llvmpipe the result is zeros, because that driver zeroes textures itself; the lazy clear of Gecko is there for the drivers that don't.
- **Refutation tried**: looked for a check of the target in `RecvTexImage`, `ValidateTexImageSpecification` and `Validate` (none), for an error that the outer code would notice (`LocalErrorScope` swallows it in `BlitSd`; `BlitPlanarYCbCr` doesn't check), and for another place that sets `mUninitializedSlices` (none).
- **Upstream**: yes, `origin/main` has the same code; `allow3D` came with 03c1f3a39cbf (bug 1972649, 2025-07-21).
- **Fix**: in both places, if `!allowFallback`, set `*out_error = LOCAL_GL_INVALID_FRAMEBUFFER_OPERATION` and return true, so that `WebGLTexture::TexImage` reports an error and calls `Truncate()`. Do the same if `BlitSdToFramebuffer` fails and the framebuffer isn't complete. Pass `allow3D = false` in the two parent calls too: the client never asks for it.

### 2. `WebGLTexture::TexImage` returns without `Truncate()` when `TexOrSubImage` returns false after it already respecified the texture

- **Rating**: LIKELY. Missing link: a way for a page (or a compromised child) to make the blit fail and then the fallback fail too, on demand.
- **Severity guess**: low to medium: uninitialised GPU memory, and an `ImageInfo` that is larger than the driver's texture. The driver checks its own bounds on the GPU, but some code sizes CPU buffers from `ImageInfo`.
- **Original fix**: bug 2075815 (2d4b6d569d08), which added `Truncate()` to the paths with a GL error only.
- **Variant**: `dom/canvas/WebGLTextureUpload.cpp`, `WebGLTexture::TexImage`, line 1137:

```cpp
  if (!blob->TexOrSubImage(isSubImage, isRespec, this, level, driverUnpackInfo,
                           offset.x, offset.y, offset.z, pi, &glError)) {
    return;
  }
```

- **Path**: `texImage2D(canvas2d)` with an accelerated 2D canvas gives a `SurfaceDescriptorCanvasSurface`. In `TexUnpackSurface::TexOrSubImage` (TexUnpackBlob.cpp:1101-1126) `BlitSd(*exportSd, ..., /* allowFallback */ true)` first runs `DoTexOrSubImage(..., nullptr)`, i.e. the driver's texture now has the new size and no contents, and can then return false three ways (attachment error, incomplete framebuffer, `BlitSdToFramebuffer` failed). Then `data->GetDataSurface()` can return null, or `GetFormatForSurf`, the map, `ExplicitUnpacking`, the size check ("Source surface size too small for upload") or `ConvertIfNeeded` (out of memory) can fail: each returns false. The old `ImageInfo` (old size and format, "initialised") now describes the new, uninitialised storage. If the old size was the smaller one, sampling and `readPixels` within it give uninitialised memory.
- **Refutation tried**: a page can choose neither failure directly. With a compromised child, "Source surface size too small" is easy (it chooses `size`), but a failing `BlitSd` with `allowFallback` needs a driver error or an exported surface that can't be blitted; `AllowBlitSd` refuses 3D targets on this path. The child chooses the texture type of the exported surface (`RecvInitTranslator`), but `SurfaceFactory::Create` only makes types that `BlitSdToFramebuffer` handles on the same platform, so that doesn't make the blit fail either.
- **Upstream**: yes.
- **Fix**: `if (isRespec) Truncate();` before that `return` (or always, if `!isSubImage`).

## Weak leads

- `DrawTargetSkia::PushLayerWithBlend`/`PopLayer` (gfx/2d/DrawTargetSkia.cpp; sibling of bug 2059011, 62e595ba156c; also upstream): on a pixel-backed canvas, if `GetSkImageForSurface(aMask)` returns null, `PushLayerWithBlend` doesn't `save()` but keeps the mask, so `PopLayer` restores once too often: an outer clip is lost or an outer layer is composited early. Set `aMask = nullptr` there too, as it does when the shader can't be made. Wrong rendering only; no page-controlled way to make the image fail found.
- Sibling of bug 2082006 (5e83b9721b0b): `FT_Load_Sfnt_Table` runs on a shared `FT_Face` without `AutoLockSharedFTFace` in `GetTableSizeFromFTFace`, `gfxFT2FontEntryBase::FaceHasTable` and `CopyFaceTable` (gfx/thebes/gfxFT2FontBase.cpp:75-110) and in `UnscaledFontFreeType::GetFontFileData` (gfx/2d/UnscaledFontFreeType.cpp:61-64). It moves `stream->pos`, so it races with a glyph that another thread (canvas worker) loads under the lock. Installed fonts only: web fonts read their tables from memory.
- `gfxPlatformFontList::InitFontList` (gfx/thebes/gfxPlatformFontList.cpp:795-807) deletes the shared font list, unmapping its blocks, while DOM workers may still use raw pointers into it: `gfxFontEntry::HasCharacter` reads `GetShmemCharacterMap()` without a lock, and `ReadCMAP` in the font entries calls `mShmemFace->SetCharacterMap(..., mShmemFamily)`. A page can't cause a rebuild: it takes a font installation or a pref change while a worker draws text.
- `DWriteFontFileStream::Release` (gfx/2d/NativeFontResourceDWrite.cpp): if one thread revives the stream with `CreateStreamFromKey` while another is in `Release`, both can bring the count to 0, and the second reads the freed object. In the same class `ReadFileFragment` adds `fileOffset + fragmentSize` without an overflow check; only DirectWrite calls it.
- `NVImage::SetData` (gfx/layers/ImageContainer.cpp, about 1265-1310) copies `ySize.height * mYStride + cbcrSize.height * mCbCrStride` bytes but keeps `mCbChannel - mYChannel` as the offset of the chroma plane, so chroma that doesn't directly follow the luma would be read out of bounds. The only caller, `CreateYUVImageFromBuffer` in dom/media/webcodecs/VideoFrame.cpp, packs the planes tightly. Check that contract in `SetData`.
- `PlanarYCbCrData::From(SurfaceDescriptorBuffer)` accepts `mCbCrStride` 0 with subsampled chroma. Its only user, `BlitPlanarYCbCr`, then makes empty chroma textures; the other parent consumers go through `ComputeYCbCrBufferSize`, which rejects it.
- `VideoData::ValidateBufferAndPicture` (dom/media/MediaData.cpp) checks the chroma plane size against the luma plane only with `MOZ_ASSERT`; the callers read (ChromiumCDMParent, GMPVideoDecoder) check bounds themselves.
- `PrintTranslator` (layout/printing/PrintTranslator.h) keeps its draw targets from page to page like `InlineTranslator` did before bug 2081705, and here the recording comes from the content process. Harmless with today's print targets: `SkPDFDocument` keeps one `SkCanvas` object for all pages, and the Windows target records. Call the same `ForgetDrawTargets()` in `RemotePrintJobParent::PrintPage` before a print target with a canvas per page exists.
- `ScopedDrawBlitState` (gfx/gl/GLBlitHelper.cpp) saves and restores `GL_BLEND` only as a whole, so with `OES_draw_buffers_indexed` the driver's state differs from `mBlendEnabled` after an internal blit. Correctness only.
- `GLBlitHelper::BlitPlanarYCbCr` records `mYuvUploads_YSize` even if the `fTexImage2D` failed, and always returns true.
- `OffscreenCanvasDisplayHelper::MaybeRandomizePixels` uses raw pointers to the principal and the cookie jar settings after it released the mutex; no caller found for which they could die.
- `BlobSurfaceProvider::UpdateKey` holds a reference into `mKeys` across `RecordDrawing`, which flushes layout; no way back into `mKeys` found.
- `VectorImage::ResetAnimation` flushes without the `mIsDrawing` guard that bug 2080102 added elsewhere, but nothing outside image/ calls it. `VectorImage::RequestRefresh` and `PropagateUseCounters` don't check `mSVGDocumentWrapper` for null (null crash at worst).
- `Factory::NewSharedFTFace` doesn't check `MakeUniqueFallible<char[]>` before `PodCopy` (null write if out of memory).
- `RLBoxSoundTouch::putSamples` multiplies `numChannels() * aNumSamples` as `uint` before it becomes a `CheckedInt`; the counts are small and the result is only used in the sandbox.
- `gfxTextRun::BreakAndMeasureText` compares the absolute `prevMostRecentWordBoundary` with the relative `oldHyphenBufferLength`, so for a large `aStart` it doesn't rescan for automatic hyphens. Correctness only.
- Attack surface: the FreeType update (bug 2076098) turned on `TT_CONFIG_OPTION_VARC` (a new 3700-line ttvarc.c) and cmap format 15. OTS drops `VARC`, so only installed fonts reach it.

## Bugs in the group

| Bug | What it was | Result |
|---|---|---|
| 1873784 (341334fce5c7) | rollover of a `uint64_t` byte size in WebGLParent | complete, no variants found (sizes near 2^64 make `PageAlignedSize` give 0: allocation fails) |
| 2025390 (1cbe25092842, backed out, relanded a93506fe7c95) | attribute count of WebGL programs | complete, no variants found |
| 2049407 (d4d209d1b310; real fix 74c0e61ea3f8) | use after free around the SVG filter observer of a 2D canvas context | complete, no variants found (d4d209d1b310 only explains) |
| 2049741 (7d3a178295e8) | recorded fonts not sanitized with OTS | complete, no variants found (`RecordedFontData::PlayEvent` and `WebRenderBridgeParent` both sanitize) |
| 2050480 (8691e4c82f06, b667ee35d204, 9bb4ba0f9bad are tests; real fix 7ae92e67d094) | NVImage conversion to I420 changed the image that it read | complete, no variants found; weak lead on `NVImage::SetData` |
| 2058035 (94db1bf32f34) | block and offset of a shared font list pointer read separately | complete, no variants found; weak lead on a rebuild while workers run |
| 2059011 (62e595ba156c) | layers pushed and popped unevenly in draw targets | complete; weak lead on the mask in `DrawTargetSkia`. The cairo half doesn't apply: the fork removed cairo |
| 2059187 (0aa80c16d636) | uninitialised padding in `Limits` sent to the child | complete, no variants found: `InitContextDesc` and `OpaqueFramebufferOptions` also have uninitialised padding, but go from child to parent |
| 2066289 (48d9b1dd2acc; d625e7dc1f92 is its test) | picture rect outside of the planes | complete, no variants found in all consumers of picture rects, strides and chroma sizes that I know of; three weak leads |
| 2068399 (dcafde486e11) | font preferences and caches of the fontconfig font list used without its lock | complete, no variants found |
| 2068400 (48440d86a6ba) | `CollapseSize` in Swizzle ignored one stride | complete, no variants found (Premultiply, Unpremultiply, Swizzle and YFlip all check both) |
| 2068592 (10116b10e59a) | missing `glFinish` on Mali before `glBlitFramebuffer` | not a bug in Gecko's logic (driver workaround); read only the diff |
| 2073135 (6cdf09c22bf6, relanded 9441965be6f5) | only some aspects of a depth-stencil attachment cleared | complete, no variants found |
| 2073625 (ac4ffb511557) | comment and `const` for the raw pointer from the SVG filter observer to its canvas context | complete, no variants found |
| 2073695 (fa13f368ce46, 8609f249ae99, aca3776a2414, 1aa2df8611c9) | WebGL extensions with a weak context | complete, no variants found: the last commit makes the reference strong, 3dc42292727f reverted the references per method |
| 2074167 (d8b0cd3f8ed3) | SVG glyph document replaced (and freed) by a second one made while the first was looked up | complete, no variants found |
| 2074209 (b193e850fbf3) | palette cache shared by all fonts and keyed by font entry | complete, no variants found: cache behind the entry's lock, thread-safe counts on the palette and the value set |
| 2075436 (5727a14a7868) | failed append ignored in recorded paths | complete, no variants found: every other `MOZ_ALWAYS_TRUE(append)` in gfx/ reserves first |
| 2075815 (2d4b6d569d08) | texture state kept after a driver error | variant: see 1 and 2 |
| 2076098 (78bbb78774ed) | FreeType update | complete: Mozilla's three patches are in the new code (upstream took them), the fork has none of its own; attack surface note |
| 2076412 (64892c7db7df) | uniform data read twice from shared memory | complete, no variants found in the other commands |
| 2077405 (54f25a462908) | rlbox read sandbox data twice | complete, no variants found: read every user (graphite, font tables, woff2, hunspell, SoundTouch, expat, Ogg) |
| 2077730 (c877c0614d63) | null gradient stops, or stops of another backend, in the cairo draw target | not applicable to the cairo code that the fork removed; Skia and WebGL check |
| 2078649 (b5a7d53b5968) | texture pages of accelerated canvas shared between content processes | complete, no variants found |
| 2078904 (0f295923dfb7) | `ExtractSubset` of a snapshot without its lock while the draw target changes it | complete, no variants found |
| 2078989 (cc0cadee4768, 1fa484597bb0) | recorded objects deleted during recording | complete, no variants found |
| 2078990 (e861dd80e4c4) | user font load could run script at an unsafe time | complete, no variants found |
| 2079057 (1e643a857bfb) | font set registered with the platform font list while it was being destroyed | complete, no variants found |
| 2079069 (3f0e52fe9455) | inner image of `ImageWrapper` and `MultipartImage` replaced during a call to it | complete, no variants found |
| 2079072 (607059d38187) | `bindBufferRange` recorded a range that the driver had rejected | complete, no variants found |
| 2079676 (b3cb7d1aba25) | OffscreenCanvas used on another thread than its context | complete, no variants found; weak lead on `MaybeRandomizePixels` |
| 2080102 (3a6acbe1080b) | SVG image flushes while it is drawn | complete, no variants found |
| 2080133 (8c27489c2b0c) | transform feedback varyings with unexpected types | complete, no variants found |
| 2080581 (6e2c0fd5c765) | integer overflow of the size of a text run (32-bit) | complete, no variants found |
| 2081261 (105fac7457a0) | clears used the page's colour mask per draw buffer | complete, no variants found |
| 2081550 (03642f06d8b1) | viewer of an SVG image destroyed when script can't run safely | complete, no variants found |
| 2081705 (2623442ed1e3) | draw target around a canvas on the stack kept after the page | complete; weak lead on `PrintTranslator` |
| 2081959 (cc717c4f27a7) | ownership of the font data of a shared FT_Face | complete, no variants found |
| 2082006 (5e83b9721b0b) | FT_Face used by two threads | complete for glyphs; weak lead on unlocked table reads |
| 2082289 (c6cf0bf8e2f5, ce905a34a96f, 80a598976544) | shaping tables passed to the system's FreeType | complete, no variants found |
| 2082451 (182a4bbf2e7b) | `mPlatformFontEntry` read without a lock | complete, no variants found |
| 2082762 (7f91ca274da6) | exponential work in COLRv1 | complete (denial of service only) |
| 2083024 (e0c6a0bc17e0, reverted by 9b6b030eb7c4) | canvas context freed during `getContext` | complete: a28ec7f648ed (strong local reference) stays, and 4cc8cf47fb8a (bug 2083426) replaces the reverted part; nothing open |
| 2083546 (f4ff3892f830, 895872054019) | ligature across two frames | complete, no variants found |
| 2084677 (ce194fb30624, reverted by b544de392ed1) | WebGL memory report from another thread | superseded by 2087324 |
| 2087324 (ba26f55c646c, 53fa8fe451d4) | the same | complete, no variants found; other memory reporters in gfx/ only listed, not read |
| 2089680 (99264c48ab06) | `VectorImage` freed by its own notifications | complete, no variants found |
| 2090893 (6272f06d9868) | raw `canvasElement` in `InvalidateElement` | complete, no variants found |
| 2091968 (198002b7dda0) | spacing buffer in `GetAdvanceWidth` sized for the wrong range | complete, no variants found |

## What I looked at, and what not

- Read in full or nearly so: the parent side of WebGL texture uploads, draws, programs, framebuffers and readback; the client side of contexts and extensions; planar image code in gfx/layers, gfx/ycbcr, image/decoders/nsAVIFDecoder.cpp and the users in dom/media; recorded drawing, print targets and the font code in gfx/2d and gfx/thebes; the SVG and multipart image code; every user of rlbox.
- Only the diff: bug 2068592. The FreeType update: only the files that Mozilla patched, the options and the list of new files, not the 9700 changed lines.
- Not tested: Windows, macOS and Android code was only read, and finding 1 was only run on Mesa (llvmpipe and softpipe), not on ANGLE or a hardware driver.
