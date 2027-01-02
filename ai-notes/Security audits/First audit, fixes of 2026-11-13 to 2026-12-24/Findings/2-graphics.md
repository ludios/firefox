# 2-graphics: second pass over graphics IPC (HEAD 8c8fbd5f298c)

Attacker model: a compromised content process talking to the GPU/parent process. This build has no MOZ_DIAGNOSTIC_ASSERT, so only release assertions count as checks. Nothing was built or run against a browser: the findings are proven by reading, and the scripts are only models of the arithmetic.

## Findings

### 1. Canvas uploads of 2- and 3-byte formats copy uninitialised GPU buffer memory into a canvas that the content process can read

- **Rating:** CONFIRMED by reading every link (not run). What the uninitialised bytes contain depends on the driver.
- **Severity guess:** medium. A compromised content process reads up to about 512 KiB per draw of memory that the GPU process's GL driver handed out without clearing it, which can hold pixels or buffers of other sites (the shared context, WebRender and every process's WebGL contexts live in that process). No write.
- **Class:** same function as bugs 2097535 / 2097537 / 1991040 (uninitialised or mismatched data in `UploadSurface`). Bug 1991040 added a check that the surface's bytes per pixel equal the handle's, but nothing checks that they equal those of the GL format that is used for the upload.
- **Where:** `SharedContextWebgl::UploadSurface`, dom/canvas/DrawTargetWebgl.cpp (about 2594-2745):

      int32_t bpp = BytesPerPixel(aFormat);
      if (bpp != BytesPerPixel(aData->GetFormat())) { return false; }
      ...
      Span<const uint8_t> range(..., std::max(srcRect.height - 1, 0) * size_t(stride) + srcRect.width * bpp);
      if (mUseUploadBuffer && range.Length() <= kUploadBufferSize) {
        ... UninitializedBufferData_SizeOnly(LOCAL_GL_PIXEL_UNPACK_BUFFER, kUploadBufferSize, ...)
        mUploadBuffer->BufferSubData(..., uploadOffset.value(), range.Length(), range.data(), true);
        texDesc.pboOffset = Some(uploadOffset.value());
      ...
      texDesc.unpacking.rowLength = stride / bpp;
      ...
      GLenum extFormat = aFormat == SurfaceFormat::A8 ? LOCAL_GL_RED : LOCAL_GL_RGBA;

  For a format with 2 bytes per pixel (R8G8, R5G6B5_UINT16, A16, Depth), GL reads 4 bytes per pixel with a row length of stride/2 pixels, i.e. twice as many bytes as were written. For 3 bytes per pixel it reads a third more. 512x512 R8G8: 524288 bytes written, 1048576 read.
- **Path:**
  1. SOURCESURFACECREATION event: `RecordedSourceSurfaceCreation(S&)` accepts any `SurfaceFormat` up to UNKNOWN (gfx/2d/RecordedEventImpl.h) and `Factory::CreateDataSourceSurface` allocates it. `PlayEvent` adds it as a source surface.
  2. DRAWSURFACE to an accelerated canvas: `DrawTargetWebgl::DrawSurface` -> `DrawRect` -> `SharedContextWebgl::DrawRectAccel`. `SupportsPattern` checks only the size. `AllocateTextureHandle(mCurrentTarget, format, ...)` takes the surface's format -> `UploadSurfaceToHandle` -> `UploadSurface`.
  3. `WebGLContext::TexImage` -> `TexUnpackBytes::Validate` (TexUnpackBlob.cpp) checks a PBO upload only against `pbo->ByteLength() - pboOffset`, which is the 1 MiB of the whole buffer, not the part that was written. So the upload succeeds and the tail comes from the part of `mUploadBuffer` that nothing has written since `UninitializedBufferData_SizeOnly`.
  4. The canvas now shows those bytes; GET_DATA_FOR_SURFACE of a snapshot (or the snapshot shmem) gives them to content.
- **Tried to refute:** without the PBO (`cpuData`), WebGL's validation sees the real length and rejects the upload, so only the PBO path is affected. That path is on by default (`mUseUploadBuffer = true`) except with D3D ANGLE (Windows) and Intel's native GL on macOS. No caller checks the format. `RecordedSourceSurfaceCreation` is reachable in `CanvasTranslator`. The tail is always from the not yet written part of the buffer, so it isn't another canvas's upload directly, but what the driver left in the allocation.
- **Fix:** in `UploadSurface` (and `AllocateTextureHandle`/`SupportsPattern`) accept only A8 and the 4-byte BGRA/BGRX/RGBA/RGBX formats: `if (bpp != (aFormat == SurfaceFormat::A8 ? 1 : 4)) return false;`. Even better, let the recording events accept only the formats that the recorder emits.

### 2. A failed readback into a PBO isn't noticed, and the uninitialised PBO is returned as the contents of a snapshot

- **Rating:** CONFIRMED by reading (not run); same caveat about the driver.
- **Severity guess:** medium, as 1. Up to 64 MiB per surface (`max-snapshot-pbo-memory`) and also on Windows, because this path doesn't depend on `mUseUploadBuffer`.
- **Where:** `SharedContextWebgl::ReadInto`, dom/canvas/DrawTargetWebgl.cpp (about 1314-1357), introduced with the PBO readbacks (bug 1999048, d57308a2f57e):

      desc.pi.format = aFormat == SurfaceFormat::A8 ? LOCAL_GL_RED : LOCAL_GL_RGBA;
      desc.packState.rowLength = aDstStride / BytesPerPixel(aFormat);
      bool success = true;
      if (aBuffer) {
        mWebgl->BindBuffer(LOCAL_GL_PIXEL_PACK_BUFFER, aBuffer);
        mWebgl->ReadPixelsPbo(desc, 0);     // void: errors are lost

  `ReadSnapshotIntoPBO` allocated the buffer with `UninitializedBufferData_SizeOnly(bufSize)` where `bufSize` is computed with the surface format's bytes per pixel.
- **Path:**
  1. RESOLVE_EXTERNAL_SNAPSHOT event with `mFormat = R8G8` (`RecordedResolveExternalSnapshot(S&)` accepts any format), after a RecvSnapshotExternalCanvas of the process's own WebGL canvas: `CanvasTranslator::ResolveExternalSnapshot` -> `ImportSharedSnapshot` -> `SharedContextWebgl::ImportSurfaceDescriptor(..., aFormat)` returns a `SourceSurfaceWebgl` whose handle has the format R8G8 (whether or not the upload worked).
  2. PCanvas ClearCachedResources sets `mShouldClearCaches`; the next `DrawTargetWebgl::BeginFrame`/`EndFrame` -> `ClearCachesIfNecessary` -> `ClearAllTextures` -> `PruneTextureHandle` -> `UnlinkSurfaceTexture` -> `SourceSurfaceWebgl::OnUnlinkTexture(aForce = false)` -> `ReadSnapshotIntoPBO(this, mHandle)`.
  3. `ReadPixelsImpl` needs 4 bytes per pixel, finds "buffer too small" and returns. `ReadInto` still returns true, so the untouched PBO becomes `mReadBuffer`.
  4. `ReadSnapshotFromPBO` copies the buffer with `GetBufferSubData` (sizes computed with 2 bytes per pixel, so they pass) into a data surface, or via GET_DATA_FOR_SURFACE -> `ReadDataInto` directly into the content process's shared memory.
- **Tried to refute:** the asserts on `aFormat` at the top of `ReadInto` are MOZ_ASSERT. The non-PBO branch does check the result. Any other error in `ReadPixelsPbo` (incomplete framebuffer after a failed texture allocation, which is a plausible non-malicious way in) has the same effect.
- **Fix:** let `ReadPixelsPbo` report success (as `ReadPixelsInto` does) and return it from `ReadInto`; accept only A8/BGRA/BGRX in `ImportSurfaceDescriptor` or in the event's constructor.

### 3. `APZCTreeManager::BuildOverscrollHandoffChain` never ends if the scroll parent ids that content sends form a cycle

- Rating: CONFIRMED (every link read; not run)
- Severity guess: sec-low, denial of service. A compromised content process hangs APZ's controller thread, with the tree lock held and memory growing, at the next touch, wheel, pan or mouse-down event over its tab. Without a GPU process that thread is the main thread of the parent process; with one, the parent's main thread waits for it in the synchronous `PAPZBridge` message with the event.
- Same class: finding 3 in gfx-layers-webrender.md (`FocusState::Update`), a walk along ids from content whose only guard is a debug assertion.

`gfx/layers/apz/src/APZCTreeManager.cpp:3214`:

    while (apzc != nullptr) {
      result->Add(apzc);
      ...
      // Guard against a possible infinite-loop condition. If we hit this, the
      // layout code that generates the handoff parents did something wrong.
      MOZ_ASSERT(apzc->GetScrollHandoffParentId() != apzc->GetGuid().mScrollId);
      RefPtr<AsyncPanZoomController> scrollParent = GetTargetAPZC(
          apzc->GetGuid().mLayersId, apzc->GetScrollHandoffParentId());
      apzc = scrollParent.get();
    }

Path: `PWebRenderBridge::SetDisplayList` carries a `WebRenderScrollData`; `ParamTraits<ScrollMetadata>::Read` (LayersMessageUtils.h) reads `mScrollParentId` as it is. `ProcessDisplayListData` calls `ValidateShape` (indices and descendant counts only) and `SanitizeScrollData` (referent layers ids only). `APZCTreeManager::PrepareNodeForLayer` passes the metadata to `AsyncPanZoomController::NotifyMainThreadTransaction`, which stores it on each paint: `mScrollMetadata.SetScrollParentId(aScrollMetadata.GetScrollParentId());`. An input event over the tab creates an `InputBlockState`, whose constructor calls `mTargetApzc->BuildOverscrollHandoffChain()`. One scroll frame that names itself as its scroll parent is enough; so are two that name each other, for which not even the debug assertion fires. A cycle is also possible through fixed-position targets (`mFixedPosScrollContainerId`), which `FindHandoffParent` follows: its check only excludes a target equal to the APZC itself.

Tried to refute: `GetTargetAPZC(layersId, scrollId)` finds any APZC of the same layer tree, not only ancestors; nothing between the message and the loop compares the ids; the `NS_WARNING`s don't leave the loop; `AsyncPanZoomController::GetParent` cycles are not possible (only the first node that holds an APZC sets its parent), so the other parent walks in this file are fine.

Fix: stop when the APZC is already in the chain (chains are a few entries long), for both the scroll parent and the `FindHandoffParent` branch.

## Weak leads

- A FilterNode set as its own input, or a cycle, via FILTERNODESETINPUT makes `FilterNodeSoftware::Invalidate`/`GetOutputRectInRect` recurse without end (stack overflow crash, plus a reference cycle that leaks). gfx/2d/FilterNodeSoftware.cpp.
- `FilterNodeCompositeSoftware::InputIndex` returns `aInputEnumIndex - IN_COMPOSITE_IN_START` unchecked; the following `resize(inputIndex + 1)` can ask for up to 2^31 entries (abort/huge allocation).
- Content can crash the GPU process at will through release assertions in the replay: `FilterNode*::SetAttribute` with an unexpected index (MOZ_CRASH), `ArithmeticCombine` with a size other than 4, `DuplicateEdges` with a non-intersecting input rect (`DataAtOffset` MOZ_CRASH), POPLAYER without a layer in DrawTargetSkia, a blob image replay that fails.
- `Translator::DrawDependentSurface` recurses without end if a dependent surface draws itself (CrossProcessPaint, main thread of the parent process): stack overflow crash of the whole browser.
- `ReadDrawOptions`, `RecordedPushLayerWithBlend` and `RecordedDrawSurfaceWithShadow` accept `CompositionOp::OP_COUNT` (inclusive upper bound).
- `RecordedFill::PlayEvent` passes on a null path if the lookup fails.
- `Moz2DImageRenderer`: `blobFont.mFontInstanceKey` in the blob isn't checked against the namespace of the blob, so a blob can draw with another process's font (it can't read the result).
- Unbounded `mNumOctaves` in feTurbulence replay: hangs the replay thread.
- `WebGLContext::ValidateInvalidateFramebuffer` (dom/canvas/WebGL2ContextFramebuffers.cpp) checks the `attachments` Span, which can point into the child's shared memory, and then gives the driver the same pointer if a framebuffer is bound (a double fetch). Only with `webgl.allow-fb-invalidation`, which is off by default. Fix: copy into `scopedVector` in both branches.
- `QueueParamTraits<nsAString>::Read` and `<nsACString>::Read` (dom/canvas/QueueParamTraits.h) compute `(len + 1) * sizeofchar` in 32 bits and then write `buf[len] = 0`: an out-of-bounds write for `len` = 0x80000000. No WebGL command takes an nsString, so it is dead code; delete both.
- `WebRenderBridgeParent::SanitizeScrollData` doesn't check the animation ids in the scroll data (scrollbar, fixed, sticky and zoom animation ids) against the sender's namespace, unlike `OwnsCompositorAnimationsId` for OMTA. `APZCTreeManager::SampleForWebRender` turns them into WebRender transform properties, which are global for the window, so content can override the transform of an animated element of the browser UI or of another process if it guesses the id.
- `CanvasTranslator::LookupSourceSurfaceFromSurfaceDescriptor`: `MOZ_RELEASE_ASSERT(texture->AsMacIOSurfaceTextureHost())` with a `videoType` from content: GPU process crash at will.
- `FilterNodeWebgl::ReserveInputIndex` resizes to the unchecked composite input index, like the software version above.
- WebGPU: swap-chain textures in shared memory are imported with `cleared = true` (gfx/wgpu_bindings/src/server.rs, `create_texture_with_imported_dmabuf` and `_d3d11_resource`; a comment there says that `false` is wanted), so a page that presents one with loadOp "load" without drawing gets whatever the driver's new allocation holds. Kernel drivers normally zero exported allocations.
- `WebGPUParent::EnsureSharedTextureForSwapChain` reuses a recycled SharedTexture without checking that `aDeviceId` is the device that allocated it.
- `RemoteTextureOwnerClient::RegisterTextureOwner` records an owner id even if the map already has it for another client of the same process. Everything runs on one thread and surfaces of another GL context are rejected, so nothing bad follows today.
- More release assertions that content can trigger (GPU process crash): `ContentCompositorBridgeParent` test methods (`MOZ_RELEASE_ASSERT(state->mParent)`), `RecvAddSharedSurface` with a non-increasing resource id, `unwrap`/`expect` on message contents in WebGPU's server.rs, `HostWebGLContext::GetWebGL2Context` for a WebGL 1 context.
- Not security: `FilterNodeTableTransferWebgl::ToColorMatrix` (dom/canvas/FilterNodeWebgl.cpp) ends with `return true;` also if the tables don't have 2 entries, so such a transfer becomes an identity matrix on accelerated canvases. It looks like it should be `return false`.
- `LayerTreeState::mContentCompositorBridgeParent` (gfx/layers/ipc/CompositorBridgeParent.h) is a raw pointer that is set in `ContentCompositorBridgeParent::AllocPWebRenderBridgeParent`, never cleared, and used by `CompositorBridgeParent::NotifyJankedAnimations`. It is safe today only because `WebRenderBridgeParent::ActorDestroy` always erases the whole state before the manager is freed (see the refuted list). `StopAndClearResources` clears `mWrBridge` and `mParent` in the same states but leaves this one; clear it there too, or make it a WeakPtr.
- `AsyncPanZoomController::mTreeManager` is a raw pointer that is read on the controller, sampler and repaint threads while `Destroy()` nulls it on the updater thread. With the main thread as controller thread, the runnable that `APZCTreeManager::ClearTree` sends to the main thread keeps the manager alive long enough. Android uses another thread as controller thread (widget/android/nsWindow.cpp, `SetControllerThread`), so there a window that closes during an input event has a short use-after-free race. Content can't close the window by itself; not traced further.
- Not security, but a possible hang (upstream, since bug 2006571, 70bccaa4fa65): `CompositorBridgeParent::GetCompositorBridgeParentFromWindowId` holds `sIndirectLayerTreesLock` while it calls `WebRenderBridgeParent::GetWebRenderAPI()`, which for a root bridge that is still initialising runs `EnsureWebRenderBridgeParentInitialized`, and that locks the same non-recursive monitor. The map is ordered by layers id, so it needs a render event for a window that is already gone (or has a higher id) while another window's WebRender is being created. Read only, not reproduced.

## Refuted candidates

- `DrawTargetSkia::PushLayerWithBlend` installs an image that borrows the mask's pixels as a clip shader until PopLayer; a mask whose data is in a `mDataSurfaceShmems` mapping would dangle after SetDataSurfaceBuffer. Safe: the image takes `SourceSurfaceWebgl::GetData()`, which first replaces borrowed data by an owned copy (`mOwnsData`).
- Snapshots of a fallback DrawTargetSkia (borrowed pixels of the BufferTextureData) after TEXTURE_DESTRUCTION: safe, `TextureData::ReturnDrawTarget` calls DetachAllSnapshots, and `RemoveDrawTarget` runs first.
- Heap write in `DuplicateEdges`: always stopped by a MOZ_CRASH in `DataAtOffset`.
- `CopyRect` with stale `mRequestedRect` or odd formats: release assertions on format, source rect and destination rect.
- RemoteTextureMap: owner ids are keyed by (child id, owner id) and the child id comes from the actor; two clients of one process with the same owner id only swap references; `SwapChain::StoreRecycledSurface` rejects surfaces of another GL context; WebGPU and WebGL resources have separate members in the wrapper, so there is no type confusion.
- PVideoBridge: lookups compare the content id; the singleton table hands out RefPtrs. PCompositorManager: namespaces and shared surface ids are checked against the ones that the parent assigned. PVsyncBridge and PAPZBridge: the child side is the UI process.
- `ShmemTextureHost` and `RenderBufferTextureHost`: the descriptor is copied, sizes are checked against the shmem, content can change only pixels; the shmem lives until the render texture is gone. WebRender's upload code checks stride and size with `assert!`.
- `ShmSegmentsReader`: sizes come from the mapping, not from its contents; all users copy the bytes before parsing (`Read` into a `wr::Vec`), including raw fonts and font descriptors.
- WebGL's command queue: scalars, enums and strings are copied before they are checked. Spans alias the child's memory; `UniformData` copies first, `BufferData`/`BufferSubData` upload from the index cache that is validated, and uploads of textures read each byte once.
- `HostWebGLContext`: attribute, texture unit, draw buffer, uniform block, buffer binding, sampler and extension indices are all bounds-checked in the parent; `SnapshotInto`, `ReadPixels*` and `GetBufferSubData` check the destination size (the 32-bit product in `GetFrontBufferSnapshot` only makes the shmem too small, which is then rejected).
- WebGPU: mapped ranges are checked again by wgpu-core at each access, shmem sizes are release-asserted, and descriptors come in a ByteBuf, not in shared memory.
- `WebRenderScrollData`: `ValidateShape` checks all indices and counts, `SanitizeScrollData` clears referents that the sender doesn't embed, so there is no cycle between layer trees and no foreign subtree.
- Upload of a texture in a mapping that content replaced by a smaller one: a panic, not an overread.
- Two data shmems per surface, `DrawWGRPath` against `ResetPathVertexBuffer`, texture handle user data, filter backend confusion, `SharedSurfacesHolder::Get` namespace, font descriptors and OTS, gradient cache, odd formats given to Skia: all checked, all fine.
- Fork commits 787c02da7212 (wheel transactions; UI process side only) and a1f26643f21e (UI resolution; parent side state only): nothing that content controls, no check weakened.
- SWGL `findGradientStopPair` (swgl_ext.h) reads the stop tree through a raw pointer, `swgl_validateGradientFromStops` checks a smaller size than the tree has, and the parent doesn't check stop offsets from content (NaN, unsorted). Still no overread: `write_gpu_gradient_stops_tree` fills unused entries with 1.0 and only offsets below 1 are searched, so the walk can't pass the last stored block. Checked with a model for 2 to 720 stops (`gradient_tree.py`): overshoot 0. This relies on the padding value; a comment there would help.
- SWGL `rasterize.h`: rows and spans are clipped to the target, NaN coordinates give empty or one-pixel spans, `clip_side` stays within its arrays. Clip-rect spans (bug 2094023) can leave a length that isn't a multiple of 4, but each `swgl_drawSpan` with a clip rect commits once, and the rest goes through `draw_span`, which handles partial chunks. In `ps_quad_mask.glsl` all lengths are multiples of 4.
- SWGL sampling: every `texelFetch` overload clamps, `texelFetchPtr` returns a zero buffer if any fetch of the group is outside, and `init_filter` turns linear filtering off for textures that are too narrow (2 pixels, 4 for YUY2).
- `CompositorVsyncScheduler::mVsyncSchedulerOwner` (raw) after the root bridge is gone: `Destroy()` cancels the tasks under their locks, and `ScheduleComposition` returns early afterwards.
- `RendererOGL::mBridge` and the runnables `NotifyDidRender`/`NotifyDidStartRender` (raw `CompositorBridgeParent*`): teardown waits for `RemoveRenderer` on the render thread, and `DeferredDestroy` is queued behind the runnables that were already sent.
- `LayerTreeState::mContentCompositorBridgeParent` left dangling by an actor whose registration fails: IPDL reserves the id before it calls Alloc, so content can't provoke that. `DisconnectWrBridge` skips the erase only if another bridge owns the state, and that bridge has set the pointer to its own manager.
- `AsyncImagePipelineManager`'s raw `mWrBridge`: cleared by `RemovePipeline` in `ClearResources`; abandoned holders are never asked for it. `WebRenderBridgeParent::mCompositorBridge`: cleared on every destroy path, and managed actors go before their manager. `WebRenderImageHost::mCurrentAsyncImageManager`: only set during one call.
- `VideoBridgeParent::LookupTexture` sends a lambda that captures locals by reference: the caller waits until it ran, and IPDL rejects pending replies when the actor dies.
- `CanvasTranslator::TryResolveExportedSurface` replays canvas events inside a WebGL upload: the export entry is looked up again afterwards, WebGL's GL contexts make themselves current before each call, and the upload checks the real size of the surface against the child's `size`.

## Areas

| Area | Result | Depth |
|---|---|---|
| 1. PImageBridge | nothing new | `ImageBridgeParent.cpp`, `CompositableTransactionParent.cpp`, `ISurfaceAllocator.cpp`, `TextureHost.cpp` read almost completely |
| 1. PCompositorBridge, PCompositorManager | nothing; one hardening lead, one possible hang | `CompositorBridgeParent.cpp` from line 255, `ContentCompositorBridgeParent.cpp`, `CompositorManagerParent.cpp`, `LayerTreeOwnerTracker.cpp` read. `WebRenderBridgeParent.cpp` only in parts (resource updates, scroll data, creation, destruction, test and APZ messages); not read in this pass: about lines 1640-2440 and 2830-3500 |
| 1. RemoteTextureMap and owner ids | refuted, one weak lead | `RemoteTextureMap.cpp` read completely |
| 1. PVideoBridge, PVsyncBridge | refuted | read completely; the child side of PVsyncBridge is the UI process |
| 1. PAPZCTreeManager, APZ input block ids | finding 3 | The protocol no longer exists (0904ef66f223, bug 1806759): PAPZ goes to `RemoteContentController.cpp`, PAPZBridge has the UI process as its child. Both read. `APZUpdater.cpp`, `WebRenderScrollData.cpp` and about 40% of `APZCTreeManager.cpp` read. `AsyncPanZoomController.cpp` and `InputQueue.cpp` only looked up at single places |
| 2. Recorded Moz2D events | weak leads (crashes, hangs) | `RecordedEventImpl.h` (except 140-1800, which is mostly class declarations), `RecordedCanvasEventImpl.h`, `RecordedEvent.cpp`, `InlineTranslator`, `FilterNodeSoftware.cpp`, `FilterNodeWebgl.cpp`, `DrawTargetSkia.cpp`, `Blur.cpp`, FreeType fonts read. Not read: DirectWrite and macOS `CreateScaledFont`, Skia itself |
| 2. Accelerated canvas behind the replay | findings 1 and 2 | `DrawTargetWebgl.cpp` read almost completely; `wpf-gpu-raster` not read |
| 3. Shared memory changed after validation | one weak lead (pref off) | `CanvasTranslator.cpp`, `IpcResourceUpdateQueue.cpp`, `ImageDataSerializer.cpp`, `BufferTexture.cpp`, `RenderBufferTextureHost.cpp`, WebGL's queue and its traits read completely |
| 4. HostWebGLContext, WebGLParent | weak leads (a double fetch behind a pref that is off, release assertions) | Both read completely, plus the called WebGLContext methods that index or size by a child value (buffers, uniforms, samplers, framebuffers, vertices, state, surface uploads). Not read: `WebGLContextDraw.cpp`, most of `WebGLTextureUpload.cpp` (compressed uploads, copies), ANGLE's own validation |
| 4. WebGPUParent | weak leads | `WebGPUParent.cpp` and about 60% of `server.rs` (lines 1125-1470, 1512-1860, 2110-3735) read; wgpu-core, naga and the Metal/IOSurface textures not |
| 5. SWGL rasterize.h | refuted | read completely |
| 5. Shaders with texelFetch | refuted | `swgl_ext.h` read completely, `texture.h` about 60%; the quad shaders with span functions read. Other shaders only checked through the clamping of `texelFetch`. `composite.h` and the generated shader code not read, `blend.h` and `gl.cc` only a few functions. With hardware GL, fetches outside a texture depend on the driver; not examined |
| 6. Ordering at shutdown | refuted, two weak leads | Went through every runnable and raw pointer member that a text search finds in gfx/layers/{ipc,wr,apz,composite}, gfx/ipc, gfx/webrender_bindings and the canvas and WebGPU parents, and read the ones that looked suspicious in full. Not a full audit of lock order; platform compositors (DirectComposition, Core Animation, Wayland) not read |
