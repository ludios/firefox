# gfx-layers-webrender (third audit)

Tree read: /home/at/tmp/secvar2-src. Line numbers are for that tree.

## 1. SWGL still writes a NaN depth into the depth runs: a page can hang the render thread of the parent process for good (fix of bug 2068434 is incomplete)

Rating: CONFIRMED (reproduced with a small page in the optimized build of `prime` of 2026-12-26, which has the fix).

Severity guess: low to moderate, denial of service. No out-of-bounds access found any more (see "refute").

Original fix: bug 2068434, e3fd933b6b9e (and bug 2045625, 7f396ce8fd7d, before it). A perspective quad got a non-finite Z; `packDepth()` turned it into 0x80000000; the top byte of a depth word is the run count of a `DepthRun`, so the row stopped being "flat" and `flatten_depth_runs()` wrote past the row. The fix clamps `n` in `flatten_depth_runs()` and checks that `1 / w` is finite in `draw_perspective()`. `packDepth()` still doesn't clamp.

Variant: `gfx/wr/swgl/src/rasterize.h`

- `draw_perspective()`, lines 1556 to 1565: `isallfinite(w)` looks only at the reciprocal. `vec3 screen = pos.sel(X, Y, Z) * w * scale + offset` can still be infinite: W = 1e-36 has the finite reciprocal 1e36, and X = -1000 gives -1e39 = -inf. The path after clipping (lines 1618 to 1627) has the same check of `w` only.
- `draw_perspective_spans()`, lines 1312 to 1317: with `left.x()` infinite or NaN, `stepWidth` isn't finite, so `stepScale = 0`, `stepZW = 0`, and `zw = left.zw() + stepZW * (span.start + 0.5f - left.x())` is `0 * inf` = NaN.
- `packDepth()`, line 345: `return cast(fragment_shader->gl_FragCoord.z * MAX_DEPTH_VALUE);` gives 0x80000000 on x86. `check_depth()` compares signed, so it always passes, and stores it.
- The row now starts with a word whose count is 0x80. The next opaque primitive on this row walks the row as runs, 128 words at a time, until it lands on a flat word, whose count is 0. `DepthCursor::check_passed()` (`cur = cur + cur->count`), the constructor of `DepthCursor`, `skip_failed()` and `flatten_depth_runs()` (`n = min(0, width)`) all loop for ever on a count of 0. The bug's description names this endless loop, but the fix doesn't handle it.

Path: CSS `transform: matrix3d()` on an element with an opaque background, `prepare_quad_impl` (quad.rs, `QuadRenderStrategy::Direct`, `QuadFlags::IS_OPAQUE`), `add_quad_to_batch` (the center part goes to the opaque pass, which writes depth), SWGL `draw_quad`, `draw_perspective`, `draw_perspective_spans`. Needs software WebRender, which is what machines without usable GPU acceleration get; on Linux and Windows it then runs in the parent process.

Reproduced: `/home/at/tmp/secaudit3/work/gfx-layers-webrender/b.html` (one `matrix3d` whose W is 1e-36 at x = 0 and 1 at x = 196, X from -1000 to 300, over another opaque box), run with `t5.py` (headless, `gfx.webrender.software=true`). The Renderer thread of the parent process uses 100% CPU from then on, in `check_passed<GL_LEQUAL, true>` inlined in `draw_quad_spans` (program counter looked up with addr2line), no window paints any more, also after the tab has left the page. The same page with W = 1 or 1e-30 is fine. gdb shows the vertices (-inf, 0), (300, 0), (300, 196), (-inf, 1.96e38), all with Z 0.49999.

Tried to refute, or to make worse: on x86 only (on ARM a NaN converts to 0, which is a valid depth). Out-of-bounds writes: `flatten_depth_runs` is clamped now; `check_passed` can store one word at `*end`, where `end` is at most the end of the row, so on the last row it goes to the 16 bytes of padding that `Texture::allocate` adds for depth textures, and on other rows into the first word of the next row; `skip_failed` can move `cur` past the end but then returns -1; `fill_depth_runs` is clipped. NaN or infinite Y is harmless, because scalar `min`/`max` drop a NaN first operand.

Upstream: `origin/main` has the same code. Not specific to the fork.

Fix: `return cast(clamp(fragment_shader->gl_FragCoord.z, 0.0f, 1.0f) * MAX_DEPTH_VALUE);` in `packDepth()` (SSE `max(NaN, 0)` with this operand order gives 0). Also, in `draw_perspective_clipped()`, return if a coordinate isn't finite.

## 2. Font sanitizing can still take unbounded time in the parent or GPU process (fix of bug 2072852 is incomplete for CFF, and `glyf` composites have the same problem)

Rating: CONFIRMED (both reproduced: a 5.5 KB web font stops the repainting of every window for 11 and 19 s; the time can be raised at will).

Severity guess: low, denial of service, like the original (sec-low). It comes from plain web content and needs no print preview.

Original fix: bug 2072852, 95b394820a35. A CFF charstring that calls subroutines exponentially kept OTS busy. The fix counts operators in `CharStringContext::num_ops` and stops at `kMaxCharStringOps` = 64M.

Variant a, CFF and CFF2: `gfx/ots/src/cff_charstring.cc`, `ValidateCFFCharStrings()`.

    for (unsigned i = 1; i < char_strings_index.offsets.size(); ++i) {    // 978
      ...
      CharStringContext cs_ctx;                                            // 1010

The counter starts again at 0 for every glyph (check at line 897), so a font may use 64M operators for each of up to 65535 glyphs. One such glyph takes about 0.45 s, and all of them can share the same subroutines, so each costs only a few bytes.

Variant b, TrueType: `gfx/ots/src/glyf.cc`, `OpenTypeGLYF::Parse()`, loop at line 557, and `TraverseComponentsCountingPoints()` (636).

    while (component_point_count.gid_stack.size()) {                       // 557
    ...
    component_point_count->gid_stack.push_back({gid, level + 1u});         // 713

This walks the tree of components depth first and visits a glyph again each time that it is referenced. The only limits are 0xFFFF accumulated points and a depth of 0xFFFF. An empty glyph, or one with `num_contours == 0`, adds no points. So d levels of composite glyphs with m components each cost m^d visits. 100^9 fits in about 6 KB. There is no counter of work at all here.

Path: `@font-face`, OTS in the content process (`gfxUserFontSet`), text drawn with the font, `OpAddRawFont`, `WebRenderBridgeParent::UpdateResources`, `ReadRawFont()` (`gfx/layers/wr/WebRenderBridgeParent.cpp` 644, `gfxOTSContext` at 663), which sanitizes the font again on the Compositor thread of the parent process (Linux) or in the GPU process. The heavy glyph doesn't have to be displayed. An honest content process first spends a similar time itself, which delays the effect but doesn't prevent it. A compromised one can send the font directly.

Measured in the optimized build, time until a browser window repaints after the page has drawn text (scripts and fonts in `/home/at/tmp/secaudit3/work/gfx-layers-webrender/`: `t6.py`, `mkfont.py`, `mkttf.py`):

| Font | OTS in content | Repaint after | CPU time of the Compositor thread |
|---|---|---|---|
| plain.otf (control) | - | 5 ms | - |
| f8.otf, 8 heavy glyphs | 4.7 s | 4157 ms | 4.1 s |
| f24.otf, 24 heavy glyphs, 5.5 KB | 11.1 s | 11006 ms | 10.6 s |
| t0.ttf (control) | - | 33 ms | - |
| t100.ttf, 100^4 | 1.9 s | 19 ms, no stall seen | - |
| t200.ttf, 200^4, 5.5 KB | 41.7 s | 19102 ms | 9.2 s |

The machine is shared, so take these as rough. I don't know why t100.ttf shows no stall and why t200.ttf used less CPU time in the parent than its stall lasted. A larger exponent (t100_9.ttf) was built but not run.

Tried to refute: layout tables aren't parsed in the parent (`aDropShapingTables`). The COLR v1 paint graph remembers visited paints and has a depth limit, so it is fine. No other limit on glyphs or total work was found on the path.

Upstream: `cff_charstring.cc`, `glyf.cc` and the call in `ReadRawFont` are the same in `origin/main`.

Fix: one operator counter for the whole table, passed through `ValidateCFFCharStrings`, instead of one per glyph. In `glyf`, count the visited components per font and reject the font above a few million, or remember points and depth per glyph.

Related, not in OTS: FreeType also walks such composite glyphs without a work limit. A page that displays the heavy glyph itself hangs its own content process (t70.ttf, more than 40 s).

## 3. Drawing to an `OffscreenCanvas` in a worker isn't synchronized with `TextureClient::Destroy()` when ImageBridge is restarted (sibling of bug 2068438)

Rating: LIKELY. Every step of the path was read. The missing link: I didn't reproduce the race, and I don't know if its short window can be hit in practice.

Severity guess: low to moderate. Use after free or null dereference in the content process. Only where a GPU process exists (Windows, macOS, Android), and it needs the GPU process to crash or be restarted at the right moment.

Original fix: bug 2068438, eb05f7288c75. `Image::GetDescFromTexClient` read the `TextureData` through `GetInternalData()` while the ImageBridge thread destroyed it. `ToSurfaceDescriptor()` and `Destroy()` now take `mMutex`.

Variant: `gfx/layers/client/TextureClient.cpp`. These functions use `mData` and `mBorrowedDrawTarget` without `mMutex`: `Lock()` (`mIsLocked = mData->Lock(aMode);`, 760), `Unlock()` (`mData->ReturnDrawTarget(mBorrowedDrawTarget.forget());`, 800), `BorrowDrawTarget()` (`mBorrowedDrawTarget = mData->BorrowDrawTarget();`, 948), `EndDraw()` (961), `UpdateFromSurface()`, `BorrowSnapshot()`, `BorrowMappedData()` and the `BorrowMappedYCbCrData()` with one argument. At the same time `Destroy()` can run `mBorrowedDrawTarget.forget()` (508, also without the mutex) and `data = std::move(mData)` (540) on the ImageBridge thread, then free the data. The comments in `Destroy()`, from bug 2084816 (0366b3aa2e7b), say so themselves: "Concurrent drawing and Destroy(), or Destroy() during such a pair, are outside the synchronization provided here."

Path:

1. A worker draws to a 2D `OffscreenCanvas`. `CanvasRenderingContext2D::TrySharedTarget` creates a `PersistentBufferProviderShared` that uses `ImageBridgeChild` (pref `gfx.offscreencanvas.shared-provider`, on).
2. `OffscreenCanvasDisplayHelper::CommitFrameToCompositor` wraps the texture in a `TextureWrapperImage`, so it gets a `PTexture` actor of ImageBridge.
3. The GPU process goes away: `ContentChild::RecvReinitRendering`, `ImageBridgeChild::ReinitForContent`, `ShutdownStep1`, which calls `Destroy()` on every managed texture, on the ImageBridge thread.
4. The worker is inside `BorrowDrawTarget()`, `Lock()` or `Unlock()` of the same texture.

Tried to refute: `IsValid()` is checked first, but without synchronization. The pixel memory survives (`ShmemHolder` is attached to the `DrawTarget`), so this is about the `TextureData` object and a double release of `mBorrowedDrawTarget`, not about the pixels. Accelerated canvases use RemoteTexture and have no ImageBridge actor, so they aren't affected. `GetBufferSnapshot()` and the `BorrowMappedYCbCrData()` with two arguments take the mutex.

Upstream: the same.

Fix: let `Destroy()` skip or postpone textures that another thread has locked, or make `mData` reference counted, hold a reference between `Lock()` and `Unlock()`, and guard `mBorrowedDrawTarget` with `mMutex`.

## Weak leads

None of these has a proven effect. "CP" = needs a compromised content process.

- macOS, CP: `MacIOSurfaceTextureHostOGL.cpp:21` looks up an `IOSurface` by the global id from content without an owner check (surfaces are created with `kIOSurfaceIsGlobal`, `gfx/2d/MacIOSurface.cpp:58`). Probably no gain, because the content sandbox allows `IOSurfaceRootUserClient`, so content can likely look up global surfaces itself.
- CP: `RemoteContentController::RecvStartScrollbarDrag` checks only the guid. `mDragStartSequenceNumber` can name another process's drag block (`InputQueue::ConfirmDragBlock`, `InputQueue.cpp:1051`). Same class as the known input block ids without an owner.
- CP: `APZCTreeManager::EndWheelTransaction` (`APZCTreeManager.cpp:4159`) ignores the layers id and ends any process's wheel transaction. Harmless.
- CP: `get_spatial_node_index()` (`gfx/wr/webrender/src/scene_building.rs:101`) panics on a spatial id that the display list never defined, which would crash the process with the compositor. I didn't check whether the id is validated earlier.
- CP: display lists can carry an `ExternalScrollId` or `PropertyBindingId` of another pipeline. No effect found for the former; the latter is close to known item 116.
- CP: `OpUseRemoteTexture.textureFlags` is applied unfiltered, but only to the sender's own textures.
- `VideoBridgeParent`: a duplicate serial isn't inserted, but its removal removes the first texture. The peer isn't a content process.
- WebGPU `SwapChainPresent`: the owner check of the shared texture is only a `MOZ_ASSERT`. Same process, no effect seen.

## All bugs in the group

"Diff" = read only the diff. "Diff and siblings" = also read the current code and looked for the same mistake nearby.

| Bug | What | Verdict | Depth |
|---|---|---|---|
| 2059000 | Android ImageReader ids | complete, no variants found (redesigned since) | diff and siblings |
| 2059195 | referent ids in `WebRenderScrollData` that the sender doesn't embed | complete, no variants found (two backouts, final a4cb3dee073a and fa31398de650) | diff and siblings |
| 2060295 | `SurfaceDescriptorAndroidHardwareBuffer` accepted from content (dfc601359983) | complete, no variants found | diff and siblings |
| 2061393 | compositor bridge namespace and pipeline id collisions (72d17dcee334) | complete, no variants found | diff and siblings |
| 2064211 | APZ messages only the parent should send, three commits | complete, no variants found (later replaced by PAPZBridge) | diff and siblings |
| 2065397 | Cairo | complete; not applicable, Cairo has been removed (bug 2101641) | diff |
| 2066329 | SWGL YUV plane formats | complete, no variants found | diff, and `validYUVFormat` in all `blendYUV` overloads |
| 2067277 | APZ autoscroll rejection reported by message | complete; not really a memory safety bug | diff |
| 2068335 | capture requests allowed only from the root WebRender bridge | complete, no variants found | diff and siblings |
| 2068367 | Cairo | complete; not applicable, removed | diff |
| 2068420 | Cairo | complete; not applicable, removed | diff |
| 2068434 | SWGL depth runs | variant: see 1 | diff and siblings, reproduced |
| 2068438 | texture data used during `Destroy()` | variant: see 3 | diff and siblings |
| 2069690 | `REMOTE_TEXTURE` flag chosen by the child in `AllocPTextureParent` | complete, no variants found | diff and siblings |
| 2069735 | WebGPU: inverted condition when unregistering signal semaphores | complete, no variants found | Vulkan and common code read, D3D12 and Metal only skimmed |
| 2071067 | dummy buffer texture created with the child's flags, failure unchecked | complete, no variants found | diff and siblings |
| 2071784 | `RecvSetTargetAPZC` without a guid check | complete, no variants found | diff, and all messages of `RemoteContentController` with a guid |
| 2072852 | OTS CFF operator limit | variant: see 2 | diff and siblings, reproduced |
| 2073200 | descriptor types and flags not filtered in `ImageBridgeParent` (57e98b5849b5, after two reverts) | complete, no variants found | diff and siblings |
| 2074337 | ANGLE Metal zero-initialization | complete; the patch survived the later ANGLE update | diff |

## Not examined

- SWGL `texture.h`, `composite.h`, `gl.cc` and the second half of `blend.h` weren't read again (earlier audits read them), so there is no new look at mixed plane depths or at scissor and viewport edges.
- The fork's own WebRender commits: an earlier audit read them without findings; not repeated.
- PGPU and PUiCompositorController were assumed to be reachable only from the parent process.
- OTS layout, `name` and `cmap` tables were only skimmed.
- WebGPU on D3D12 and Metal, and other uninitialized outputs in ANGLE Metal, weren't examined in depth.
- Nothing was tested on Windows, macOS or Android.
