# gfx-layers-webrender

Line numbers are for `/home/at/tmp/secaudit7-src`. No browser, shell or build was run; everything below is from reading.

## Findings

### 1. 2023140's fix left one raw pointer to the video bridge: `KnowsCompositorVideo::GetLayersIPCActor()`

- Rating: CONFIRMED by reading every link (not reproduced: it is a race, and it needs a GPU process that dies). [WEB]
- Severity guess: low to moderate. Use after free with a virtual call on the freed object in the RDD process (sandboxed), on the same call path as the original bug, which was rated sec-moderate. The window is small. Only where there is a GPU process (so not on Linux by default), since otherwise the bridge isn't replaced.
- Original fix: bug 2023140, 3e431919b57b. `VideoBridgeChild::GetSingleton()` returned a raw pointer that `VideoBridgeChild::Open()` could free on another thread when the GPU process restarts. The fix made `GetSingleton()` and `KnowsCompositor::GetTextureForwarder()` return `RefPtr`, but turned the second accessor into one that drops its reference before it returns.
- Variant: `dom/media/ipc/RemoteVideoDecoder.cpp` 42

  ```cpp
  layers::LayersIPCActor* KnowsCompositorVideo::GetLayersIPCActor() {
    return GetTextureForwarder().get();
  }
  ```

  and its user, `gfx/layers/client/TextureClient.cpp` 1532, `TextureClient::CreateForYCbCr`:

  ```cpp
  if (!aAllocator || !aAllocator->GetLayersIPCActor()->IPCOpen()) {
  ```

  `IPCOpen()` is virtual and `VideoBridgeChild` doesn't override it, so the call does nothing but load the vtable of an object that may be gone.
- Path: a page plays software-decoded video. `FFmpegVideoDecoder::GetVideoBuffer` (on a decoder thread) -> `AllocateTextureClientForImage` -> `SharedPlanarYCbCrImage::CreateEmptyBuffer` -> `TextureClientRecycleAllocator::CreateOrRecycle` -> `YCbCrTextureClientAllocationHelper::Allocate` -> `TextureClient::CreateForYCbCr` -> `GetLayersIPCActor()`. The GPU process dies (a page can cause that through WebGL or a driver bug). On the manager thread `VideoBridgeChild::Open()` replaces the singleton and drops its reference, and the channel error of the old bridge drops IPDL's. If both happen between the `CanSend()` check in `GetTextureForwarder()` and the call of `IPCOpen()`, the old bridge is freed first.
- Since a79e55cd69a1 (bug 2086368, 2026-10-30) the two events can come right after each other: `Open()` no longer waits for the old bridge's channel error.
- Refuted? Other owners of the old bridge are `TextureClient::mAllocator`, `ShmemHolder` and `TextureChild::mTextureForwarder`, so no texture of any decoder may be alive, e.g. at the first frame. The original report had the same condition. `CreateOrRecycle` checks `GetTextureForwarder()` before, which doesn't hold anything. `layers.recycle-allocator-rdd` is on by default. The other implementations of `GetLayersIPCActor()` return objects that the caller's `KnowsCompositor` keeps alive.
- Second effect, same line: if the bridge has closed since `CreateOrRecycle`'s check, `GetLayersIPCActor()` returns null and the virtual call crashes the RDD process.
- Upstream `origin/main` has the same code.
- Fix: in `CreateForYCbCr`, take `RefPtr<TextureForwarder> forwarder = aAllocator->GetTextureForwarder();` once, return if it is null or closed, and use it for the rest of the function, which now reads the singleton three times and can get different bridges or null. Then remove `GetLayersIPCActor()` from `KnowsCompositor`; its only other caller, `ImageContainer::HasOpenImageClient`, can use `GetTextureForwarder()`.

### 2. `NativeLayerRootWayland::mDRMFormat` is still a use-after-free race; the atomic did not fix it

- Rating: CONFIRMED by reading every link (not reproduced). Linux Wayland only, and only with the non-default pref `widget.dmabuf-feedback.enabled`.
- Severity guess: low. Parent process (or GPU process, if there is one on Wayland), atomic increment on a freed heap object and then a read of its modifiers; but the pref is `false` by default (`modules/libpref/init/StaticPrefList.yaml`) and the trigger is the compositor, not a page (a page can only ask for fullscreen, which makes some compositors send new feedback).
- Original fix: bug 2026286, ab7291b53321, "Data race on mDRMFormat causing heap-use-after-free in NativeLayerRootWayland::GetDRMFormat". It replaced `RefPtr<widget::DRMFormat> mDRMFormat` by `Atomic<widget::DRMFormat*>`.
- Variant: `gfx/layers/NativeLayerWayland.h` 96-98

  ```cpp
  already_AddRefed<widget::DRMFormat> GetDRMFormat() {
    return do_AddRef(mDRMFormat.load());
  }
  ```

  and `gfx/layers/NativeLayerWayland.cpp` 115, `NativeLayerRootWayland::SetDRMFormat`: `if (DRMFormat* oldFormat = mDRMFormat.exchange(aFormat)) { oldFormat->Release(); }`.
  The load and the AddRef are two steps. Only the pointer's own data race is gone, which quiets TSan; the lifetime race that the bug describes is the same as before.
- Path: the render thread, in `NativeLayerWaylandRender::NextSurfaceAsDrawTarget` (1278) or `NextSurfaceAsFramebuffer` (1293), calls `mRootLayer->GetDRMFormat()` and has done `load()`. The main thread gets new dmabuf feedback: `DMABufFormats::PendingDMABufFeedbackDone()` (`widget/gtk/DMABufFormats.cpp`) does `mDMABufFeedback = std::move(mPendingDMABufFeedback)`, which drops the references that the old feedback held, and then runs the refresh callback installed by `NativeLayerRootWayland::Init()` (`EnableDMABufFormatsLocked`), which calls `SetDRMFormat(format)`. `mDRMFormat` held the last reference, so `Release()` frees the old `DRMFormat`. The render thread then increments the refcount in freed memory and reads the format's modifiers.
- Refuted? The render thread holds only the child layer's `WaylandSurfaceLock lock(mSurface)`, not the root surface's lock, so the two sides have no lock in common. `NS_INLINE_DECL_THREADSAFE_REFCOUNTING` doesn't help, since the object is gone. The code is under `#ifdef NIGHTLY_BUILD`, which this tree is (164.0a1), and `gfx.webrender.compositor` is on by default on GTK, so only the feedback pref keeps it off.
- Upstream `origin/main` has the same code.
- Also: `NativeLayerRootWayland::Shutdown()` (309) does `mDRMFormat = nullptr;`, which now leaks the format, because the member no longer owns anything through a `RefPtr`.
- Fix: a small `Mutex` around a plain `RefPtr<DRMFormat>`: copy it under the lock in `GetDRMFormat()`, swap it under the lock in `SetDRMFormat()` (release the old one after unlocking), and call `SetDRMFormat(nullptr)` in `Shutdown()`.
- Siblings: `do_AddRef(x.load())` and `RefPtr = atomic.load()` in gfx, widget, dom, ipc, layout, netwerk, xpcom, image and toolkit: the only other one is `gfx/thebes/gfxFontEntry.h` 638, whose callers hold `mLock`.

### 3. The EGL DMABUF export query can write up to four modifiers into a single `uint64_t`

- Rating: LIKELY. Every link in our code is read; the missing link is a driver on the default path that reports more than one plane. Linux only, and only where DMABUF surfaces are allocated by EGL export instead of GBM.
- Severity guess: low. Heap corruption in the process that owns the GL context (parent or GPU process), and a page can cause such surfaces to be created (WebGL, accelerated canvas, video copies) [WEB]. But it depends on the driver, and the values written are format modifiers that the page doesn't choose.
- Original fix: none in this group. It is code that landed since, next to the DMABUF code of bugs 2026286 and 2027359. The single variable in the YUV class comes from 62d1d8ae6533 (bug 2107474, "Unify CreateWlBuffer() implementations", 2026-12-30); before that the YUV class had an array of four, and the RGBA class had a single variable as its last member.
- Where: `widget/gtk/DMABufSurface.cpp` 924, `DMABufSurfaceRGBA::CreateExport`

  ```cpp
  if (!egl->fExportDMABUFImageQuery(mEGLImage[0], &mFOURCCFormat,
                                    &mBufferPlaneCount, &mBufferModifier)) {
  ...
  if (mBufferPlaneCount > BUFFER_SURFACE_PLANES) {
  ```

  and 1699, `DMABufSurfaceYUV::CreateYUVPlaneExport`, which passes `&bufferPlaneCount, &mBufferModifier` and checks `bufferPlaneCount != 1` only afterwards. `widget/gtk/DMABufSurface.h` 158-160: `uint64_t mBufferModifier;` is followed directly by `struct gbm_bo* mGbmBufferObject[BUFFER_SURFACE_PLANES]{};`.
- Path: the specification of EGL_MESA_image_dma_buf_export says "<num_planes> must be at most 4. <modifiers> must be an array of at least <num_planes> elements." Mesa's `dri2_export_dma_buf_image_query_mesa` writes `modifiers[i] = modifier` for every plane. With two to four planes, 8 to 24 bytes land in `mGbmBufferObject[0..2]`. For an RGBA surface two to four planes pass the check, so the surface is used; `DMABufSurface::ReleaseDMABuf()` (331) then calls `GbmLib::Destroy(mGbmBufferObject[i])` on each non-null entry, i.e. on a modifier value taken for a pointer. The YUV path rejects the surface, but after the write.
- Refuted? Partly. `FEATURE_DMABUF_SURFACE_EXPORT` is blocklisted for all Mesa drivers (`widget/gtk/GfxInfo.cpp` 1200-1211), so by default only other drivers (NVIDIA) take this path. As far as I know those report one plane; I could not check. On Mesa it takes `widget.dmabuf-export.force-enabled` (default false); there radeonsi reports two or three planes for surfaces with a DCC modifier and iris for ones with an auxiliary modifier.
- Upstream `origin/main` has the same code.
- Fix: in both functions, a local `EGLuint64KHR modifiers[BUFFER_SURFACE_PLANES] = {DRM_FORMAT_MOD_INVALID};`, check the plane count, then `mBufferModifier = modifiers[0]`.
- Next to it (ordinary bug, not verified on hardware): since 62d1d8ae6533 the modifier exported for plane 1 of a YUV surface replaces the one of plane 0. A driver whose modifier depends on the size of the plane would import plane 0 with the wrong one.

## Weak leads

- Next to finding 1, ordinary bug: because `VideoBridgeChild` doesn't override `IPCOpen()`, `TextureClientRecycleAllocator::CreateOrRecycle` never sees that the allocator of a pooled texture is closed, and reuses textures of the old bridge after the GPU process restarted.
- [CP] Shutdown only: `VideoBridgeParent::DoUnregisterExternalImages` -> `MaybeDestroyRenderTexture` -> `ShmemDeallocRunnable::Run` unmaps the shmem while the `ShmemTextureHost` lives on; the surface from `BufferTextureHost::GetAsSurface` keeps only the host alive, so a canvas thread that is still reading would read unmapped memory. Missing link: whether the canvas threads have stopped by then.
- [PA] `SHMBufSurfaceRGBA::CreateImpl(handle, descriptor)` (`widget/gtk/SHMBufSurface.cpp`), reached from `NativeLayerRootRemoteWaylandParent::HandleChangedSurface`, doesn't compare width, height and stride with the size of the handle; `GetAsSourceSurface` would read past the mapping in the parent. Missing link: presentation layers only call `CreateWlBuffer`. The GPU process is off by default on Linux.
- `SHMBufSurfaceRGBA::CreateImpl`: `CheckedInt<int> stride = GetWidth() * GetFormatBPP();` and the line for the size multiply as plain `int` first, so the overflow checks never fire. Callers pass window and layer sizes; no huge one found.
- `BufferTextureHost`'s constructor uses the result of `SHMBufSurface::Create(nullptr, aDesc)` without a null check; it only fails on values that the validation of the descriptor already excludes.
- [CP] `RemoteTextureMap` with hostile ids: `UpdateTexture` and `PushTexture` only `MOZ_ASSERT` that ids increase, and `UnregisterRemoteTextureHostWrapper` counts down the consumers of the wrapper's owner. Mix-ups stay within one child; no memory problem found.
- [CP] `BorrowExternalBuffer` matches `wl_buffer`s by the UID and PID that content wrote into the DMABUF descriptor: an old buffer of the same layer can be shown, no memory effect.
- Ordinary bug: `NativeLayerWaylandExternal::mLastSurface` and `NativeLayerRemoteWayland::mLastExternalSurface` compare the address of a surface that they don't keep alive, so a new surface at the same address is taken for the old one and a stale frame stays on screen.
- `DCSwapChain::Resize` destroys `mEGLSurface` without clearing the GL context's surface override. ANGLE validates the handle; no effect known.

## Bugs of the group

Backouts: 2023443's first landing 0517b85e48a4 was backed out (7f7b80f213e1), relanded in April in two parts of which the second was reverted (26cc641dfb48), and landed for good as 6297b2bd7b27 and ccc36ae93366, both in this tree. 2027359's first landing fb4fb242246f was reverted for a broken build and relanded as 95f2586be642. `git log origin/main --grep` shows no other backout or follow-up.

| Bug | What | Result | Depth |
|---|---|---|---|
| 2010727 | `VideoBridgeParent` looked up content ids through raw actors | complete, no variants found | VideoBridgeParent read whole; duplicate serials are a known lead |
| 2011129 | duplicate operations in display list transactions | complete, no variants found | TextureHost, WebRenderTextureHost, AsyncImagePipelineManager, RenderThread, WebRenderBridgeParent read |
| 2017894 | duplicate operations in `ImageBridgeParent::RecvUpdate` | complete, no variants found | as 2011129 |
| 2018430 | buffer size in `RecvGetSnapshot` | complete, no variants found | read, with the size helpers |
| 2021178 | `Maybe<>` from the size and stride helpers | complete, no variants found | all callers listed, the main ones read |
| 2021909 | `FreeShmemSection` | complete, no variants found | ISurfaceAllocator, TextureReadLock read |
| 2022381 | surface of `BufferTextureHost::GetAsSurface` outlived the buffer | complete, no variants found | CanvasTranslator and the other callers read; see the second weak lead |
| 2022731 | namespace 0 in external image ids | complete, no variants found | replaced by 2023443; the fork picks the ids in the compositor (ac343fc3b0cd) |
| 2022874 | shmem too small for a decoded RGB frame | complete, no variants found | RemoteMediaManagerChild checks stride and size |
| 2023130 | shadowed `owner` while waiting for a remote texture | complete, no variants found | the code was rewritten since; RemoteTextureMap 60-330 and 560-1420 read |
| 2023140 | raw pointer from `VideoBridgeChild::GetSingleton` | variant: see 1 | every user of `GetSingleton`, `GetTextureForwarder` and `GetLayersIPCActor` listed and the ones on the decoder path read |
| 2023266 | scroll data subtrees | complete, no variants found | recursion depth is still content's choice: a crash only, known class |
| 2023276 | null buffer and unreadable shmem | complete, no variants found | all three diffs and their callers |
| 2023407 | captures written for a child | complete, no variants found | only the root bridge can write captures |
| 2023413 | owners of layer trees | complete, no variants found | ContentCompositorBridgeParent read |
| 2023443 | external images and pipelines | complete, no variants found | relanded in May, see above |
| 2024241 | DEALLOCATE_CLIENT | complete, no variants found | TextureHost, TextureParent read |
| 2024243 | async screenshot sizes | complete, no variants found | profiler only; DCLayerTree's version skimmed |
| 2024247 | format and zero stride of shared surfaces | complete, no variants found | SharedSurfacesParent, SourceSurfaceSharedData read |
| 2026286 | `mDRMFormat` race | variant: see 2 | every link read |
| 2026601 | recorded events out of step | complete, no variants found | all readers of RecordedEventImpl.h to line 3028, plus the packed format of bug 2112056 |
| 2027284 | shmem freed before its RenderTextureHost | complete, no variants found | as 2011129 |
| 2027287 | YUV scalers | complete, no variants found | limits seen in the diff; other converters in gfx/ycbcr only skimmed |
| 2027339 | wrong number of image keys | complete, no variants found | the checks were seen in the diff and in the TextureHosts that I read; D3D11 only in the diff |
| 2027359 | DMABUF on the render thread | complete, no variants found | RenderLinuxTextureHost and DMABUFTextureHostOGL read; finding 3 is near it |
| 2027964 | root pipeline | complete, no variants found | pipeline add and remove read |
| 2027974 | duplicate `OpDestroy` | complete, no variants found | as 2011129 |
| 2027975 | height * stride of shared surfaces | complete, no variants found | as 2024247 |
| 2029424 | ANGLE, comma on interface blocks | complete, no variants found | the newer ANGLE (76fb6f485785) has every fix; comma, ternary and statements on blocks are parser errors; CollectVariables, OutputHLSL and the large-array pass read where they index blocks; other passes not read |
| 2029457 | raw `AsyncImagePipelineManager` in queued operations | complete, no variants found | read whole |
| 2029896 | RecordedTextureData on two threads | complete, no variants found | CanvasChild read, other client code skimmed |
| 2030230 | shmem of ShmemTextureHost | complete, no variants found | see the second weak lead for shutdown |
| 2030324 | enums that Rust trusts | complete, no variants found | 303 uses of the enum serializers listed, none with a sentinel as its bound |
| 2030377 | enums that Rust trusts | complete, no variants found | same |

## Not read

- `RenderD3D11TextureHost.cpp` and the Android render hosts (not again in this audit).
- `DCLayerTree.cpp` 3067-3438 (shader setup) and its async screenshot.
- `NativeLayerCA.mm` from 1300 on. The rest, `SurfacePoolCA.mm`, and `SurfacePoolWayland.cpp` were read without a finding; finding 2 is in `NativeLayerWayland`.
- `gfx/ycbcr` beyond the diff; ANGLE's MSL and GLSL outputs and most of its `tree_ops`.
- `WebRenderAPI.cpp`'s lists of pending remote textures (only a recent diff).
