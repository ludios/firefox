# gfx-canvas-filters

Status: done; all 14 commits were examined. Everything is by reading, except two small simulations of the convolver (below). Nothing was run in a browser: finding 1 needs a forged canvas recording, finding 2 is Windows only, and the sanitizer and debug builds (`ffasan.ready`, `ffdbg.ready`) weren't there at the end.

## Findings

### 1. A specular lighting filter without an exponent lights with an uninitialised power table

- Rating: CONFIRMED (every link read, not run: a canvas recording can't be written from script). [CP], all platforms. Severity guess: sec-moderate, as for the original: up to 514 bytes per node of the heap of the GPU process (or of the parent where there is none) readable by a compromised content process.
- Original: bug 2018405, 4bc9c2f9b62e "uninitialized lookup tables" (component transfer tables of FilterNodeSoftware that are left unfilled when an attribute is missing). Same file, same mistake, other table.
- Variant: `gfx/2d/FilterNodeSoftware.cpp`, `PowCache`, `SpecularLightingSoftware`.

      PowCache() : mNumPowTablePreSquares(-1) {}          // uint16_t mPowTable[257] isn't initialised
      void CacheForExponent(Float aExponent) {
        if (aExponent <= 0) { mNumPowTablePreSquares = -1; return; }
      ...
      SpecularLightingSoftware() : mSpecularConstant(0), mSpecularExponent(0), ...
      Prepare(): mPowCache.CacheForExponent(mSpecularExponent);
      LightPixel(): MOZ_ASSERT(mPowCache.HasPowerTable());   // debug only
                    specularNHi = uint32_t(mSpecularConstantInt) * mPowCache.Pow(dotNHi) >> 8;

  `SetAttribute(ATT_SPECULAR_LIGHTING_SPECULAR_EXPONENT)` clamps to 1..128, but nothing makes a recording send that attribute, and the constructor's default is 0.
- Path: the content process sends over PCanvas `RecordedFilterNodeCreation` (POINT_SPECULAR, SPOT_SPECULAR or DISTANT_SPECULAR; `FilterNodeSoftware::Create` does `MakeRefPtr<FilterNodeLightingSoftware<...>>()`, so the object is on the heap), `RecordedFilterNodeSetAttribute` for the specular constant, surface scale and colour, `RecordedFilterNodeSetInput`, `RecordedDrawFilter` on a canvas, then reads the canvas back (the normal snapshot and data surface events of CanvasTranslator). `FilterNodeLightingSoftware::DoRender` → `Prepare()` → `LightPixel()` per pixel. `dotNHi >> 7` is the index into the table, which the sender picks with the geometry of the light and of the input's alpha; constant and colour scale the 16-bit entry so that all its bits can be got from 8-bit channels.
- Refutation attempts: the web path (`FilterSupport.cpp`, `LightingAttributes`) always sets the exponent, so a page can't do it. `DiffuseLightingSoftware` has no table. `SpotLightSoftware` has a `PowCache` too but asks `HasPowerTable()` before it uses it. mozjemalloc poisons only the first bytes of a freed block in release builds, so most of the table keeps old contents. The third audit mentions it as a weak lead (`Findings/gfx-canvas-image.md`); nothing was done about it, and it isn't among the "Known holes that are left".
- Upstream: `origin/main` has the same code.
- Fix: `uint16_t mPowTable[sCacheSize] = {};`, or a default exponent of 1 in the constructor of `SpecularLightingSoftware` (the default of the specification), which fills the table.

### 2. The fork's lock for the release of a DirectWrite font stream covers only one of the two stream classes

- Rating: WEAK as a vulnerability (the mistake is certain by reading, but no path was found on which a thread gets the stream back during its last release); [WEB] if there is one, Windows only. Severity guess: sec-low. Worth doing because the fix is three lines and was already judged right for the twin.
- Original: the fork's 398c3692b226 "Lock DWriteFontFileStream::Release from the decrement on" (`gfx/2d/NativeFontResourceDWrite.cpp`). Not tied to a bug of this group; found while reading the fonts of 2016367.
- Variant: `gfx/thebes/gfxDWriteCommon.cpp`, `gfxDWriteFontFileStream::Release`, the class for web fonts in the content process, which has the same map of streams by key and still has the old code:

      uint32_t count = --mRefCnt;
      if (count == 0) {
        // Avoid locking unless necessary. Verify the refcount hasn't changed
        // while locked. Delete within the scope of the lock when zero.
        StaticMutexAutoLock lock(sFontFileStreamsMutex);
        if (0 != mRefCnt) {
          return mRefCnt;
        }
        delete this;
      }

- Path: thread A decrements to 0 and hasn't locked yet; thread B calls `gfxDWriteFontFileLoader::CreateStreamFromKey`, which finds the stream in the map under the lock and adds a reference, and then releases it, so its count is 0 as well; whichever locks first deletes the stream, and the other reads `mRefCnt` of freed memory and, if that is 0, deletes it a second time. `CreateStreamFromKey` is called by DirectWrite, by `gfxDWriteFontEntry::InitSkrifaFontFace`, by `ScaledFontDWrite` (font file data) and by Skia's `SkTypeface_win_dw.cpp` (`openStream`), which can be on other threads than the main thread.
- Refutation attempts: all those callers start from an `IDWriteFontFile` or a font face. The `gfxDWriteFontEntry` of a web font holds `mFontFileStream` as long as `mFontFile`, and DirectWrite presumably holds the stream as long as a face uses it, so the count should get to 0 only once nobody has the key any more. A font face that outlives its font entry (a `ScaledFont` or `SkTypeface` held by a recording or by a worker's canvas) is the case to look at; whether DirectWrite gives its stream back while a face exists can't be seen from the source.
- Upstream: `origin/main` has the old code in both classes.
- Fix: as in 398c3692b226, take `sFontFileStreamsMutex` before the decrement.

## Filter node attributes: what is refused where (`gfx/2d/FilterNodeSoftware.cpp`)

"Recording" is a canvas or blob recording from a compromised content process (`RecordedFilterNodeSetAttribute`): the type of the argument and the filter type are constrained and the payload's size is checked per type, the values aren't. There is no Direct2D and no Cairo implementation in this tree any more; FilterNodeSkia doesn't exist, DrawTargetSkia draws filters with the software nodes, and DrawTargetWebgl's `FilterNodeWebgl` forwards every attribute to an inner software node and accelerates only crop, opacity, colour matrix, blur and the like.

| Node | Attributes and what happens with bad values |
|---|---|
| BLEND | mode: any uint32, cast unchecked; `ApplyBlending_SIMD` has a default (no result) and the Skia path maps unknown to OVER. Harmless |
| TRANSFORM | sampling filter: cast unchecked, only ever compared with POINT. Matrix: singular, NaN, infinite or huge gives an empty rect (`Invert`, `ToIntRect`) |
| MORPHOLOGY | radii clamped to 0..100000, inflated rects checked with `Overflows()`; operator: everything that isn't ERODE is DILATE |
| COLOR_MATRIX | elements clamped in `ApplyColorMatrix_Scalar`; NaN gives wrong colours only; alpha mode only compared |
| FLOOD | colour converted per channel; NaN gives a wrong colour |
| TILE | source rect unchecked; empty gives nothing; loops in int64. A 1x1 tile over a big rect is slow |
| TABLE/DISCRETE/LINEAR/GAMMA_TRANSFER | fewer than 2 (table) or 1 (discrete) entries is the identity since 4bc9c2f9b62e and the fork's 522291794822; values rounded and clamped to 0..255; NaN 0 |
| CONVOLVE_MATRIX | size must be positive, its area is checked and must be the matrix's length, the target must be inside, divisor 0 refused; scaled values limited to 1e6; kernelUnitLength <= 0, NaN or infinite replaced; margins in double with `RectIsInt32Safe`; edge mode only compared; render rect only intersected |
| DISPLACEMENT_MAP | scale non-finite 0, huge gives an empty result; channels > A refused (2015091) |
| TURBULENCE | base frequency, seed, stitching: unchecked, lattice indexes are masked with 0xff; type: unknown gives nothing; numOctaves has no limit (slow, known) |
| ARITHMETIC_COMBINE | exactly 4 coefficients (release assertion), clamped |
| COMPOSITE | operator unchecked: unknown is a `MOZ_CRASH` (known, [CP] only) |
| GAUSSIAN/DIRECTIONAL_BLUR | deviation clamped to 0..100; NaN passes the clamp and gives a disjoint rect, so transparent; direction and edge mode only compared |
| CROP | rounded; not an int rect is empty |
| OPACITY | clamped to 0..1, NaN harmless |
| POINT/SPOT/DISTANT light | positions unchecked (NaN gives black or white); azimuth and elevation normalised; cone angle clamped to +-90, focus to 0..200 |
| DIFFUSE/SPECULAR lighting | surface scale: subnormal 0, NaN harmless; kernelUnitLength as above; constants clamped to 0..10000 and 0..255; **specular exponent clamped to 1..128, but 0 when it is never set: finding 1** |

WebRender's SVG filter graph: layout builds tables of 4x256 and kernels of at most 5x5, so a page can't reach the assertions in `filterdata.rs`; convolution, lighting, displacement, morphology, feImage, tile and turbulence are off by pref and their branches in `cs_svg_filter_node.glsl` are empty. A compromised content process can send any display list and can make the scene builder panic (weak leads).

## Examined and refuted

- Font descriptors on macOS: the fork's ad49345bf98c made `UnscaledFontMac::ValidateFontDescriptor`, which covers the index, UTF-8, NULs and the absolute path, and both users (recordings through `Factory`, and `WebRenderBridgeParent`) call it. Upstream has only the check of the index: a path that isn't UTF-8 gives a null `CFStringRef` to `CFURLCreateWithFileSystemPath` there. Instance data is checked for its length on all four platforms; variations are counted by the payload's size and clamped to the axes (macOS) or by FreeType.
- ConvolutionFilter: SSE2, NEON and LSX load coefficients with unaligned loads or one by one, so they don't have the AVX2 bug. Reads past the row: at most 28 bytes, and every row buffer (`PadBytesForSIMD`, `rowBufferWidth`) is padded to 32 bytes. The row window of `BGRAConvolve2D` and of `DownscalingFilter`/`Downscaler` was simulated with a copy of `ComputeFilterValues` (`work/gfx-canvas-filters/conv.cpp` and `window.cpp`, `g++ -O2 -std=c++20`, `./conv 0 330; ./conv 1 3000 1; ./window 3000 1 200`): no index out of range and no row used before it is written.
- WebGL: compressed upload with depth 0 on a 2D target; CPU data while a PBO is bound; `dstOffset` with respecification; overflow of a snapshot's byte size; `ImportSurfaceDescriptor` ignoring the result of `TexImage`. All sources of `TexUnpackSurface::TexOrSubImage` pass the size check of f02f0ad1c581.
- `SourceBuffer`: the move constructor and assignment take over the custom realloc and free; `Append`, `Compact` and the iterators with a removed chunk.
- `Span`: all other methods compare without adding.
- WebGPU: the code of 2018451 was reworked since. `GetFrontBufferSnapshot` refuses sizes above INT16_MAX and computes the bytes per row in size_t; every `SharedTexture*::GetSnapshot` copies only the bytes of the pixels, with release assertions on both lengths, so padding of a row isn't sent to content; `DeviceCreateSwapChain` gets the size of the readback buffer from a `CheckedInt`, and server.rs limits texture extents to 32767. `RemoteTextureMap::GetLatestBufferSnapshot`, `CanvasManagerChild::GetSnapshot`, `ExternalTexture.cpp` (`createPlane`), and `WriteTexture` and `CopyExternalImageToTexture` in `Queue.cpp` check their sizes too. All three callers of `MappedRangeGuard::Create` handle a null result. The other products of a height and a stride in dom/webgpu, dom/canvas, gfx/2d and image are limited by `AllowedSurfaceSize` or checked. External textures: content can send only a buffer, whose planes are checked against its length, or the handle of a decoded frame, which `VideoBridgeParent::LookupTexture` finds by the content process's own id; IOSurface sizes and formats are read from the surface itself (for D3D11 see the weak leads). `cleared = true` for imported swap chain textures is known from the first audit.
- Copies: `CanvasUtils::ApplyImageExtraction`, `CopySurface` in HTMLCanvasElement, `SourceSurfaceSkia::ExtractSubrect`, `ScaleDataSourceSurface` in ImageBitmap.
- `FilterNodeConvolveMatrixSoftware` and `FilterNodeLightingSoftware` after the fork's 2ead512c619f (extra pixel in the requested rect): right; rects that aren't int32-safe give no result.

## Weak leads

- [CP] `gfxDWriteFontFileStream::ReadFileFragment` (`gfx/thebes/gfxDWriteCommon.cpp`) and `DWriteFontFileStream::ReadFileFragment` (`gfx/2d/NativeFontResourceDWrite.cpp`) check `fileOffset + fragmentSize > Length()`, which wraps in 64 bits: the mistake of 2016498. DirectWrite is the only caller and font offsets are 32 bits wide, so no path was found. The second audit named the class in gfx/2d already; the one in gfx/thebes, for web fonts, has it too. `fragmentSize > length || fileOffset > length - fragmentSize` costs nothing. Upstream has it too.
- [CP], Android: a font path with an embedded NUL passes `UnscaledFontFreeType::ValidateFontDescriptor` (`stat(path.c_str())` sees only the part before it) and then panics in `CString::new(..).unwrap()` in WebRender and `moz2d_renderer.rs`. A crash of the GPU or parent process only.
- [CP], macOS: `CreateVariationTagDictionaryOrNull` passes the result of `CTFontCopyVariationAxes` to `CFArrayGetCount` without a null check, and it is null for a font without axes: variations on such a font crash. Crash only.
- [CP] A display list with component transfer tables that are too short, or the wrong number of filter inputs, panics in WebRender (`filterdata.rs`, `scene_building.rs`). Crash only.
- From a compromised decoder process (not content), Windows: `ExternalTextureSourceHost::CreateFromDXGITextureHost` and `CreateFromDXGIYCbCrTextureHost` (`dom/webgpu/ExternalTexture.cpp`) import a D3D11 texture with the size and the format that the descriptor declares, and `create_texture_with_imported_d3d11_resource` in server.rs never compares them with `ID3D12Resource::GetDesc()`. Bug 2057101 added that comparison of the format to `DXGITextureHostD3D11::GetAsSurface`. The texture can only be sampled, and D3D12 limits reads by the real resource, so only a view with a format of another pixel size is left, and what a driver does with it is unknown. Upstream has it too. Fix: compare format, width and height with `GetDesc()` in server.rs.
- `DoFramePointerStackWalk` reads `*(aBp + 1)` when `aBp` may be the last word below the end of the stack (mozglue/misc/StackWalk.cpp); profiler only.
- `GetDataSurfaceInRect` checks the result of `GetDataSurface()` only with a `MOZ_ASSERT`; null under memory pressure, crash only.

## Ordinary bugs

- `render_task.rs`: a 5x5 convolution kernel loses its last four values (`[kernel[20], 0.0, 0.0, preserve_alpha]`); the feature is off.
- `UnscaledFontMac::CreateScaledFont` leaks the dictionary `varAttr` for every font with variations.
- `DownscalingFilter::DownscaleInputRow`, `Downscaler::DownscaleInputLine`: `MOZ_ASSERT(diff >= 0, "Moving backwards in the filter?")` is false for images of about 14500 rows or more that are scaled down by one to three rows (e.g. 28069 to 28067), since positions in the filter are floats; a debug build would abort, a release build uses one wrong row.
- `DrawTargetWebgl`/`FilterRect` passes `LOCAL_GL_FLOAT_MAT4` as the type of a vec4 uniform (`mFilterProgramColorOffset`); ignored in practice.
- Hardening: `--enable-stl-hardening` is on by default only for debug builds, Windows and macOS (bug 1994494), so Linux and Android release builds have unchecked `std::vector` and `std::span`; the fork could set it in its mozconfig.

## Table

| Bug | What | Result |
|---|---|---|
| 1994494 | STL hardening on Windows | not security; still in the tree, see the last ordinary bug |
| 2014001 | AVX2 vertical convolution, unaligned coefficients | complete, no variants found |
| 2014516 | alignment check of the frame pointer | complete, no variants found |
| 2015091 | channel of the displacement map | complete, no variants found (the other enums are in the table of attributes) |
| 2015179 | SourceBuffer chunk of capacity 0 | complete, no variants found |
| 2015196 | TexUnpackSurface smaller than the upload | complete, no variants found |
| 2015202 | formats of the icon decoder | complete, no variants found |
| 2016349 | kernelUnitLength of feConvolveMatrix | complete, no variants found |
| 2016351 | kernelUnitLength of lighting | complete, no variants found |
| 2016367 | index in macOS font descriptor | complete, no variants found in the fork (finding 2 was found next to it) |
| 2016423 | `ConvertIfNeeded` and used pixels per row | complete, no variants found |
| 2016498 | `Span::Subspan` | complete; the same arithmetic in two DirectWrite streams, first weak lead |
| 2018405 | uninitialised lookup tables | variant: see 1 |
| 2018451 | WebGPU presentation buffer sizes | complete, no variants found (the code was reworked since) |

## Not done

- Nothing was run on Windows, macOS or Android.
- wgpu-core's and wgpu-hal's own validation, and the messages of server.rs that have nothing to do with textures or buffers.
- Whether DirectWrite lets go of a stream while a font face exists (finding 2).
