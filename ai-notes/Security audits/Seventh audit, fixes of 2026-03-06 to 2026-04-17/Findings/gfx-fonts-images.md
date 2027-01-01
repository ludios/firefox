# gfx-fonts-images (audit 7)

Tree: /home/at/tmp/secaudit7-src (b7849d4f0b61). Upstream compared with origin/main 249bbe33a9a0.

Everything here was found by reading. I ran no browser, shell, build or fuzzer, and there are no reproducers.

## A. One SetCharacterMap message with a malformed bit set hangs or crashes the parent process

- Rating: CONFIRMED by reading every link (not run). Severity: low [CP], all platforms with the shared font list. Denial of service only; no memory corruption found.
- Original fix: bug 2027979 (d10697752728), which checks block indexes of the shared font list in the parent. Same message; the fix is incomplete for a malformed map.
- Variant: `gfx/ipc/GfxMessageUtils.h` line 559 reads `gfxSparseBitSet` with no validity check: `DEFINE_IPC_SERIALIZER_WITH_FIELDS(gfxSparseBitSet, mBlockIndex, mBlocks);`
- Path: `PContent::SetCharacterMap` -> `ContentParent::RecvSetCharacterMap` -> `gfxPlatformFontList::SetCharacterMap` (checks the generation and the family and face index, all of which a child knows) -> `GetShmemCharMap` -> `ShmemCharMapHashEntry` -> `SharedBitSet::RequiredSize` (gfxSparseBitSet.h 349): `size_t len = aBitset.mBlockIndex.Length(); ... for (uint16_t i = 0; i < len; i++)`. With more than 65535 entries the loop never ends, on the parent's main thread. With an entry that is not NO_BLOCK and not below `mBlocks.Length()`, the constructor's `aBitset.mBlocks[...]` runs into nsTArray's release bounds check, which crashes the parent.
- Refutation tried: `RequiredSize` and the constructor count the same blocks for a length up to 65535, so the buffer is never too small.
- Upstream: same code.
- Fix: a hand-written `ParamTraits<gfxSparseBitSet>::Read` that fails when `mBlockIndex.Length()` is above 0x1100 or an index is neither NO_BLOCK nor below `mBlocks.Length()`.

## B. The system font options are freed on the main thread while a worker reads them (Linux)

- Rating: CONFIRMED by reading every link (not run). Severity: low. [WEB] only in part: a page supplies the worker, but something outside the page has to change the installed fonts at the same moment. Linux/GTK, content process, read-only use after free.
- Original fix: the family of bugs 2028879, 2028888, 2028889, 2029314 (font data shared by threads without a lock). This member was missed.
- Variant: `gfx/thebes/gfxFcPlatformFontList.cpp`. `mSystemFontOptions` is a raw `cairo_font_options_t*` with no lock annotation (gfxFcPlatformFontList.h 399).
  - Reader, line 3264: `void gfxFcPlatformFontList::SubstituteSystemFontOptions(FcPattern* aPattern) { if (mSystemFontOptions) { cairo_ft_font_options_substitute(mSystemFontOptions, aPattern);`
  - Writer, lines 3164 and 3250: `ClearSystemFontOptions()` calls `cairo_font_options_destroy(mSystemFontOptions)`; `UpdateSystemFontOptionsFromIpc` calls it and then allocates new options.
- Path of the reader: text in an OffscreenCanvas on a DOM worker -> `gfxFontGroup::GetFontAt` -> `gfxFontEntry::FindOrMakeFont` (no font list lock) -> `gfxFontconfigFontEntry::CreateFontInstance` -> `PreparePattern` -> `SubstituteSystemFontOptions`.
- Path of the writer: the parent's `CheckFontUpdates` timer sees a changed fontconfig configuration -> `ContentParent::NotifyUpdatedFonts(true)` -> `ContentChild::RecvRebuildFontList` -> `gfxPlatformFontList::InitFontList` -> `InitSharedFontListForPlatform` -> `UpdateSystemFontOptionsFromIpc`. `InitFontList` holds the list's `mLock`; the reader doesn't take it.
- Effect: the worker reads a freed cairo options struct. From memory of cairo's source, which I did not open: the struct has a string pointer (the variations) that gets copied into the pattern.
- Refutation tried: I looked for a way for a page to cause a full rebuild and found none. `LoadCmapsRunnable` only sends `NotifyUpdatedFonts(false)`, which doesn't rebuild. The other triggers are two prefs. The race window is a few instructions. Stylo threads aren't affected, because the main thread waits for them.
- Same trigger as the known weak lead about `InitFontList` deleting the shared list under workers (secvar2-2026-12-26, gfx-canvas-image.md), but a different object, so a fix of that one wouldn't cover this.
- Upstream: same code (origin/main 249bbe33a9a0).
- Fix: keep the options in a small refcounted or copied value behind its own mutex, and let `SubstituteSystemFontOptions` copy it under the mutex. `mFreetypeLcdSetting` belongs in the same value.

## C. Three unchecked values in a child's font and text data abort the compositor's process

- Rating: CONFIRMED by reading (not run). Severity: low [CP]. Denial of service only. In upstream too, all three.
- On Linux there is no GPU process by default, so (1) ends the whole browser. On Windows, macOS and Android it ends the GPU process.
- Original fixes: 2023191 and 2023364 (fonts from a child, handled in the parent). Rust panics abort: `panic = "abort"` in Cargo.toml's release profile.
1. All platforms: a glyph index of 0x04000000 or more. `GlyphKey::new` (gfx/wr/wr_glyph_rasterizer/src/rasterizer.rs 1130) has `assert_eq!(0, index & 0xFC000000);`. The index comes from the child's `TextRunKey.glyphs`; `TextRunTemplate::resolve` (webrender/src/prim_store/text_run.rs) checks the font instance's namespace but copies `index: glyph.index` as it is, and `TextRun::request_resources` builds the keys. Fix: skip such glyphs in `resolve`.
2. macOS: `OpAddRawFont` with a `fontIndex` other than 0. `ReadRawFont` (gfx/layers/wr/WebRenderBridgeParent.cpp 672) passes `aOp.fontIndex()` on, and `add_raw_font` (platform/macos/font.rs 254) has `assert_eq!(index, 0);`. Fix: refuse a nonzero index in `ReadRawFont`; the sanitizer's output always has exactly one face.
3. Windows, macOS, Android (where a GPU process exists): WOFF2 bytes in `OpAddRawFont`, or in a recorded font of a canvas. `RLBoxProcessWOFF2` (gfx/ots/RLBoxWOFF2Host.cpp 176) calls `RLBoxWOFF2SandboxPool::sSingleton->PopOrCreate(...)`. Only `nsLayoutStatics::Initialize` creates the pool, and `nsComponentManagerImpl::Init` calls that only in the parent and content processes, so it is null in the GPU process. Fix: `NS_ENSURE_TRUE(RLBoxWOFF2SandboxPool::sSingleton, false);`.
- Refutation tried: a child that isn't compromised sends none of these (it sends sanitized single-face fonts and 16-bit glyph ids).
- These are the ones I met in the font path, not a survey of WebRender's panics; `GlyphRasterizer::request_glyphs` also has `assert!(self.has_font(font.font_key))`, which I didn't trace.

## Weak leads

- `gfxFontconfigFontEntry::GetHBFace` (gfxFcPlatformFontList.cpp, from 2015952) publishes `mHBFace` before it creates `mFontTableCache`. For a font that needs the fallback (not sfnt, installed), a second thread in that window recurses through `GetFontTableInternal` -> `hb_face_reference_table` -> `HBGetTable` until the cache appears; if the first thread is descheduled, the stack overflows. Creating the cache first would avoid it.
- `gfxHarfBuzzShaper::FindGlyf` fills `mLocaTable`, `mGlyfTable` and `mLoadedLocaGlyf` without `mMutex` when reached through `GetHBFont()` outside ShapeText (`COLRFonts::GetColorGlyphBounds`): at worst wrong bounds or a leaked blob.
- `FindGlyf` on 32-bit: `offset + sizeof(Glyf) > len` can wrap; installed fonts only.
- OTS `ParseDeltaSetIndexMap` (variations.cc) reads a format 1 map (32-bit count) as format 0, so its real length isn't checked. HarfBuzz and COLRFonts check for themselves; it matters only for DirectWrite and CoreText.
- OTS `ParseGlyphVariationDataArray` (gvar.cc) doesn't check the end offset of the last glyph that has data, nor decreasing offsets. FreeType and HarfBuzz clamp; it matters only for DirectWrite and CoreText.
- OTS `ParseCompositeGlyph` (glyf.cc) removes its edits with `edits.erase(edits.begin())`, which is quadratic: a composite glyph with 32767 empty components moves some 6 GB, and a font can have many such glyphs. Content process only; not measured.
- Not security: `nsBMPEncoder::AddImageFrame` writes black for RGBA input; since the fix of 2029427, `gfxOTSMessageContext::Message` no longer recognizes the "bbox was incorrect" warnings that it collects by format string; an interlaced PNG with an EXIF orientation is probably drawn garbled (not tested).

## Every bug in the group

"Complete" means that the fix is in the tree, covers its own case, and that I found no variant.

| Bug | What | Result |
| --- | --- | --- |
| 2015267 | ConvolveMatrix kernel size overflow | complete, no variants found |
| 2015952 | font table cache blob lifetimes | complete; weak lead in `GetHBFace` |
| 2017867 | OTS: CFF private dict offsets | complete, no variants found |
| 2021863 | HarfBuzz: stch | complete, still applied |
| 2022252 | size of a BMP inside an ICO | complete; read only the diff for ICO and BMP (earlier audits read them) |
| 2023191 | WROTSAlloc growth | complete; see C for the same function |
| 2023364 | COLRv1 data in shared memory | complete; see C for other values from a child |
| 2024077 | SkConvolver, used by the image downscaler | complete, no variants found |
| 2024357 | VectorImage replaced during notifications | complete, no variants found |
| 2026277 | PowCache index | complete, no variants found |
| 2026289 | GdkPixbuf icon | complete; Windows and macOS icon code read too |
| 2026296 | FontFaceSet posts | complete, no variants found |
| 2026297 | displacement map coordinates | complete, no variants found |
| 2026378 | libpng setjmp in the encoder | complete, no variants found |
| 2026426 | libpng update | complete; superseded by 1.6.59 |
| 2027269 | opacity on A8 | complete, no variants found |
| 2027302 | screens used on worker threads | complete, no variants found |
| 2027979 | shared font list block indexes | variant: see A |
| 2028627 | generation of the font list read through a raw list pointer | read only the diff; the remaining raw pointers are a known lead |
| 2028879 | user font cache used off the main thread | complete with 2082451 and 9d2bd0f53579, the fork's fix of 5I1 that hasn't landed on `prime` yet; B is of the same kind |
| 2028887 | COLRFonts: 32-bit product in ItemVariationData | complete, no variants found |
| 2028888 | reference to cached glyph metrics returned after unlocking | variant of the same kind: see B |
| 2028889 | character map hash used when a map is removed | complete; read only the diff |
| 2029294 | row handling of the PNG decoder | complete, no variants found |
| 2029300 | HarfBuzz: morx accelerators | complete, still applied |
| 2029304 | OTS: cmap format 12; bounds check in `FindGlyf` | complete, no variants found |
| 2029305 | HarfBuzz: CFF2 blend product | complete, still applied |
| 2029314 | shaper tables shared by threads | complete; weak lead in `FindGlyf` |
| 2029427 | OTS: format strings | complete; lost a warning (see "Not security") |
| 2029472 | RasterImage and surface cache eviction | complete; superseded by 2057308 |
| 2029889 | HarfBuzz: VarData::get_size | complete, still applied |
| 2030106 | MultipartImage replaced during notifications | complete, no variants found |

## Not examined, or only partly

- OTS: silf, sill, math, stat, kern, name, post, vdmx, layout, gsub, gpos and gdef. Graphite runs in a sandbox, and the layout tables are checked again by HarfBuzz.
- HarfBuzz: the apply code of kerx, ankr and trak (system fonts only; web fonts lose these tables).
- CoreTextFontList.cpp from line 760 on, and gfxFT2FontList.cpp from line 760 on.
- The AVIF and JXL decoders (covered by earlier audits).
- Nothing was run: neither ffasan.ready nor ffdbg-new.ready existed when I last looked (12:59), and the load was about 60.
