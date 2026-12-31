# gfx-canvas-image (fifth audit)

One finding, then weak leads, then a table of all bugs in the group.

## 1. A worker can drop the last reference to a downloaded font's gfxFontEntry, whose destructor changes the main-thread-only UserFontCache table [WEB on Windows; any platform when a font gets installed or removed]. CONFIRMED (assertion reproduced on Linux with a font installed at run time; the web-only trigger on Windows is read, not run)

- Severity guess: sec-high. Data race on a non-thread-safe hashtable of raw `gfxFontEntry*` in a content process, with both sides driven by the page: use after free of the table's storage while it is iterated, or resurrection of an entry whose count is already 0.
- Original fixes: bug 2082451 (182a4bbf2e7b, 2026-11-03), which put `gfxUserFontEntry::mPlatformFontEntry` under `mLock` and added `SetPlatformFontEntry` (the second audit rated it complete); in this audit's range bug 2045607 (a6be51af182f), a strong reference in `GetFontAt`, and bug 2045518 (b32d1393cbea), the lock for `mFamilyName`; and bug 2028879 (2546f3295f38), which made the user font cache main-thread-only and proxied the release in `~gfxUserFontEntry`. The other place that releases `mPlatformFontEntry` was missed.
- Where: `gfx/thebes/gfxUserFontSet.h`, `gfxUserFontEntry::SetPlatformFontEntry`:

      void SetPlatformFontEntry(RefPtr<gfxFontEntry>&& aFontEntry) MOZ_EXCLUDES(mLock) {
        mozilla::AutoWriteLock lock(mLock);
        mPlatformFontEntry = std::move(aFontEntry);   // releases the old entry on this thread
      }

  and `gfx/thebes/gfxFontEntry.cpp`, `gfxFontEntry::~gfxFontEntry`: `if (mIsDataUserFont) { gfxUserFontSet::UserFontCache::ForgetFont(this); }`. `ForgetFont` has only `MOZ_ASSERT(NS_IsMainThread())` and then iterates over `sUserFonts` and removes entries.
- Path: a worker makes `new FontFace("t", "local(X), url(Y)")` and uses it in an OffscreenCanvas. `DoLoadNextSrc` runs on the worker, doesn't find X, notes `mSeenLocalSource = true`, and has the main thread load Y (`LoadPlatformFont` -> `CacheFont`, entry P). Later `gfxPlatformFontList::RebuildLocalFonts(true)` -> `ForgetLocalFace` -> `LoadCanceled()` resets the state to NOT_LOADED but keeps P, because P isn't a local font. The next text call on the worker runs `Load()` -> `DoLoadNextSrc()` again, finds X this time and calls `SetPlatformFontEntry(local entry)` on the worker: P's last reference goes away there, `~gfxFontEntry` -> `ForgetFont` on the worker.
- Who can make X appear: (a) all platforms: a font gets installed or enabled while the page is open. (b) Windows, page only: with DirectWrite the shared list has no local-face names until something asks for them, so `LookupInSharedFaceNameList` uses `FontList::SearchForLocalFace`; for a family that isn't initialized yet that calls `InitializeFamily`, which off the main thread only dispatches a runnable and returns false (`if (!NS_IsMainThread() ...) { NS_DispatchToMainThread(new InitializeFamilyRunnable(...)); return aFamily->IsInitialized(); }`), so the first lookup on a worker fails for an installed font and later ones succeed. The page then makes the child call `RebuildLocalFonts(true)` by drawing a character that no loaded cmap has (`StartCmapLoading` -> parent -> `NotifyUpdatedFonts(false)` -> `UpdateFontList(false)` -> `ForceGlobalReflowLocked(FontsChanged)`).
- Effect in a release build: the main thread uses `sUserFonts` without a lock at the same time (`CacheFont` -> `PutEntry` can grow and free the storage, `GetFont` -> `KeyEquals` dereferences the raw entry and returns it to a `RefPtr`), all started by the page's own font loads.
- Reproducer: `cd /home/at/tmp/secaudit5/work/gfx-canvas-image/t && timeout 200 python3 fontworker.py R2 dbg` (private fontconfig directory, a font is copied into it after the page has loaded; content sandbox off only so that the child may read that directory). Result: `Assertion failure: NS_IsMainThread(), at gfx/thebes/gfxUserFontSet.cpp:1349`, stack ForgetFont <- ~gfxFontEntry <- ~gfxFontconfigFontEntry <- gfxFontEntry::Release <- gfxUserFontEntry::DoLoadNextSrc <- gfxFontGroup::GetFirstValidFont <- CanvasRenderingContext2D::DrawOrMeasureText, on the DOM worker.
- Checked again afterwards: the fixed wait of 9 s in `fontworker.py` can be too short (4 of 4 runs missed the race). `fontworker_poll.py` (same arguments) waits until the parent has seen the new font, and hit the assertion in 2 of 2 runs.
- Refutation tried: the entry is kept alive by a `gfxFont` only while one exists (it expires from gfxFontCache on the main thread after some seconds without use, or was never made if the page only loads the font). The other route, a `gfxFont` that the worker releases last after `gfxFontCache::Flush()`, does destroy the `gfxFont` on the worker (seen in gdb), but there the `gfxUserFontEntry` always outlives it (font group -> font set -> family -> user font entry), so the entry itself then dies on the main thread.
- Earlier audits: the third one lists as a weak lead that a worker releasing the last gfxFont after a flush would reach `ForgetFont`; that route is the refuted one above, this one is new.
- Upstream: same code in origin/main (e98bc733c15b); the fork has no changes in these functions.
- Fix: in `SetPlatformFontEntry` swap the old entry out under the lock and, off the main thread, give it to `NS_ReleaseOnMainThread`, as `~gfxUserFontEntry` does. Sturdier: guard `sUserFonts` with a mutex and let `GetFont` take a reference only if the count isn't 0, or proxy the whole destruction when `mIsDataUserFont`.

## Weak leads

- `DrawTargetRecording::PopLayer` (gfx/2d/DrawTargetRecording.cpp; also upstream) uses `mPushedLayers.back()`/`pop_back()` without a check, while `DrawTargetSkia::PopLayer` has `MOZ_RELEASE_ASSERT(!mPushedLayers.empty())`. On Windows the parent replays a child's page recording into such a target (`RemotePrintJobParent::PrintPage` -> `PrintTranslator::TranslateRecording` -> `RecordedPopLayer::PlayEvent`; target from `PrintTargetWindows::MakeDrawTarget`), so a compromised child can send POPLAYER without a push [CP, during a print to a GDI printer]. Release builds for Windows have STL hardening on by default (`want_stl_hardening` in build/moz.configure/toolchain.configure -> `_MSVC_STL_HARDENING=1`), so this should be a controlled crash of the parent, not a stray write; I didn't check the MSVC headers or a built binary. A build with `--disable-stl-hardening` would write out of bounds. Fix: the same release assertion, or return without a pop.
- `WebGLVertexArray::kMaxAttribs = 32` (dom/canvas/WebGLVertexArray.h) sizes `mBindings`/`mDescs`, but `limits.maxVertexAttribs` is taken from the driver unclamped (`MakeLimits` in dom/canvas/WebGLContextValidate.cpp). Same mistake as bug 2042782; it needs a driver that reports more than 32, and I know of none. Fix: `std::min` with `kMaxAttribs` in `MakeLimits`.
- `gfxFontEntry::TestCharacterMap` on a worker reads the shared character map without a lock while `gfxPlatformFontList::InitFontList` on the main thread deletes the old shared font list; needs a full rebuild of the font list at that moment, out-of-bounds read at most.
- `AnimationFrameDiscardingQueue`/`AnimationFrameRecyclingQueue` (image/AnimationFrameBuffer.cpp) trust the frame index in release builds (only `MOZ_ASSERT` before `mDisplay.front()`/`pop_front()`); no way found to get a wrong index after the fix of bug 2045775.
- `MozCachedOHTTPProtocolHandler.newChannel` (browser/components/mozcachedohttp/MozCachedOHTTPProtocolHandler.sys.mjs) lacks the image-type check that bugs 2044313 and 2050364 gave to the other image protocols; only the system principal and the privileged about: process can load moz-cached-ohttp:.
- `HTMLCanvasElement::CallPrintCallback` (dom/html/HTMLCanvasElement.cpp) calls `callback->Call()` without a null check; a page that clears another canvas's `mozPrintCallback` from a print callback should get a null dereference in the content process [WEB, only a crash; read, not run].

## Table

"Read" means the fix, its callers and the sibling code named; "diff only" means just that. For every bug the last action upstream is a landing, and the fixed code is still there.

| Bug | What | Result |
|---|---|---|
| 1927289 (parts 2, 3) | client WebGL objects after context loss | complete, no variants found (both diffs skimmed, remaining users of State()/Limits() read) |
| 2025369 | path vertex capacity after failed BufferData | complete, no variants found (read) |
| 2042782 | maxColorDrawBuffers over a fixed array | complete; weak lead kMaxAttribs; all other limits read |
| 2044313 | page-icon:, moz-icon:, moz-remote-image: outside image contexts | complete with follow-up 2050364; weak lead moz-cached-ohttp: |
| 2045184 | resurrection in ~SharedContextWebgl | complete, no variants found (destructors of the related classes read) |
| 2045185 | CreateSimilarDrawTarget sizes | complete, no variants found (read) |
| 2045378 | fontconfig descriptor paths | complete; the remaining gap on Windows and macOS is known (#120) |
| 2045512 (two commits) | recording surfaces of the wrong type while printing | complete; all casts of surfaces, filters, paths, stops and fonts in gfx/2d, dom/canvas and gfx/layers read; weak lead CallPrintCallback |
| 2045518 | gfxFontEntry::mFamilyName without the lock | variant: see 1 |
| 2045607 | no strong reference in GetFontAt | variant: see 1 |
| 2045624 | AVIF tile data freed under dav1d | complete, no variants found (decoder read whole) |
| 2045626 | convolver ranges | complete, no variants found (SkConvolver, DownscalingFilter and Downscaler read; the row arithmetic of BGRAConvolve2D simulated for all sizes up to 260x260 and 1500 random larger ones, no index out of range) |
| 2045741 | transform feedback state after failed varyings/link | complete, no variants found (client and host programs, transform feedback, queries, samplers and syncs read) |
| 2045746 (two commits) | reference to CurrentState() across a flush | complete, no variants found (nearly all of CanvasRenderingContext2D.cpp read) |
| 2045767 | unbalanced PushLayerWithBlend | complete; weak lead DrawTargetRecording::PopLayer |
| 2045771 | kern subtable length | complete, no variants found (all kern formats read) |
| 2045775 | frame recycling queue race | complete; weak lead on the frame queues |
| 2047729 | pixels of an unmapped SourceSurfaceSharedData | complete, no variants found (read) |
| 2049405 | fontconfig font entry shared between threads | complete, no variants found (diff; lazily set members of the font entries and font lists of all platforms checked for their lock) |
| 2049407 part 1 | canvas observers after destruction | not examined further (diff only), because an earlier audit covered it |
| 2050151 | unsealed snapshot memory | complete, no variants found (read) |
| 2050626 | cross-origin redirect back to the page's origin | complete, no variants found (img, video, SVG images, ImageBitmap, VideoFrame, WebGL and WebGPU uploads read; captureStream is known) |
| 2051666 | DirectWrite descriptor from a child | complete, no variants found (same validation on all platforms; see #120) |
| 2052703 | JXL CMYK buffer size | complete, no variants found (decoder read) |
| 2053273 (two commits) | glyph counts from Graphite | complete, no variants found (read) |
| 2053576 | detailed glyph count over the field size | complete, no variants found (read) |
| 2053583 | partial glyph data after a shaper fails | complete, no variants found (read) |

Also read without a finding: gfxMathTable, gfxSVGGlyphs, the paint transforms in COLRFonts, the name table code in gfxFontUtils, the values that come out of the RLBox sandboxes of Graphite, expat, OTS, woff2, ogg and soundtouch, RecordedEventImpl.h from RecordedDrawTargetCreation on, CanvasTranslator.

Not done: no WebGL or accelerated canvas test was run in a browser (code reading only); the Windows, macOS and Android paths are read, not run; LSX and the vertical AVX2/NEON convolution code not read to the end.
