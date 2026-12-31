# gfx-canvas-image

Read in `/home/at/tmp/secvar2-src`. The files of all four findings are byte-identical in `origin/main` (gfxDWriteFonts.cpp, WebGLContextDraw.cpp, WebGLFramebuffer.cpp, gfxFontEntry.cpp), so upstream has all four. Every bug of the group has one landing on origin/main and no backout; the only later related commit is 94127a46b637 (bug 2098830, a test for 2067971).

Browser runs were done with `~/tmp/ffperf-wk/b12` (Linux, llvmpipe/softpipe). Nothing was run on Windows or macOS, and no assertion, ASan or TSan build was used. The page and driver script are in `/home/at/tmp/secaudit3/work/gfx-canvas-image/` (`www/t.html`, `run.py`, `go.sh`).

## 1. gfxDWriteFont::mGlyphWidths is a hash table that two threads change without a common lock (Windows)

**Rating: CONFIRMED** (every link read in the code; not run, because it needs Windows).

**Severity guess: sec-high**, like 2070264, or sec-moderate because it needs a race. Web content can cause a use-after-free or heap corruption in the content process.

**Original fixes:** 2070264 (3d87e25210a8: `mFontFace`/`mFontFace5` of the DirectWrite font entry used without the lock) and 2065346 (e8707eb4d1f4: `mCharacterMap` exchanged without the write lock). Both are lazily filled members of font objects that are shared between threads.

**Variant:** `gfxDWriteFont::GetGlyphWidth`, gfx/thebes/gfxDWriteFonts.cpp:638-645 (member at gfxDWriteFonts.h:98, no lock annotation):

```cpp
int32_t gfxDWriteFont::GetGlyphWidth(uint16_t aGID) {
  if (!mGlyphWidths) {
    mGlyphWidths = std::make_unique<nsTHashMap<nsUint32HashKey, int32_t>>(128);
  }
  return mGlyphWidths->LookupOrInsertWith(
      aGID, [&] { return NS_lround(MeasureGlyphWidth(aGID) * 65536.0); });
}
```

The FreeType sibling, `gfxFT2FontBase::GetCachedGlyphMetrics`, takes `mLock` for the same kind of cache. The callers of the DirectWrite version don't share a lock:

- `gfxHarfBuzzShaper::GetGlyphHAdvance(s)` (gfxHarfBuzzShaper.cpp:383-425), on any thread: holds the shaper's `mMutex`.
- `gfxGraphiteShaper::GrGetAdvance` (gfxGraphiteShaper.cpp:63-80), main thread only: holds nothing. Its comment relies on the hash table being "robust to unknown keys", but says nothing about threads.
- `gfxFont::GetGlyphAdvance` (gfxFont.cpp:1220, called by nsMathMLChar.cpp:438), main thread: holds nothing.

**Path:**

1. The page has a web font with Graphite tables (OTS keeps sanitized Silf, Glat, Gloc, Feat, Sill) that is also a variation font, so that `gfxDWriteFont::ProvidesGlyphWidths()` is true. With ClearType off (`!mUseSubpixelPositions`), any Graphite web font will do.
2. A window and a worker of the page load it by URL; `UserFontCache` gives both the same `gfxFontEntry`.
3. The window uses `new OffscreenCanvas(...)` and the worker uses its own OffscreenCanvas. Both go through `CanvasRenderingContext2D::SetFontInternalDisconnected`, get equal `gfxFontStyle`s, and the global `gfxFontCache` returns the same `gfxFont`.
4. Both measure or draw text. The main thread shapes with Graphite and inserts without a lock. The worker can't use Graphite, so it shapes with HarfBuzz and inserts under `mMutex` only.
5. The table starts at 128 entries and grows with the number of glyphs, up to 65k. A rehash on one thread frees the entry store while the other thread looks up or inserts.

**Refutation attempts:** looked for a lock in the Graphite path (none; only the thread-local callback data), for a per-thread font cache (`gfxFontCache` is one global table with a mutex around the lookup only), for a different style key between window and worker (equal in the disconnected path), and for OTS dropping the Graphite tables (it doesn't). Two HarfBuzz users are safe, since there is one shaper per `gfxFont`.

**Fix:** guard `mGlyphWidths` with `gfxFont::mLock`: look up under a read lock, measure without it, insert under a write lock, and annotate the member with `MOZ_GUARDED_BY(mLock)`. `AddSizeOfExcludingThis` (gfxDWriteFonts.cpp:745) also reads it without a lock. Alternatively drop this cache: the HarfBuzz shaper already has `mWidthCache`.

## 2. The workaround for `first` in DrawArraysInstanced misses instanced attributes, so they can be fetched out of bounds (macOS with an Intel GPU)

**Rating: LIKELY.** The unverified link is the driver: the source and an in-tree test describe the driver bug, but I had no such Mac. A wrong result from the same loop was reproduced on Linux by forcing the workaround on.

**Severity guess: sec-high** if the driver behaves as the source says: web content makes the GPU read vertex data far outside a buffer in the process that owns the GL context, and can read the result back.

**Original fix:** 2061503 (70183d718570): `LinkedProgramInfo::GetDrawFetchLimits` checked only the first location of a matrix attribute, so the other columns were fetched without a bounds check.

**Variant:** `WebGLContext::DrawArraysInstanced`, dom/canvas/WebGLContextDraw.cpp:773-818. The comment above it says "On MacOS (Intel?), `first` in glDrawArrays also increases where instanced attribs are fetched from". The conformance test that came with it (7fa2d8b1e787, bug 1779800, `builtin-vert-attribs.html`) documents the same as `ERRATA.FIRST_ADDS_TO_INSTANCE`.

```cpp
  if (first && mBug_DrawArraysInstancedUserAttribFetchAffectedByFirst) {
    ...
    for (const auto& a : activeAttribs) {
      ...
      const auto& binding = mBoundVertexArray->AttribBinding(a.location);
      if (binding.layout.divisor) {
        hasInstancedUserAttrib = true;
      } else {
        hasVertexAttrib = true;
      }
    }
    if (hasInstancedUserAttrib && hasVertexAttrib) {
      driverFirst = 0;
    }
  }
```

The flag is set for `kIsMacOS && Vendor() == Intel` in WebGLContextValidate.cpp:561, or by `MOZ_WEBGL_WORKAROUND_FIRST_AFFECTS_INSTANCE_ID`.

**Three effects:**

- (a) If all active attributes are instanced and the shader doesn't use `gl_VertexID`, `hasVertexAttrib` stays false, so the draw keeps `first`. `GetDrawFetchLimits` (WebGLProgram.cpp:614) then puts no limit on `maxVerts` (only WebGL 1 requires an attribute with divisor 0), so `first` can be nearly 2^31, while only `instanceCount` was checked against the instanced buffers. The driver fetches at `first + instance`.
- (b) A matrix attribute whose first column has divisor 0 and a later column has divisor 1 isn't seen as instanced (if no other attribute is), so `first` isn't corrected and that column is fetched at `first + instance`.
- (c) When the correction is active, `DoVertexAttrib(a.location, first)` moves only the first column of each matrix. The other columns get wrong data, in bounds.

**Path for (a):** WebGL 2 page → `drawArraysInstanced(POINTS, bigFirst, 1, 1)` → `HostWebGLContext` → `WebGLContext::DrawArraysInstanced` → `ValidateDraw` / `GetDrawFetchLimits` pass → `gl->fDrawArraysInstanced(mode, driverFirst = bigFirst, …)`. `mMaxVertIdsPerDraw` limits only `vertCount * instanceCount`, not `first`. The fetched values are visible through the colour of the points or transform feedback.

**Reproduced:** (c), in b12 with llvmpipe. `matrix(3)` in `t.html` reads 255,255,255,255 normally and 255,0,255,255 with `MOZ_WEBGL_WORKAROUND_FIRST_AFFECTS_INSTANCE_ID=1`. `matrix(0)` is right in both.

**Refutation attempts:** looked for a limit on `first` (only `first + vertCount` fitting in uint32), and for robust buffer access in GLContextProviderCGL.mm (none requested there). The upstream test always has either a non-instanced attribute or `gl_VertexID`, so it doesn't cover (a).

**Fix:** in all three loops, go over `NumUsedLocationsByElemType(a.elemType)` locations as 2061503 does, and set `driverFirst = 0` whenever there is any instanced user attribute (drop the `hasVertexAttrib` condition). `WhatDoesVertexAttrib0Need` has the same first-column loop, harmless there.

## 3. The sRGB path of blitFramebuffer blends undefined texels into the page's result (desktop GL < 4.4, i.e. macOS)

**Rating: CONFIRMED** (reproduced on Linux with the GL version overridden to 4.1). Not verified: that a macOS driver returns another context's memory in a new texture, which is the premise of all of WebGL's lazy zeroing.

**Severity guess: sec-moderate**: a possible leak of stale GPU memory to web content, at up to half weight and only next to the edges of the source rectangle, which the page can choose and repeat.

**Original fix:** 2061499 (e965d74906f3): texture memory that wasn't fully written was treated as initialized.

**Variant:** `WebGLFramebuffer::BlitFramebuffer`, dom/canvas/WebGLFramebuffer.cpp:1676-1752, taken when `!colorSrgbMatches && !gl->IsGLES() && gl->Version() < 440` ("Mostly for Mac"; native CGL with a 4.1 core profile is the default WebGL backend there):

```cpp
    auto sizeBC = srcSize;
    ...
      gl->fTexStorage2D(LOCAL_GL_TEXTURE_2D, 1, format, sizeBC.width, sizeBC.height);
    ...
        // srgb -> linear
        gl->fBlitFramebuffer(srcP0.x, srcP0.y, srcP1.x, srcP1.y, srcP0.x, srcP0.y, srcP1.x, srcP1.y,
                             LOCAL_GL_COLOR_BUFFER_BIT, LOCAL_GL_NEAREST);
    ...
        gl->fBlitFramebuffer(srcP0.x, srcP0.y, srcP1.x, srcP1.y, dstP0.x, dstP0.y, dstP1.x, dstP1.y,
                             LOCAL_GL_COLOR_BUFFER_BIT, filter);
```

`fbB` and `fbC` have the full size of the source and are never cleared. Only the source rectangle is written to `fbB`, `DrawBlitTextureToFramebuffer` copies all of `fbB` to `fbC`, and the last blit with `LINEAR` samples up to half a texel outside the rectangle.

**Path:** WebGL 2 page → read framebuffer with an SRGB8_ALPHA8 attachment, draw framebuffer with RGBA8 → `blitFramebuffer` of a small rectangle inside the source, scaled up, `COLOR_BUFFER_BIT`, `LINEAR` → `readPixels`.

**Reproduced:** `blit()` in `t.html`, an all-green 64x64 source, rectangle 24..40 scaled to 256x256. Every pixel should be green. With GL 4.5 all 65536 pixels are. With `MESA_GL_VERSION_OVERRIDE=4.1 GALLIUM_DRIVER=softpipe` only 57600 are; an 8-pixel ring blends in the contents of an earlier render target (blue or red, depending on what the page had cleared before). Textures that the test deleted before didn't show up.

**Refutation attempts:** the current clear colour doesn't affect the ring, so nothing clears these textures. The linear → sRGB direction is fine: its last blit is NEAREST and 1:1. This is separate from the transform feedback problem with the same internal blits (known.md part 2): it needs no transform feedback, and pausing it doesn't help.

**Fix:** clearing `fbB` isn't enough for a right result (zeros would still blend in), so blit the whole source to `fbB` (source size to source size, NEAREST) instead of only the rectangle.

## 4. gfxFontEntry::HasTrackingTable publishes the table before it is parsed (mainly macOS system fonts)

**Rating: CONFIRMED** (every link read in the code; not run).

**Severity guess: sec-low**: in practice a null dereference in the content process.

**Original fix:** 2073396 (32f24ec90930): `mCheckedForVariationAxes` was set before the work that it announces.

**Variant:** gfx/thebes/gfxFontEntry.cpp:1046-1064:

```cpp
  if (!TrakTableInitialized()) {
      ...
      AutoWriteLock lock(mLock);
      if (!mTrakTable.compareExchange(kTrakTableUninitialized, trak)) {
        hb_blob_destroy(trak);
      } else if (!ParseTrakTable()) {
        hb_blob_destroy(mTrakTable.exchange(nullptr));
      }
```

`TrakTableInitialized()` is checked without the lock and becomes true at the `compareExchange`, before `ParseTrakTable()` has set `mNumTrakSizes`, `mTrakValues` and `mTrakSizeTable`. A second thread then returns true, and `TrackingForCSSPx` reads `mTrakValues[mNumTrakSizes - 1]` with both still zero. If parsing fails, the blob is destroyed while the second thread may still use it.

**Path:** main thread and a worker with OffscreenCanvas shape text for the first time with the same installed font that has a `trak` table → `gfxFont::ShapeText` (gfxFont.cpp:3732) → `HasTrackingTable()` → `TrackingForCSSPx`.

**Refutation attempts:** OTS drops `trak`, so web fonts can't reach it, which removes attacker control of the table. The caller's `mLock` is the one of the gfxFont, not of the entry. From e5c33750e725 (bug 1763414).

**Fix:** parse the local blob under the lock and store `mTrakTable` last; check `TrakTableInitialized()` again under the lock.

## Weak leads

- [CP = needs a compromised content process] `PowCache::mPowTable` (FilterNodeSoftware.cpp) is uninitialized if a recording never sets the specular exponent, so up to 514 bytes of the replaying process's heap become colours; zero the table.
- [CP] A lighting filter with a disjoint `mRenderRect` reaches the `MOZ_CRASH` in `DataAtOffset`; a displacement map with scale 0 and the same surface for both inputs may deadlock on `mChangeMutex` (not verified).
- `gfxMacFont::GetGlyphWidth` creates `mCTFont` lazily through a plain pointer: leak or unordered publication.
- `gfxFontCache::MaybeDestroy` against a revive, release and `Flush` on other threads: possible use-after-free, but needs a stall of seconds or a concurrent flush.
- A worker that drops the last reference to a web font's `gfxFontEntry` after a flush would call `UserFontCache::ForgetFont` off the main thread (only a `MOZ_ASSERT`).
- `gfxFontconfigFontEntry::GetHBFace` publishes `mHBFace` before `mFontTableCache`; the UVS code reads `mUVSOffset` twice.
- `ReadCMAPTableFormat14`: size checks leave out the 4-byte count (at most 4 bytes read past the end), and `ParseTrakTable`'s bounds checks can underflow; both need a malformed installed font.
- `HasVariationsInternal` (DirectWrite, CoreText), `IsCFF` and others set the "initialized" flag before the value; the `gfxMacFont` constructor reads the `mOpszAxis` fields without the lock: wrong rendering only.
- `CheckVertexAttribPointer` compares with the maximum of int64 rather than `GLintptr`: 32-bit builds with a native driver truncate offsets >= 2^31 (fix: `CheckedInt<GLintptr>`).
- `WebGLTexture::GenerateMipmap` marks all levels as initialized without looking at the GL error; `WebGLBuffer::BufferData` doesn't check for an error if the size is unchanged.
- `OffscreenCanvasDisplayHelper`: destroying a neutered intermediate OffscreenCanvas calls `DestroyCanvas()` and clears the new owner's registration; `DequeueCommitToCompositor` uses `mCurrentContext` without a null check after a failed resize (null dereference).
- `FontStyleCacheKey` doesn't include the document, so an adopted canvas can hit a style of its old document.

## Functional bugs seen on the way (not security, upstream too)

- After `ctx.save()`, changes of an SVG filter element that `ctx.filter` refers to are ignored: `Clone()` shares observers whose `mFilterObserverList` still points to the original list (from 2072429). Reproduced: `filter(true)` stays 255,0,0 after the filter turned green, `filter(false)` updates.
- An Adam7-interlaced PNG with a non-identity EXIF orientation isn't deinterlaced (nsPNGDecoder.cpp, `isInterlaced` false → `png_set_interlace_handling` not called), so the picture is garbled. Read only.
- `nsBMPEncoder` with `INPUT_FORMAT_RGBA` never copies the row (black image). `ImageEncoder::ExtractDataInternal` dereferences null if `GetBRGADataSourceSurfaceSync` fails.

## Bugs of the group

For each, the diff, the bug comments (where public) and the code around the fix were read, unless noted.

| Bug | What it was | Result |
| --- | --- | --- |
| 2058064 | vertexAttribPointer byteOffset narrowed by ANGLE | complete, no variants found (one weak lead, 32-bit) |
| 2058065 | texture state kept after an unexpected GL error | complete, no variants found beyond known.md part 1 (`TexImage` without Truncate) |
| 2061499 | texture regions marked initialized without being written | variant: see 3 |
| 2061503 | matrix attribute columns not bounds-checked | variant: see 2 |
| 2064358 | canvas font style and group caches out of step | complete, no variants found |
| 2064601 | feConvolveMatrix kernel size in software filters | complete, no variants found |
| 2065346 | `mCharacterMap` exchanged without the write lock | variant: see 1 |
| 2067971 | truncated JPEG shows unwritten pixels | complete, no variants found (all decoders in image/decoders read except nsIconDecoder; the jxl, dav1d, aom and webp libraries not) |
| 2068338 | stale fontGroup in canvas 2D | complete, no variants found |
| 2068344 | stale fontGroup in canvas 2D | complete, no variants found |
| 2068375 | canvas changed from within getContext options | complete, no variants found |
| 2068437 | unchecked sizes in DrawTargetCairo | complete, no variants found (the fork has no cairo; Skia sizes are limited) |
| 2068445 | canvas SVG filter observer outlives its context | complete, no variants found (other raw holders in SVGObserverUtils only skimmed) |
| 2068456 | OTS expanding stream with an initial length over the limit | complete, no variants found |
| 2070264 | DirectWrite font face members used without the lock | variant: see 1 |
| 2072429 | same observers after save()/restore() | complete for memory safety, no variants found; functional regression, see above |
| 2072467 | OffscreenCanvas lifetime / display helper | complete, no variants found |
| 2073396 | "checked" flag set before the variation axes | variant: see 4 |
| 2073969 | OffscreenCanvas lifetime / display helper | complete, no variants found |
| 2074375 | 10-bit PNG row size overflow | complete, no variants found (all of image/encoders and the toBlob callers read) |
| 2074896 | feTile rectangle math overflow | complete, no variants found |

## Not covered

- Shared font list and the members of `gfxFontFamily`/`gfxPlatformFontList`: only the lock annotations were skimmed.
- Fork commits 8a2bbbde3e3d (data: image URIs) and 36079943e5f0 (image cache keys) were set aside by subject, not reviewed.
- `ReadPixelsPbo` offsets and `CheckBindBufferRange` weren't read again (an earlier audit did, for 2079072).
- EXIF parsing, nsIconDecoder.
