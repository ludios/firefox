# gfx-layers-webrender: variants of older upstream security fixes

Tree: /home/at/tmp/secvar2-src (3e6740940888). Everything by reading unless a finding says otherwise.

## 1. A content process can name any GpuProcessTextureId in a WebGL upload and read the texture back

- Rating: CONFIRMED by reading every link (not run: Windows only). `TexUnpackSurface::Validate` checks only sizes and formats; `HostWebGLContext::TexImage` only forwards.
- Severity guess: moderate to high. Cross-process (cross-site) information leak; needs a compromised content process, Windows with a GPU process and ANGLE.
- Original class: ids that a content process names without an owner check (2054707, 2078669, 2074205). The sibling `SurfaceDescriptorRemoteDecoder` is checked, with `VideoBridgeParent::LookupTexture(contentId, handle)`.
- Where: `gfx::GLBlitHelper::BlitDescriptor(const layers::SurfaceDescriptorD3D10&)`, gfx/gl/GLBlitHelperD3D.cpp:196; `GpuProcessD3D11TextureMap::GetSharedHandle`, gfx/layers/d3d11/GpuProcessD3D11TextureMap.cpp:76.
- Path: `WebGLParent::RecvTexImage` (dom/canvas/WebGLParent.cpp, `desc.sd` isn't checked; `ParamTraits<TexUnpackBlobDesc>::Read` just reads it) -> `HostWebGLContext::TexImage` -> `WebGLContext::TexImage` -> `WebGLTexture::TexImage` -> `TexUnpackBlob::Create` -> `TexUnpackSurface::TexOrSubImage` (`IsUploadableSdType(sd)`; `InitUploadableSdTypes` allows D3D10 and DXGIYCbCr with ANGLE) -> `BlitSdToFramebuffer` -> `BlitDescriptor` -> `textureMap->GetSharedHandle(gpuProcessTextureId.ref())` -> drawn into the attacker's texture -> readPixels.
- Ids are a sequential counter (`GpuProcessTextureId::GetNext`), so they can be enumerated. Registered: zero-copy NV12 video frames of every content process (`D3D11TextureData::CreateTextureClient`) and all textures that `D3D11TextureData::Create` makes in the GPU process on the compositor device.
- Refutation tried: PTexture constructors have an allowlist (`ContentCompositorBridgeParent::AllocPTextureParent`, `ImageBridgeParent::AllocPTextureParent`), WebGPU external textures only take Buffer and GPUVideo. WebGL has no such filter.
- Same pattern on Android: `AndroidImageReaderImageDescriptor` -> `GpuProcessAndroidImageReaderMap::LookupImageReader(sd.imageReaderId())` and `SurfaceTextureDescriptor` -> `GeckoSurfaceTexture::Lookup(sd.handle())` in gfx/gl/GLBlitHelper.cpp. Linux isn't affected (DMABuf carries the sender's own fds).
- Upstream too (since a315d0bc8fc9, bug 1640607).
- Fix: in `WebGLParent::RecvTexImage`, only accept from IPC the descriptor types that `ClientWebGLContext::TexImage` sends (SurfaceDescriptorBuffer with a Shmem, GPUVideo with RemoteDecoder, ExternalImage, CanvasSurface), else IPC_FAIL. `IsUploadableSdType` stays for descriptors that the host looked up itself.

## Weak leads

Crashes and hangs of the compositor that need a compromised content process (no memory error found; each by reading):

- `ResourceCache::render_as_image` (gfx/wr/webrender/src/resource_cache.rs): `image_templates.get_mut(image_key).unwrap()` panics if a stacking context names a snapshot key that was never added, and `unreachable!("Expected untiled image ...")` if the key belongs to a normal image that was drawn with another filter. The scene builder checks only the namespace. 408bead62f16 closed the neighbouring cases. Fix: skip the snapshot unless `is_snapshot_image(key)`. The page itself can't get there as far as I can see: keys are deleted together with the display list that used them, and captures go to an offscreen scene.
- The interning deltas of display lists: `DlBuilderMap::check_delta` and `DlStore::{insert, remove, uid, index}` (gfx/wr/webrender/src/dl_interner.rs) assert on a delta out of sequence, an occupied or empty slot, or an unknown handle; `insert` also resizes to any 32-bit slot number. Upstream's design ("that is always a bug, so it panics"). Handles always get the namespace of their own pipeline, so other processes' items can't be named.
- `RenderTextureHostSWGL::UpdatePlanes`: `MOZ_RELEASE_ASSERT(false, "Unhandled external image format")` for a `SurfaceDescriptorBuffer` whose `RGBDescriptor` has the format A8, A16, R8G8, R16G16 or R8G8B8A8. `SurfaceFormatToImageFormat` lets them pass. Software WebRender only.
- After `EraseLayerState`, `CompositorBridgeParent`/`ContentCompositorBridgeParent::AllocPWebRenderBridgeParent` hits `MOZ_RELEASE_ASSERT(GetLayerTreeStateUnderLock(layersId))`; `AllocPAPZParent` can create a state with a null `mParent`; `RecvNotifyChildRecreated` then fails the UI process's actor if content already created the state (2074205).
- DMABuf: the sender's fence fd is waited for with `LOCAL_EGL_FOREVER`, and a fourcc with more planes than there are fds dereferences a null fd.
- `VRManager::SubmitFrame`: null handle, `MOZ_RELEASE_ASSERT(false)` for unknown descriptors, and on macOS/Android ids are looked up without an owner. Needs a VR session.

Lifetimes and locks:

- `DispatchInputOnControllerThread` and `DispatchEventOnMainThread` (widget/nsIWidget.cpp) hold a raw `nsIWidget*` over two thread hops: use after free if the widget dies in between. Only where the controller thread isn't the main thread (Android). Missing link: a caller on Android outside of tests (`nsDOMWindowUtils`, synthesized events in `BrowserParent`). Fix: `nsCOMPtr`/`RefPtr` that is released on the main thread.
- `nsIWidget::MayStartSwipeForTouchInput` and `HandleTouchInputForSwipe` use `mAPZC->Bridge()` after the sync `ReceiveInputEvent`; `mAPZC` may be null after a crash of the GPU process (null dereference only; sibling of 2081560).
- `TextureClient::IsSharedWithCompositor()` and `SetAddedToCompositableClient` read `mActor` without the lock that 2076415, 2084555 and 2084816 rely on.
- `~RemoteTextureTxnScheduler` -> `UnregisterTxnScheduler` erases by key without comparing the value, so an old scheduler can remove its successor; `WaitForTxn` then doesn't wait (2078145; no memory problem).
- `MemoryTextureData` in the parent has no holder when the ImageBridge shuts down (2079301).

SWGL and the software compositor:

- `swgl_ext.h`, `blendYUV`, CompositeYUV path: `min(int(ceil(...)), n)` converts before the clamp, like 2076710. On x86 the overflow gives INT_MIN, which skips the fast path; a wrong positive value would need a scale of about 2^34 and planes that disagree. Robustness only.
- `SwCompositor`, rounded clips: `num_bands` is stored as i8, so a surface with more than 127 bands (window taller than about 8128 px) would hang.

Functional bugs seen on the way (in bounds, wrong pixels):

- `skip_staging_buffer` in gfx/wr/webrender/src/renderer/upload.rs passes the whole buffer and ignores `offset`, so tiles and partial updates of a raw image get the wrong pixels (`UploadMethod::Immediate` with batched uploads).
- `RenderDXGITextureHost::MapPlane` finds the UV plane with `mStride * GetSize(0).height` instead of the height of the texture.
- SWGL's `draw_quad_spans` computes `checkY` differently before the loop (`ceil` only for an anti-aliased bottom edge) and after stepping an edge (`ceil(min(l1.y, r1.y) - bottom.round)`), so the row that holds a bottom vertex is sometimes drawn against the comment (upstream, 2072568).

## Answers to the questions in the task

- Embed policy (2078669): complete, no hole found. The pref is `gfx.webrender.enforce-embed-policy` (`mirror: once`), and it is `true` in this tree. It is read in `CompositorBridgeParent::RefreshEmbedPolicies`, `WebRenderBridgeParent::SetDisplayList` and `DocumentHandle::new`; a pipeline without a policy may embed nothing.
- OTS (2077162): no Mozilla patch is lost. Unsanitized tables that still pass: BASE; `SVG ` if enabled; CBDT/CBLC if colour bitmaps are kept; variation tables only if `gfx.downloadable_fonts.validate_variation_tables` is off; GDEF/GPOS/GSUB depending on the OTL validation prefs. The compositor drops the shaping tables.
- Lost patches in other vendored code: compared every Mozilla commit since 2022 with the current files for Skia, HarfBuzz, Graphite, OTS and ANGLE (re-vendored in July by 2035541, now in third_party/angle). All security fixes are there, or upstream has its own version. Read by hand: Skia 1847628, 2045762, 2035880, 2088854; ANGLE 2034496, 2035879, 2034628 (`EmulatedIndexedStorage` and `TextureD3D`'s zero buffer no longer exist, the vertex counts are checked in `ComputeVertexBindingElementCount`), 2045770.
- Skia (2088854): the fix survived the update to m160. The non-convex walker `aaa_walk_edges` clamps each side only against one bound, but `blit_trapezoid_row` returns if `ul > ur` and replaces crossed lower ends by an intersection that lies within the clip, so `MaskAdditiveBlitter` stays inside its rows.
- The fork's commits: retained text (0fa4b30bb697, 0e50b0f70e6c, 380f4cdaab19, 3c654880d685) keeps handles only of runs that the last build used, a new frame at an old address starts with `mIsTextRetained = false`, and a stale handle could only draw the wrong text of the same process. Snapshot adoption (`TOpAdoptSnapshotImage`, `ResourceUpdate::AdoptSnapshotImage`) checks the sender's bridge, the namespace, the kind of image and that the new key is unused. Tiled images (fce4f674a714, c420f9dcc004), d28565fddf0d, 7fa01557a3f6, 035784d8d99e, 78d4da4e259b, 16a983cfc605, 737801c1c76a, 7192b5477879, d729629c1a08, a20e8f8999fc, 408bead62f16: read, no bug of these classes.

## Depth

Everything is by reading; nothing was run. Read completely or nearly so: WebRenderBridgeParent.cpp, TextureHost.cpp, the RenderTextureHost classes, DMABufSurface, RemoteTextureMap, swgl_ext.h, composite.h, sw_compositor.rs, resource_cache.rs, dl_interner.rs, SkScan_AAAPath.cpp. Only in part: blend.h (first half), rasterize.h (clip, AA and quad code), gfx/2d D3D11 code, APZ. Not read: third_party/rust/wpf-gpu-raster (same class as 2088854), the Vulkan and Metal validation inside wgpu-hal beyond the semaphore paths.

## All bugs

| Bug | About | Result |
|---|---|---|
| 2054707 | external surfaces named by blob images of other processes | complete; variant of the class: see 1 |
| 2058993 | declared size against the real size of D3D11 textures | complete, no variants found (one functional bug) |
| 2073689 | `VideoBridgeParent` registered before a reference was taken | complete, no variants found |
| 2074187 | the heap header of `ShmemSection`s | complete, no variants found |
| 2074205 | a second WebRender bridge or APZ actor for a layer tree | complete; weak leads (crashes) |
| 2076005 | negative buffer age prefs in APZ | not security; no sibling prefs |
| 2076356 | `NotifyChildCreated` for an unknown layer tree | complete, no variants found |
| 2076415 | `TextureClient` revived from a weak pointer; actor lock | complete; weak lead (`mActor` without the lock) |
| 2076710 | SWGL gradient span lengths | complete; weak lead (`blendYUV`) |
| 2076714 | SWGL textures used without being locked | complete, no variants found |
| 2077162 | OTS update | complete, no patch lost |
| 2077739 | SWGL texture blend fast paths that step outside the row | complete, no variants found |
| 2077760 | APZ test data at adoption | complete (code removed), no variants found |
| 2078145 | RemoteTextureMap lifetimes | complete; weak lead (unregistering by key) |
| 2078274 | copy helpers for images with more than 8 bits | complete, no variants found |
| 2078669 | embed policy of pipelines | complete, no variants found; pref is on |
| 2078982 | destroy commands and removed pipelines in offscreen transactions | complete, no variants found |
| 2079065 | tracker of canvas providers after the canvas manager is lost | complete, no variants found |
| 2079301 | holder of a Shmem released on the wrong thread | complete; weak lead |
| 2079311 | image that outlives its Shmem | complete, no variants found |
| 2079499 | YUV planes of mixed sampler kinds | complete, no variants found |
| 2079501 | image descriptor sizes and strides | complete, no variants found |
| 2079682 | WebGPU semaphores after a failed submission | complete, no variants found |
| 2081560 | APZ bridge used after it is gone | complete; weak leads in nsIWidget |
| 2081960 | snapshot that outlives its Shmem | complete, no variants found |
| 2082021 | Graphite: `codeRef` too narrow | complete, no variants found (sandboxed too) |
| 2082024 | HarfBuzz scalar cache | complete, fixed upstream in another way |
| 2082025 | HarfBuzz allocation failure | complete, no variants found |
| 2082140 | font reference counts | complete, no variants found |
| 2082181 | Graphite interpreter | complete, no variants found (sandboxed too) |
| 2083091 | upload strides | complete, no variants found (one functional bug) |
| 2084555 | borrowed `DrawTarget` not returned at destruction | complete, no variants found |
| 2084816 | `TextureChild` and `TextureClient::Destroy` across threads | complete, no variants found |
| 2084960 | follow-up of 2058993 | complete, no variants found |
| 2086296 | destroy commands in offscreen transactions | complete, no variants found |
| 2088688 | font descriptors that name files | complete on all platforms (Windows and macOS: known no. 120) |
| 2088854 | Skia analytic edges | complete, no variants found |
