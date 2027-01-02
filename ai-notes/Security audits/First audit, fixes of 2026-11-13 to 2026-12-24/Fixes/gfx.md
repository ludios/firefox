# Fixes for the graphics findings (layers, WebRender, canvas, images)

Working copy ~/tmp/ffperf-wk/sec-gfx, branch `sec`. 24 commits on top of 8c8fbd5f298c.

## Fixed (gfx-layers-webrender.md)

- 1, macOS readback: chroma height without the const_cast, P210 validated, right minimum strides, null results checked (c9e32842de53, d2f3a465b971). The unused `MacIOSurface::GetAsSurface` is gone (ca187a2f2f5e).
- 2, OpAddRawFont: namespace check (f6432b4a7881).
- 3, FocusState::Update: at most one step per layer tree (6ae5c877ed90). Also, focus targets that refer to a layer tree that the sender doesn't embed become no target (6751ea1c90bf).
- 4, MapPlane strides: checked in `RenderTextureHostSWGL::UpdatePlanes` for all kinds of surfaces (71d1f5c567c0; its gtest works only since af1e1081162d). NV16 and P210 no longer hit its release assertions.

## Fixed (gfx-canvas-image.md)

- Transform feedback: paused in `ScopedBindProgram`, so in all internal draws (6570f63a442c). This replaces the special case of bug 2094517.
- Bug 2094595: cherry-picked (af842da4fc1c), with a second commit (1a77b4b5a81c): the driver's maximum level is also updated by copyTexImage, compressedTexImage and texStorage (the upstream version alone makes such textures lose their mipmaps), and the gtests use base level 0 on llvmpipe and softpipe, which refuse others. On llvmpipe upstream's gtests fail and these pass. Upstream's bug isn't public, so whether that is why it was backed out is a guess.
- Canvas noise: only the part of the view that readPixels wrote; sizes are size_t (1ee2688e63e8).

## Fixed (weak leads)

- `mSyncedTextures` is cleared on all paths (8195c4b28e09). `BlitAngleYCbCr` checks its planes (f38791801f56).
- Split texture uploads stop at the first error (adaf3ed9d949). The zero buffer of accelerated canvas is checked after its allocation (e8653c9ac9b3).
- Panics and release assertions that a content process could reach: updates of missing blob images, images and fonts, and the plane count in the software compositor (e171d9a1feb7); image borders with tiles (12ca0984a2cb); CanvasTranslator without its header (f9d90e83e564); ids of shared surfaces and external images (9b5479dbc2fd); texture descriptors for remote textures and the video bridge (0766c6210cda).
- Repetitions times tiles: limited to 65536 quads (cdc0eeff4a69).
- SWGL: tail of masked rows (a11e2d00429d); scaled linear blits away from the origin (a2ce988a0bbb).

## Checked

The build with all changes ended with "exit 0". The unchanged build is `ipc`.

- Transform feedback (tf.html, and tfblit.html as OpenGL 4.1): on the unchanged build error 0x502 and zeros, on mine no error and the right pixels. The new mochitest has 6 failures on the unchanged build.
- Noise (noise.html): bytes changed in the pixels, unchanged build: exact view 216, 256 MiB 0, 4 GiB 0; mine: 137 for every view (the random key differs per run). The browser test fails on the unchanged build.
- Repetitions times tiles: a page with an 8000x8000 GIF of 96 KB as a 4px background with `image-rendering: pixelated` brings the parent process to 12 GB in 25 seconds on the unchanged build, with WebRender on OpenGL (llvmpipe). Mine stays at 1.9 GB.
- gtests (APZ*, WebGL*, Canvas*, Gfx*, Texture*, YCbCr*): no failures. "mach gtest" is misleading in two ways: a crash inside a test only shows in its exit status, and skipped tests are printed as "Test FAIL" but counted as expected. On Linux it skips all WebGL gtests (WebGLTextureMaxLevel, WebGLTextureUploadInit), because glxtest never runs there and WebGL 2 counts as blocked. So I ran these with the pref gfx.blocklist.all at -1, on the GPU and WebGLTextureMaxLevel also on llvmpipe: all pass.
- Without the fixes: FocusTargetsReferToEachOther hangs; RejectsShortStrides reports ten accepted strides and crashes at NV16; the three new WebGLTextureMaxLevel tests fail.
- Reftests (border-image, backgrounds, image): 493 passed, 0 unexpected. Crashtests (gfx, canvas): 322 loaded, 0 unexpected. Fingerprinting tests of canvas and WebGL: 396 passed, 0 failed.
- WebGL mochitests: 2262 passed, 9 failed; unchanged build 2256 and 15. The 9 are the same on both (ETC1, PVRTC, provoking vertex, renderer strings, a video timeout); the other 6 are the new transform feedback test.
- APZ mochitests: 3985 passed, 8 failed, in two browser tests. browser_test_tab_drag_zoom.js fails in the same way on the unchanged build (no drag service in headless mode). browser_test_prevent_default_touchmove.js is intermittent on both: alone it passed in two of two runs on mine, and in one of two on the unchanged build.
- SWGL tests with `cargo test`: pass, and fail with the old composite.h.
- macOS: MacIOSurfaceHelpers.cpp and its gtests compile on Linux with a stand-in for MacIOSurface, and pass; with the old helper WideReadback and RejectsSmallCbCrPlane fail. Nothing was tested on macOS.
- Windows: both changed D3D files compile with clang-cl; nothing was run on Windows.

- Not run: web-platform-tests of WebGL, dom/canvas/test/mochitest.toml, and WebRender's own unit tests (dependencies are missing here).
- Only read, without a test or reproducer: the namespace of raw fonts, the embedder check of focus targets, the parent-process crashes (e171d9a1feb7, 12ca0984a2cb, f9d90e83e564, 9b5479dbc2fd, 0766c6210cda), adaf3ed9d949, e8653c9ac9b3, and the D3D11 changes.

## Dropped

- A GPU video descriptor without a decoder descriptor: the IPDL union has only that one member, so it can't be sent.
- `SHMBufSurface::Create` returning null on Wayland: sizes are validated before.
- Tile of an image border as an out-of-bounds read: a real assertion stops it. It was a crash only, and that is fixed.

## Left

- D3D11 `arrayIndex`: the D3D11 runtime should refuse a wrong one, and I can't test it here.
- `ImportSurfaceDescriptor` ignores TexImage's result: TexImage returns nothing, and the pixels belong to the same content process.
- `RenderCompositorNative::AttachExternalImage` asserts that the image exists; other formats in `RenderTextureHostSWGL` still assert: no sender found for either.
- SWGL reads up to 16 bytes past the end of a row: by design; mappings are padded or page-aligned in the cases I looked at.
- `GetBufferSubData` adds noise to the page's array even if the read failed: harmless.
- Messages only meant for tests (`RecvSetTestSampleTime` and others), ownership of APZ input blocks, handles of Android surface textures, flags of recycled textures, `PublishPipelineInfo`, bug 2100489, the remaining unwraps in `moz2d_renderer`: no small fix that is obviously right.

## Review round

Working copy ~/tmp/ffperf-wk/sec-gfx, branch `rev` on 28b4dfeb6b74: 23 commits for 3a464a0f1f6e..78bd6f6b6b5f on prime.

### Fixed

Honest use:

- Tiled backgrounds stopped early: the limit is 131072 quads, for all tiled images of a frame together, instead of 65536 for each element (407b21623a66, corrected by 659a63b6b8bb). An 8000x8000 image as an 80px background needs 82944 in a 1920x1080 window. On a 4K screen it needs 331776, so there it still stops early; drawing all of it would freeze the browser for minutes. Only WebRender on OpenGL and D3D splits such images; the software renderer never did, so it never stopped early.
- A surface that the software compositor can't draw took the ones above it along (575cb6aafccc).
- A failed zero buffer left a texture page of accelerated canvas unusable (f132ee4cf097).
- readPixels: noise and placeholder only touch the pixels that were read, row by row; other bytes of the array stay (a6d76822bd1d). The noise is applied in our shared memory, so the array never holds the real pixels.
- Image shrinks from an unsupported to a supported size: no panic (1b37979fe71e).
- Texture levels of size 0, base level above the maximum level (ca387846fe9e). No query of the bound texture on each texImage2D (475e3425e250).
- SWGL texture filters if the first mapping fails (c3891bdbea48). macOS: YUY2 with padded rows (a7d5db6873ad), chroma allocation (ed800afdfe69). D3D11: other errors than timeouts of the sync lock (fcf48104f6db), streams that can't be acquired (0603824466f2).
- APZ waits for content if the focus target is refused or part of a cycle (030aae16129e).
- `cargo test` of swgl: the two tests raced for the global context, 8 of 200 runs of the test binary aborted; now 0 of 200 (78511604b856).

Content process against the compositor or the parent process:

- External image ids of textures are chosen by the compositor (ac343fc3b0cd). Only making a duplicate not crash would have let WebRender read a texture that nobody keeps alive.
- Blob updates for normal images, blobs and tiled images in borders and YUV planes, snapshots with a used key: handled where images are requested (e8c5a756e020).
- Shared surfaces: id checked first (374ad240562b), missing or too small handles refused (c5503eb940cb).
- CanvasTranslator: no assertions about the sender's state, bounded wait for the reader's semaphore, header size (0ef7ec783369), type of a macOS video texture (a6f379d630e1).
- SWGL planes: whole samples, no empty or negative sizes (9659f5f5b91f). SNAPSHOT flag refused (15c740acd7d6).

### Real, but left

- Tiled images as clip masks (clip.rs) have no limit of their own. They are drawn once, without repetitions, so their tiles are bounded by the image's data, and for blobs by the tile size that the parent process chooses. Many of them on one page still add up.
- getBufferSubData can't know which bytes are pixels, so other data in the buffer still dilutes the noise.
- `WaitForSharedSurface` has no time limit. It only blocks the canvas thread, and a limit could lose images of honest pages.
- `ScopedBindProgram` asks for active transform feedback on each internal draw. It asks for the current program right before, so the driver has to be in sync anyway.
- Internal draws count for the page's occlusion query. Older, needs another set of saved state.
- Results of internal draws, GenerateMipmap and TexImage that fail because memory runs out; `Truncate`, which is only called after such errors, leaves the driver's maximum level alone.
- readPixels still takes shared memory for the whole view.
- `mSyncedTextures` holds raw pointers: references would never be released where nobody synchronizes (ImageBridge). The race on `mContentDevice` is older.
- Batching is slow for tiled images: `AlphaBatchList::set_params_and_get_batch` in batch.rs goes back through the batches, and `BatchRects::intersects` compares the new quad with every rect of each. The tiles of one image are in several textures, so they switch batches all the time, and the time grows with the square of the quads of an element. A cap on the search is small, but it makes more batches, so it needs benchmarks.
- What a frame leaves out after the limit is tiled images only, but it stays missing until something draws that place again.
- Assertions that only debug builds have (`SharedSurfacesParent::Remove`, `visible_rect` in api_resources.rs, TexUnpackBlob without a VideoBridge).
- SWGL's BlitFramebuffer ignores the scissor: older, and I didn't look for a caller that depends on it.
- The swgl tests and, on Linux, the WebGL gtests don't run in CI.

### Wrong or not worth a change

- Image borders with tiled raw images: a request without a tile uploads the whole image, so nothing panics.
- MacIOSurfaceTextureHostOGL without a surface: harmless as far as I read.
- `IsEmbeddedBy` with the id 0: no layer tree has it.
- Doubts about style, names, comments and the messages of commits on prime.

### Tests

Builds: "exit 0" for the first 22 commits together (after it, only a comment in image_tiling.rs changed), and again with 659a63b6b8bb. The commits in between weren't built one by one. `b11s` is prime without this round.

- Tiled backgrounds of 80, 40 and 20px (temporary reftest, WebRender on OpenGL in Xvfb), with the limit of 407b21623a66: all three pass; on b11s 40 and 20px fail, with "Too many quads" in the log. I didn't repeat it with 659a63b6b8bb: there, 40px (122880 quads) stays below the limit, and 20px (491520) is above it and stops early on purpose.
- browser_resistfingerprinting_readpixels.js: 12 passed; the new version on b11s: 7 passed, 5 failed.
- SWGL `cargo test`: 0 of 200 runs failed; with the previous test file 8 of 200.
- MacIOSurfaceHelpers gtests on Linux with the stand-in for MacIOSurface (../gfx-mac-standin): 8 of 8 pass. With the helper before this round, only PaddedYUY2 fails, for the padded surface of 64 pixels width. BigCbCrPlane passes with both, so it shows that the smaller copies give the same image, not how much memory they save.
- Windows: TextureD3D11.cpp and GLBlitHelperD3D.cpp compile with clang-cl. Nothing was run on Windows or macOS.

Not run by me, because the coordinator runs them on the combined build: the other gtests (RenderTextureHostSWGL, WebGLTextureMaxLevel, FocusTargetsReferToEachOther), the WebGL, canvas and fingerprinting mochitests, the reftests and the crashtests.

Only read, without a test or reproducer: 575cb6aafccc, f132ee4cf097, ac343fc3b0cd, 1b37979fe71e, e8c5a756e020, 374ad240562b, c5503eb940cb, a6f379d630e1, 0ef7ec783369, c3891bdbea48, 475e3425e250, fcf48104f6db, 0603824466f2, 15c740acd7d6.

### The limit for tiled images

Measured with q.html and m.py in ../gfx-tiles (an 8000x8000 GIF as the background, moved by 1px per frame), a 4K window, WebRender on OpenGL in Xvfb, one browser at a time in a scope with 12 GB and no swap. The machine was busy, so the times are rough; the CPU time of the render backend thread agrees with them. The browser with an empty page takes 0.8 GB; decoding and uploading the image adds roughly 0.9 GB.

| Quads needed | Limit | Time per frame | Peak of the parent process |
|---|---|---|---|
| 1 element, 33,000 | none reached | 2.7 s | 1.8 GB |
| 1 element, 65,000 | none reached | 7 s | 2.0 to 2.2 GB |
| 1 element, 131,000 | none reached | 36 to 41 s | 2.4 to 2.5 GB |
| 1 element, 262,000 | none reached | 138 s; again: not ready after 200 s | 2.6 to 3.2 GB |
| 1 element, 1,000,000 | none reached | not ready after 420 s | 3.2 GB until then |
| 4 elements, 65,000 each | none reached (b11s) | 31 s | 2.6 GB |
| 16 elements, 65,000 each | none reached (b11s) | 97 s | 4.5 GB |
| 1 element, 83,000 | 131072 per frame | 13 s, complete | 2.3 GB |
| 1 element, 1,000,000 | 131072 per frame | 27 s | 2.6 GB |
| 16 elements, 65,000 each | 131072 per frame | 4 s | 2.1 GB |
| 64 elements, 65,000 each | 131072 per frame | 2 s | 1.9 GB |

For comparison on b11s: 16 elements with a small repeated image 29 ms and 0.7 GB; 65,536 plain elements 0.2 s and 1.0 GB; 262,144 plain elements 1.8 s and 1.2 GB. The parent process never died, but with a limit per element nothing bounded the sum.

After the limit (screenshots): text, a small repeated image, an img and a plain element that come later in paint order are drawn, tiled images aren't. When the elements that used up the count were removed, the next frame drew the missing tiled image.
