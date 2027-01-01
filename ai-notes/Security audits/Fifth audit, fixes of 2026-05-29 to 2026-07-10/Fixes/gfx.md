# Fixes of agent gfx

Copy `~/tmp/ffperf-wk/s5-gfx`, branch `sec`, on top of 8dfa41dd9491. Logs on aclank in `~/tmp/ffperf-wk/sec-all-out/s5-gfx-*`; reproducers, patches and scripts in `~/tmp/secaudit5/work/fix-gfx/`.

| Commit | Finding | Subject |
|---|---|---|
| 3ed0ddbf3b1c | 5I1 | Release the last reference to a font entry on the main thread only |
| e516797e40e0 | 5F1 | Don't draw images that WebRender can't receive because of their size |
| 09b4ba0c0d57 | 5F2 | WebRender: clamp the dirty rect of an image to the image |
| 3d73f7bebbf8 | weak lead (canvas) | Don't call a mozPrintCallback that the page has removed |

## 5I1, font entries destroyed on a worker: fixed

- `gfxFontEntry::Release` never lets the count drop to 0 outside of the main thread (or during a style traversal); it hands the last reference to the main thread. So all routes are closed, not only `SetPlatformFontEntry`: style threads that replace the platform entry, `MakePlatformFont` failing on a worker, system fonts with SVG glyphs, a worker's `gfxFont` that dies last.
- Resurrection: the count stays at 1 until the main thread's release, so a raw pointer from `UserFontCache::GetFont` is valid until then. The gtest `NewReferenceBeforeDestruction` covers it.
- Deadlock: `SetPlatformFontEntry` swaps, the old entry is released after `mLock` is unlocked. Shutdown: when the main thread takes no more events, the entry leaks.
- Checked: gtest `FontEntryRelease.*` (2 tests) fails on a build without the fix (destroyed on the other thread) and passes with it. `font/fontworker_poll.py` with `dtor.gdb` logs each destructor's thread: without the fix one entry dies on "DOM Worker", with it none (5 runs; in the 3 where the local font was picked in time, the old entry dies in `ProxyReleaseEvent` on the main thread).
- Not run: Windows, and a debug build of the fixed tree.

## 5F1, very large SVG or gradient border: fixed (not drawn)

- "Drawn as before bug 2084696" isn't safe: WebRender rasterizes the whole visible area, 18 GB for the reproducers.
- The check is now `wr::IsValidImageDescriptor`; `ParamTraits<ImageDescriptor>::Read` still refuses, and senders of blob images ask first.
- New route found: a fallback item that is reused when its visible area grows sends only `SetBlobImageVisibleArea`. That didn't crash by the check, but the parent took over 12 GB (page `reuse`). Closed in `GenerateFallbackData`. No automatic test for it, because without the fix it would fill the memory of the test machine.
- Checked: 3 crashtests, each kills the parent without the fix (exit code -11) and passes with it. `run.py` pages svg, border, grow, reuse: parent lives, 370 MB. `web.py` and seeds 105-189 of `many.py` (111 was the crash): no crash.
- Left: a page can still make the parent use about 4 GB with an image just below the limit (page `fits`, 2000000x259). Same before. A lower limit would be a decision about honest pages.

## 5F2, dirty rect of a shared external image: fixed

- Clamped in `TextureCache::update`, where all updates pass. The other users of dirty rects (tiles in resource_cache.rs, blobs, upload.rs) were read, nothing else to fix.
- Checked: new unit test in texture_cache.rs. WebRender's unit tests need dependencies that aren't vendored, so `wr/inner.sh` builds them in a throwaway overlay on aclank with the dev-dependencies removed: without the fix the test fails (destination (-30,-40) for an item at (20,0)), with it all 220 unit tests pass. `mach test` doesn't run this test.
- Not run: a compromised content process with hardware WebRender.

## Weak leads

- `HTMLCanvasElement::CallPrintCallback`: fixed, crashtest kills the content process without the fix.
- `DrawTargetRecording::PopLayer`: left. Needs a compromised process during printing on Windows, where the hardened standard library should already turn it into a controlled crash; an assertion would do the same.
- `WebGLVertexArray::kMaxAttribs`: left, no driver known that reports more than 32.
- `gfxFontEntry::TestCharacterMap` against a rebuild of the font list: left, needs more than a few lines, at most a read.
- Animation frame queues, moz-cached-ohttp:, 32-bit sums in COLRFonts, `FenceD3D11::mFenceValue`, `RecvRecycleTexture`, WebGPU alignments, `mSharedTextures.emplace`: left, no path to harm known.

## Test runs on the fixed build

gtests `*Font*:*MessageUtils*:*WebRender*`: 65 of 65 pass. After this build only the layout of lines and an assertion in texture_cache.rs changed; that version was compiled and tested by the run of WebRender's unit tests.

Crashtests gfx (246) and layout/svg (286): no failure. Reftests border-image (83) and pagination (185): no failure; font-face (13 failures) and svg (5): the same ones on s4-all. Mochitests of font loading in layout/style/test (7 files): pass. Chrome: test_printToPDF.html passes, test_printpreview.xhtml fails in the same check on s4-all. WPT css-font-loading, html/canvas/offscreen/text, css-backgrounds: 4 unexpected results, the same on s4-all.
