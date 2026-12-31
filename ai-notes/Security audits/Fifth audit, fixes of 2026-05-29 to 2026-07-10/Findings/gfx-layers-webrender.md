# gfx-layers-webrender

Tree: /home/at/tmp/secaudit4-src (prime 15afc8cb2a25). Upstream compared: origin/main 249bbe33a9a0.

## 1. A web page crashes the whole browser: a large blob image fails the overflow check of `ImageDescriptor`

- Rating: CONFIRMED, reproduced with `/home/at/tmp/secaudit5/ff/firefox`: the parent process gets SIGSEGV from `MOZ_CRASH`, exit code -11. The debug build rejects the same message. Over http, both a top-level page and a cross-origin iframe trigger it.
- Who: [WEB], without interaction. Platforms: reproduced on Linux, where `layers.gpu-process.enabled` is false by default, so the compositor is in the parent process. Where there is a GPU process (default on Windows, macOS, Android), the same code should crash that process instead. Not tested: headless didn't start a GPU process even with `layers.gpu-process.force-enabled`.
- Severity guess: denial of service only. It is a deliberate crash, not memory corruption. But any page or ad frame can close the browser, and a restored session would load the page again.
- Origin: bug 2084696 (27c117225da4, 2026-12-16, "Check for overflow when validating image descriptor sizes"), a fix of the same class as 2045407, 2045410, 2045769 and 2049805. It isn't in this group's list. The audit of 2026-12-25 rated it "complete, no variants found", which missed this. The check is right for a compromised child, but honest content can also send such sizes.
- Path:
  1. `WebRenderCommandBuilder::GenerateFallbackData` (`gfx/layers/wr/WebRenderCommandBuilder.cpp`, line 2676) sizes the blob from `visibleRect.Size()`, and `DIGroup::EndGroup` (descriptors at lines 722 and 736) from `mVisibleRect.Size()`. Both only check for empty rects. Under a perspective transform the visible rect isn't clipped to the viewport, so it can be as large as the item, for example 17000000 x 259. Only the mask path checks `Factory::AllowedSurfaceSize` (line 3034).
  2. `IpcResourceUpdateQueue::AddBlobImage` (`gfx/layers/wr/IpcResourceUpdateQueue.cpp:338`) only asserts that the width and height are above 0.
  3. `ParamTraits<wr::ImageDescriptor>::Read` (`gfx/layers/wr/WebRenderMessageUtils.h:77-82`): `totalBytes = rowBytes * height` doesn't fit in `int32_t`, so it returns `{}`.
  4. The IPDL reader calls `FatalError`. `IProtocol::HandleFatalError` and `mozilla::ipc::FatalError(aMsg, aIsParent = true)` (`ipc/glue/ProtocolUtils.cpp:189`) then call `MOZ_CRASH("IPC FatalError in the parent process!")`. It doesn't kill the child that sent the message.
- Log: `IPDL protocol error: Error deserializing 'descriptor' (ImageDescriptor) member of 'OpAddBlobImage'`. Stack: `MOZ_CrashSequence`, `HandleFatalError`, `FatalError`, `ReadParam<OpAddBlobImage>`, `ReadParam<OpUpdateResource>`, ..., in the main process.
- Reproduce: `python3 /home/at/tmp/secaudit5/work/gfx-layers-webrender/web.py` (page: `page.html` there, one `<svg>` in one `<div>`). `min3.html#1`, `#3` and `#4` do it with a gradient `border-image`, `#6` with an `<svg>`; `#2`, `#5` and `#7` don't crash.
- Checked again afterwards: the parent crashes in the `Compositor` thread for the page and for the cross-origin iframe. `web.py` can print `parent exit code: None`, because on a busy machine writing the core dump takes longer than it waits.
- Refutation tried: it isn't an effect of the privileged load in the driver (`web.py` uses a null principal and http), and not of the debug build. I didn't run a build from before 27c117225da4, so I can't say how such pages behaved then.
- Upstream `origin/main` has the same check and the same senders.
- Suggested fix: in `IpcResourceUpdateQueue::AddBlobImage` and `UpdateBlobImage`, return false if `width * height * bytes per pixel` doesn't fit in `int32_t`. All callers already handle false by not drawing the item. If such items should still be drawn, clamp the visible rect in the two senders instead.

## 2. A content process can overwrite other images in WebRender's shared texture cache, because the dirty rect of a shared external image isn't clamped

- Rating: CONFIRMED by reading (every link read; not run, because it needs hardware WebRender). Who: [CP]. Platforms: all, with hardware WebRender. Software WebRender isn't affected, because it samples shared surfaces directly (`TextureHost::BackendNativeTexturePolicy` returns `REQUIRE`).
- Severity guess: moderate. No memory error: every read of the source is bounds-checked. But the content process of one site can replace texels of images of other sites and of the browser's own user interface, which share the texture atlas of the window.
- Related fixes: same class as 2045407/2045410/2049805 (sizes and strides from the child), and 2061495 (a sampling rect from a content process reached other canvases in the shared atlas). The blob image path does clamp (`rasterize_blob` in `gfx/webrender_bindings/src/moz2d_renderer.rs` uses `dirty_rect.to_subrect_of(&descriptor.rect)`), and so does the tiled image path; the untiled path doesn't.
- Path:
  1. `OpUpdateSharedExternalImage.dirtyRect` (`gfx/layers/ipc/WebRenderMessages.ipdlh`) is an `ImageIntRect` that nothing validates.
  2. `WebRenderBridgeParent::UpdateSharedExternalImage` (`gfx/layers/wr/WebRenderBridgeParent.cpp:1158`) passes it on: `aResources.UpdateExternalImageWithDirtyRect(aKey, descriptor, aExtId, imageType, wr::ToDeviceIntRect(aDirtyRect), 0, false)`.
  3. `ResourceCache::update_image_template` (`gfx/wr/webrender/src/resource_cache.rs:1037`) stores `entry.dirty_rect.union(dirty_rect)` for `ImageResult::UntiledAuto`, and `_ => *dirty_rect` for untiled entries of `ImageResult::Multi`. Only entries with a tile are intersected with the image.
  4. `TextureCacheUpdate::new_update` (`gfx/wr/webrender/src/texture_cache.rs:1630`): `offset = descriptor.offset + dirty.min.y * stride + dirty.min.x * bpp` and the destination is `(origin.x + dirty.min.x, origin.y + dirty.min.y)` with the width `dirty.width().min(size.width - dirty.min.x)`. `origin` is the place of the image in the shared atlas. Only the right and bottom sides are limited.
  5. With `min.x = -N`, `min.y >= 1` and a stride of at least `4 * N` bytes (the child chooses the stride of a shared surface; `SourceSurfaceSharedDataWrapper::Init` only wants it to be long enough), `offset` stays positive and the checks in `TextureUploader::upload` (`src_stride >= width_bytes`, `src_size <= len`) pass, so N texels to the left of the image are overwritten in all its rows but the first. With batched uploads, `copy_into_staging_buffer` does the same with `dest_offset: update_rect.min`.
- Refutation tried: `realloc` in `TextureCache::update` forces `DirtyRect::All`, but only if the size or format changes; `request_image` skips the upload only if the dirty rect is empty; `Box2D::union` with the empty rect gives the child's rect; the crop in `upload` is against the whole texture, not the image's allocation. Images up to half the atlas size go into the shared texture (`is_allowed_in_shared_cache`).
- Upstream `origin/main` (249bbe33a9a0) has the same code.
- Suggested fix: in `update_image_template`, intersect a partial dirty rect with `descriptor.size` before it is used (empty if nothing is left), which also covers future callers; or in `UpdateSharedExternalImage`, `aDirtyRect.Intersect(ImageIntRect(0, 0, width, height))`.

## Weak leads

- `gfx/thebes/COLRFonts.cpp`, `VariationRegionList::Validate` and `COLRv1Header::Validate`: size_t products and sums still wrap on 32-bit (second layer of 2053326). OTS rejects such web fonts first, so only a local font reaches it. Upstream same.
- `FenceD3D11::mFenceValue` is read and written without the lock that now guards the wait map (2051653). At worst a wrong wait value. Windows.
- `TextureParent::RecvRecycleTexture` (`gfx/layers/composite/TextureHost.cpp:1070`): takes `mFlags` from the child unchecked. The effects that I followed were harmless. [CP]
- WebGPU: that `min_uniform_buffer_offset_alignment` and `min_storage_buffer_offset_alignment` are powers of two is checked only in the content process (`dom/webgpu/Adapter.cpp`), not in `Adapter::validate_device_descriptor` (`third_party/rust/wgpu-core/src/instance.rs`). A compromised child can get a device with an alignment of 96 where the adapter needs 64, so offsets that the driver doesn't allow reach it, still in bounds. [CP], upstream same.
- `WebGPUParent.cpp:1466`: `mSharedTextures.emplace` for a recycled texture ignores that the id may exist. `Storage::insert` panics for such an id before it matters, so it is only a crash. `MOZ_RELEASE_ASSERT(....second)` would make that explicit. [CP]

## Candidates that I refuted

- SWGL gradient stops tree reading out of bounds: `python3 /home/at/tmp/secaudit5/work/gfx-layers-webrender/tree.py` simulates it and prints `bad 0`.
- WebGPU shared texture id collision (sibling of 2050871): see the last weak lead.
- Front buffer snapshots with sizes from the GPU process (siblings of 2045769): `CanvasManagerChild::GetSnapshot` and `ClientWebGLContext::GetFrontBufferSnapshot` check the size of the mapping against the stride and height, and `CreateDataSourceSurfaceWithStride` refuses a stride below the row size.
- Finding 2 as a memory error: `TextureUploader::upload` and `copy_into_staging_buffer` check the source range, also for empty and negative rects.
- VR haptics: the controller and haptic indexes from the child are checked in the OpenVR, Oculus and puppet sessions.

## Tests that were run

- Software WebRender, headless, random CSS (`swgl.html`: gradients, 3D transforms, filters, blend modes, tiny canvases, clips) with `many.py`. Optimized build: seeds 1-11, 100-110 and 112-231 rendered; seed 111 gave finding 1. Debug build: seeds 1-13 rendered. No other crash. This is a small sample, without a sanitizer and without video (YUV).
- Run again: `python3 /home/at/tmp/secaudit5/work/gfx-layers-webrender/many.py /home/at/tmp/secaudit5/ff/firefox 112 232 85 700`.
- Once, two of my browsers (optimized and debug) ran at the same time by mistake, against the brief. Each crash also left a core dump in `/var/lib/systemd/coredump`, which I can't delete.

## Bugs of the group

| Bug | What | Result |
|---|---|---|
| 2022635 | PlanarYCbCrImage data race | complete, no variants found |
| 2024852 | ANGLE uniform blocks | not examined for variants; one of two diffs read; fix is in through the newer ANGLE (its revision 76fb6f485785, vendored by 68fd455f3f2d) |
| 2029402 | ANGLE gl_FragColor broadcast | not examined, because ANGLE was replaced by a newer version (its revision 76fb6f485785, vendored by 68fd455f3f2d); diff not read |
| 2037290 | cairo font subsetting | not applicable: cairo was removed by bug 2101641 (6c9f27c51696); SkPDF read instead, nothing found |
| 2039726 | ANGLE | not examined, as 2029402 |
| 2040119 | external image ownership | complete; for the update message that belongs to it see 2 |
| 2042451 | dangling previous texture | complete, no variants found |
| 2042965 | VideoBridgeParent resurrection | complete, no variants found (other singletons read) |
| 2045406 | cairo | not applicable, as 2037290 |
| 2045407 | formats from the child | complete; same class: see 1 and 2 |
| 2045410 | WebGPU row padding | complete, no variants found |
| 2045617 | cairo | not applicable, as 2037290 |
| 2045623 | SWGL NaN in gradients | complete, no variants found (all of SWGL read) |
| 2045625 | SWGL NaN in depth | complete, no variants found |
| 2045769 | sizes in snapshots | complete, no variants found |
| 2045770 | ANGLE constant folding | not examined, as 2029402 |
| 2045852 | WebGPU native extensions | complete; weak lead on alignments |
| 2045865 | cairo | not applicable, as 2037290 |
| 2047719 | SWGL YUY2 with a width of two | complete, no variants found |
| 2048799 | cairo | not applicable, as 2037290 |
| 2048801 | cairo | not applicable, as 2037290 |
| 2049398 | cairo | not applicable, as 2037290 |
| 2049399 | cairo | not applicable, as 2037290 |
| 2049805 | image strides from the child | complete; same class: see 1 and 2 |
| 2049810 | Android hardware buffers | complete, no variants found (read only, Android not run) |
| 2049818 | memory unmapped while rendering | complete, no variants found |
| 2049822 | texture sizes | complete, no variants found |
| 2050368 | cairo | not applicable, as 2037290 |
| 2050871 | WebGPU swap chain parameters | complete, no variants found |
| 2051653 | FenceD3D11 data race | complete; weak lead on `mFenceValue` |
| 2051658 | texture formats | complete, no variants found |
| 2053326 | OTS and COLR variation data | complete for web fonts; weak lead for 32-bit |

## Not examined

- ANGLE: no search for the same patterns in tree_ops, constant folding or the validators, and none for limits in WebGLShaderValidator.
- WebGPU: the D3D12 and Metal code of wgpu-hal.
- Windows: the replay of print recordings, and most of `DCLayerTree.cpp` (only searched for memory copies and lookups).
- HarfBuzz's subsetter, which SkPDF uses; `SkPDFTag`, `SkPDFMetadata` and `SkPDFDocument` were only skimmed.
- The Rust path rasterizers of accelerated canvas (`wpf-gpu-raster`, `aa-stroke`): only the C interface and its output buffer; also not `fontations_glue`.
- Finding 2 wasn't run, because it needs hardware WebRender and a modified content process.
- Deserializers other than that of `ImageDescriptor` weren't searched for checks that honest content can fail (the class of finding 1).
