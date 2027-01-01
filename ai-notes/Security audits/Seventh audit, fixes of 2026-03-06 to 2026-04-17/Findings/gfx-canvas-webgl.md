# gfx-canvas-webgl (seventh audit)

Line numbers are those of /home/at/tmp/secaudit7-src.

## Findings

### 1. Copying a float or integer framebuffer to a LUMINANCE, ALPHA or LUMINANCE_ALPHA texture ends the process that runs WebGL: on Linux the whole browser

- **CONFIRMED** (reproduced with /home/at/tmp/secaudit7/ff on Mesa llvmpipe, both variants; the core dumps show `MOZ_CrashSequence` < `DoCopyTexOrSubImage` < `WebGLTexture::CopyTexImage` < `RecvDispatchCommands`).
- Who: [WEB], any page, no click. Severity: low to moderate (a controlled crash, no memory error), but it ends all windows where WebGL runs in the parent process. Linux with a core profile context (Mesa, NVIDIA), and macOS where native GL is used instead of ANGLE (`AllowMetalAngleWebGL` off or software only). With a GPU process, that process ends instead. Windows, Android and macOS with ANGLE aren't affected, because GLES contexts need no swizzle.
- Related fix: none of the group directly. Found while checking the upload code of 2027959 / 2022351; the first audit looked at the same class (`ScopedCopyTexImageSource`), for uninitialised memory.
- Where: dom/canvas/WebGLTextureUpload.cpp, constructor of `ScopedCopyTexImageSource`, lines 1475-1500:

      switch (srcFormat->componentType) {
        case webgl::ComponentType::NormUInt: ... break;
        case webgl::ComponentType::Float:
          if (webgl->IsExtensionEnabled(WebGLExtensionID::WEBGL_color_buffer_float)) ...
          if (webgl->IsExtensionEnabled(WebGLExtensionID::EXT_color_buffer_half_float)) ...
          MOZ_CRASH("GFX: Should be able to request CopyTexImage from Float.");
        default:
          MOZ_CRASH("GFX: Should be able to request CopyTexImage from this type.");

- Path: WebGL2 context; framebuffer with an RGBA8UI texture, or with RGBA16F after `getExtension('EXT_color_buffer_float')`; a texture made with `texImage2D(..., gl.LUMINANCE, ..., gl.LUMINANCE, gl.UNSIGNED_BYTE, null)`; `copyTexSubImage2D()`. `ClientWebGLContext::CopyTexImage` -> `WebGLTexture::CopyTexImage`: `ValidateCopyTexImageFormats` only looks at which channels exist (`DoChannelsMatchForCopyTexImage`: RGBA -> L is fine; `UnsizedFormat` is the same for RGBA8UI and RGBA8). `ValidateCopyDestUsage`, which compares component types, only runs for `copyTexImage2D`, not for the "sub" call. -> `DoCopyTexOrSubImage` -> `ScopedCopyTexImageSource` -> the destination has `textureSwizzleRGBA` because `AddLegacyFormats_LA8` found a core profile -> `MOZ_CRASH`. For WebGL2, `WEBGL_color_buffer_float` is never enabled (WebGL2's extension is `EXT_color_buffer_float`), so the float case crashes too unless the page has asked for `EXT_color_buffer_half_float`.
- Refutation tried: looked for a check in the client and in `BindCurFBForColorRead` (none); ran it.
- Upstream main has the same code.
- Minimal fix: in `ValidateCopyTexImageFormats` (called for both kinds of copy) return INVALID_OPERATION if exactly one of the two component types is an integer type or if the integer types differ (the rule of GLES 3.0 for CopyTexSubImage), and add `WebGLExtensionID::EXT_color_buffer_float` to the first `if` of the float case. Turn the two `MOZ_CRASH`es into an error as well, as they guard nothing.
- Reproducer: `cd /home/at/tmp/secaudit7/work/gfx-canvas-webgl; timeout 90 python3 -u t/copylum.py int` (or `float`); the page's sync call never returns, then `coredumpctl info` shows the stack. The prefs in t/h.py are only needed because llvmpipe is blocklisted.

### 2. WebGPU: unmap() and mapAsync() right after a mapAsync() end the process that runs WebGPU

- **CONFIRMED** (reproduced with /home/at/tmp/secaudit7/ff on lavapipe; the core dump shows `panic_fmt` < `wgpu_server_buffer_get_mapped_range` < `MappedRangeGuard::Create` < the `process_buffer_map` task).
- Who: [WEB], any page, no click. Where WebGPU is on: by default on Windows, on macOS on ARM, and everywhere in Nightly builds, this fork included; Mesa before 26.0.1 is blocklisted. It ends the GPU process, or the whole browser on Linux (`dom.webgpu.allow-in-parent`). Severity: low to moderate (Rust panic, no memory error, but any page can do it).
- Related fix: 30e739ff4faf (bug 1976766, "Stop assuming a buffer is still mapped in the GPU process") handled "the map is gone", not "the buffer is mapped again with another range". The group's 2025957 led to this file.
- Where: gfx/wgpu_bindings/src/server.rs, `wgpu_server_buffer_get_mapped_range`:

      BufferAccessError::DestroyedResource(_) | BufferAccessError::NotMapped => { ...null result... }
      _ => panic!("{error}"),

- Path: `b.mapAsync(READ, 0, 16); b.unmap(); b.mapAsync(READ, 8, 8)` in one task. `Buffer::Unmap` forgets the pending request and sends `BufferUnmap`, so the second `mapAsync` is accepted. All three messages come in one `RecvMessages`. `process_buffer_map` for the first: the buffer is idle, so wgpu-core maps it at once and the result goes into the oneshot channel; the task that calls `MapCallback` is only posted. `BufferUnmap` -> idle. Second map: active with the range 8..16. Then the first task runs: `WebGPUParent::MapCallback` -> `LockMappedRange(buffer, 0, 16)` -> `Buffer::get_mapped_range` in wgpu-core/src/resource.rs: `offset < range.start` -> `OutOfBoundsStartOffsetUnderrun` -> panic.
- Even when the first range lies within the second, `MapCallback` of the cancelled request reports success and sets `mMappedOffset`/`mMappedSize`/`mIsMapped` for the other request. I found no memory error from that (the sizes are checked again on each use).
- Upstream main has the same code.
- Minimal fix: return the null result for the other `BufferAccessError`s too (the callers already handle it as "Map aborted"). Better: also count map requests per buffer in `BufferMapData`, give the number to `MapRequest`, and let `MapCallback` answer a request that `BufferUnmap` has cancelled with an error.
- Reproducer: `cd /home/at/tmp/secaudit7/work/gfx-canvas-webgl/t; timeout 115 python3 -u wgpu.py map`; the browser exits with -11; `coredumpctl info` shows the stack.

### 3. WebGPU: reading back a canvas that needs more than maxBufferSize ends the process that runs WebGPU

- **CONFIRMED** (reproduced with /home/at/tmp/secaudit7/ff on lavapipe; stack: `panic_fmt` < `wgpu_server_device_create_buffer` < `WebGPUParent::GetFrontBufferSnapshot` < `RecvGetSnapshot`).
- Who: [WEB], any page, no click; same platforms and severity as finding 2. The path through `GetFrontBufferSnapshot` (drawImage, toDataURL, toBlob of the canvas) doesn't depend on shared textures; the one through `SwapChainPresent` needs a swap chain that is read back.
- Where: gfx/wgpu_bindings/src/server.rs, `wgpu_server_device_create_buffer`:

      if let Some(validation_error) = validation_error {
          panic!("{validation_error}");
      }

- Path: `requestDevice({requiredLimits: {maxTextureDimension2D: 16384}})` (a limit that the adapter offers; `maxBufferSize` stays at the default of 256 MiB), a canvas of 16384 x 4100, `configure()`, one render pass, `drawImage(canvas)`. `CreateSwapChain` only validates the texture descriptor (`device_validate_texture_descriptor`). `GetFrontBufferSnapshot` only checks that both sides are <= 32767. `mBufferSize` = 16384 * 4 * 4100 = 268697600 > 268435456 -> `create_buffer_inner` -> `CreateBufferError::MaxBufferSize` (a validation error) -> panic.
- Upstream main has the same code (since 81ee9d2ca84f, 2026-09-04).
- Minimal fix: treat a validation error like an out-of-memory error (`buffer_remove`, return false; both callers already handle false), or skip wgpu's limit for these internal buffers.
- Reproducer: `timeout 115 python3 -u wgpu.py bigcanvas:sync` in the same directory.

### 4. WebGPU on Linux: a failed submit leaves a semaphore that nobody signals on a canvas texture that is then shown

- **LIKELY** (read only; not verified: what the GL driver does when it waits for it, and that needs a real GPU with DMABUF).
- Who: [WEB], any page; Linux with WebGPU (on by default in Nightly builds) and DMABUF swap chains. Severity: low: the compositor of the whole browser waits for a semaphore that never comes, or its GL context is lost.
- Original fix: 2025957 (51af3f25799f) and its follow-ups 2069735 (74d2c26c85d6), 2079682 (6f306bab8445, 875508e7103b). They take the semaphore off the HAL queue and destroy it when the submit failed, but leave its fd in the texture.
- Where: dom/webgpu/SharedTextureDMABuf.cpp, `SharedTextureDMABuf::onBeforeQueueSubmit`: `mSemaphoreFd = new gfx::FileHandleWrapper(UniqueFileHandle(rawFd));`, called from `WebGPUParent::QueueSubmit` before `wgpu_server_queue_submit`.
- Path: the page draws into the canvas texture and submits: semaphore 1, `SetSubmissionIndex`. In the same frame it submits a second command buffer that uses the canvas texture and fails validation (for example it also uses a destroyed buffer). `CanvasContext::MaybeQueueSwapChainPresent` has put the texture's id in the list again, so `onBeforeQueueSubmit` makes semaphore 2 and overwrites `mSemaphoreFd`. `Queue::submit_inner` -> `Err((None, ...))` -> index 0; `enqueue_signal_semaphores_destruction` removes semaphore 2 from the queue, so it's never signalled. `SwapChainPresent`: `IsSubmitted()` is true from the first submit -> `PostSharedTexture` -> `ToSurfaceDescriptor` with the fd of semaphore 2 -> `RenderLinuxTextureHost::Lock` -> `DMABufSurface::MaybeSemaphoreWait` -> `glWaitSemaphoreEXT`. (When the first submit of a frame fails, `IsSubmitted()` is false and a dummy texture is shown, so that case is fine.)
- Upstream main: same (SharedTextureDMABuf.cpp unchanged there as far as I can see).
- Minimal fix: keep the new fd in a local member (`mPendingSemaphoreFd`) and move it to `mSemaphoreFd` in `SetSubmissionIndex`, which only runs after a successful submit; clear it otherwise.

### 5. Windows: a WebGL upload of a hardware-decoded AV1 frame whose matrix is "identity" ends the GPU process

- **LIKELY** (read only, needs Windows). Unverified link: whether Microsoft's AV1 decoder (MFT) accepts a 4:2:0 stream that says `matrix_coefficients = 0`. The AV1 standard forbids that combination; dav1d only refuses it in strict mode, and ffmpeg's D3D11VA code hands it to the driver.
- Who: [WEB], any page with a prepared video, no click. Windows with a GPU that decodes AV1 and the AV1 extension, where `media.ffvpx-hw.enabled` is off (the default of release builds; Nightly and Developer Edition use ffvpx first, whose `GetFrameColorSpace()` never gives Identity for NV12). Severity: low (`MOZ_CRASH`, no memory error).
- Related fix: 2025278 (descriptor types that reach `BlitSd`). Same function family, but a colour space and not a type.
- Where: gfx/gl/GLBlitHelperD3D.cpp, `GLBlitHelper::BlitDescriptor(const layers::SurfaceDescriptorD3D10&, ...)`, lines 327-341:

      switch (colorSpace) {
        case gfx::ColorSpace2::UNKNOWN:
        case gfx::ColorSpace2::SRGB:
        case gfx::ColorSpace2::DISPLAY_P3:
          MOZ_CRASH("Expected BT* colorspace");

- Path: sequence header with profile 0, matrix 0 and a transfer function other than sRGB -> `AOMDecoder::ReadSequenceHeaderInfo` accepts it as 4:2:0 -> `AV1ChangeMonitor::UpdateConfig`: `CicpToColorSpace(MC_IDENTITY)` = `YUVColorSpace::Identity` -> `WMFVideoMFTManager::mColorSpace` -> `D3D11DXVA2Manager::ConfigureForSize` -> `WrapTextureWithImage`/`CopyTextureToImage` with `ToColorSpace2(Identity)` = `ColorSpace2::SRGB` (gfx/2d/Types.h) on an NV12 or P010 texture -> `D3D11TextureData::SerializeSpecific` -> `texImage2D(video)` -> `TexUnpackSurface::TexOrSubImage` (remote decoder branch) -> `BlitSd` -> the crash. `AppleDecoderModule` refuses Identity for AV1 in hardware; `WMFDecoderModule` has no such check.
- Refutation tried: H.264, HEVC and VP9 can't get there, because `MediaChangeMonitor` replaces the container's or WebCodecs' value by the one from the bitstream, and their `ColorSpace()` functions never return Identity. Nothing between `ConfigureForSize` and the blit changes the value. The other users of the value take it: `GetSourceDXGIColorSpace` (both copies) treats it as BT709, and the matrices in gfxUtils have an identity entry, so DMABUF, IOSurface and DXGIYCbCr blits work.
- Upstream main has the same code.
- Minimal fix: for `SRGB` return `gfx::YUVColorSpace::Identity` (what `ToYUVColorSpace` does and what the matrix code supports), and return false for the other two.
- No reproducer.

## Weak leads

- WEAK: `RequestedFrameRefreshObserver::SetExtraction` (dom/html/HTMLCanvasElement.cpp): the extraction mode is shared by all captureStream listeners of a canvas and the last caller wins; a privileged or extension caller could switch the page's own stream to Unrestricted.
- WEAK: `HTMLCanvasElement`'s `CanElementCaptureStream()` returns `!!mWorkerRef`, which looks inverted (functional only).
- WEAK: WebGPU `CanvasContext::GetImageBuffer`/`GetInputStream` and `ClientWebGLContext::GetImageBuffer`/`GetInputStream` don't check `GetDataSurface()` for null (null crash of the tab at most).
- WEAK: wgpu-core `LifetimeTracker::handle_mapping`: map, unmap, submit work that uses the buffer, map again: when the first submit completes the buffer is mapped for the second request while the later submit still uses it (the page's own data).
- WEAK: the `VkImage`s of DMABuf swap chains are created with `COLOR_ATTACHMENT` usage only (gfx/wgpu_bindings/src/server.rs), although the page can configure other usages (breaks a Vulkan rule; effect not known).
- WEAK: `ReadbackPresentCallback` takes `mQueuedBufferIds.back()` and not its own buffer (no memory error found).
- WEAK: `Queue::Submit` calls `externalTexture->Source()->GetId()`; an external texture in the error state has no source (possible null crash of the tab).
- WEAK: `webgl.ignore-blocklist` sets ForceEnabled on a blocklisted GPU, and that also overrides "disabled without GPU process" from bug 2027455 (`gfxPlatform::InitWebGLConfig`), because `FeatureState::GetValue` looks at the user value before the environment value. Only with that user setting.
- WEAK: WebGPU `Queue::CopyExternalImageToTexture` has a `MOZ_CRASH` for an unexpected surface format (the tab only; I know no way to get such a format there).
- Simplification: `gfx.canvas.remote.allow-offscreen` seems to have no effect: `ImageBridgeChild` doesn't override `TextureForwarder::GetCanvasChild` (it returns null), so an OffscreenCanvas never gets a remote canvas, and the code for workers in gfx/layers/ipc/CanvasChild.cpp is dead. If someone connects it, `ReleaseOnMainThread` would hit its `NS_IsMainThread()` release assertion on a worker.
- Simplification: `ClientWebGLContext::mDeferJsWarnings` is only tested, never set, since the in-process path was removed.

## Bugs of the group

"Read" means that I read the fix and the code around it in the frozen tree, including later changes. Nothing in the table was tested in a browser, except where a finding says so.

| Bug | Fix | What it was | Result |
|---|---|---|---|
| 2022243 | 32fc2ed34ce5 | EGLImage and GL texture descriptors accepted from another process | complete, no variants found. Read `TextureHost::Create` and the OGL part; the WebGL uploads are covered by the fork's ca09e66f5b29 |
| 2022351 | 593c9f3ec94f (598e545f02c9 was reverted) | depth and total rows of a surface upload not checked | complete, no variants found. Read all of TexUnpackBlob.cpp |
| 2022554 | 7a057178644f | `gfxUtils::GetImageBuffer` copied without regard to the stride | complete, no variants found. Read the diff and the users in the canvas code |
| 2022610 | 16f94d98b0e1 | stride in ImageEncoder | complete, no variants found (also the sixth audit) |
| 2022615 | 417928974ce6, 5dca5dba2f2f, 3c8a895f84b0 (tests: 404e16c91534, 6abe16fb49aa) | no canvas randomization after transferControlToOffscreen | complete, no variants found. Followed every read path of 2D, WebGL, WebGPU, bitmaprenderer and placeholder canvases; captureStream is a weak lead |
| 2022676 | 84ec9c77ab95 | `IntSize` compared with `<` in `PlanarYCbCrData::From` | complete, no variants found. Searched gfx, dom/canvas, dom/media, image and widget for other such comparisons |
| 2023814 | 81d470997880 | size of a cloned ImageData against its array | complete, no variants found. Read all consumers and the ImageBitmap clone |
| 2023829 | 276372448d40 | invalid PACK_ALIGNMENT over IPC | complete, no variants found |
| 2025389 | 1d3dcb6d8143 | the same, in `ForUseWith` | complete, no variants found |
| 2024455 | d6ae9093801c | `CurrentState()` reference held over a flush | complete, no variants found. Read nearly all of CanvasRenderingContext2D.cpp for this class |
| 2024461 | 8d1377f09001 | the same | complete, no variants found |
| 2028275 | 964f8428dc82 | the same | complete, no variants found |
| 2029415 | 1fd9eab9d8e7 | the same | complete, no variants found |
| 2029436 | 217354400a89, 40c4f63db909 | the same | complete, no variants found |
| 2024474 | c4477cdf7b38 | NotLostData revived while it is destroyed | complete, no variants found |
| 2025278 | 97b349b24b1e, 749946b7b2b3 | WebGL uploads of unlisted descriptor types | the fix is complete together with the fork's ca09e66f5b29; variant: see 5 (same blit, unexpected colour space) |
| 2025387 | bed28cf1ffa0 | height used for the row width of a PBO snapshot | complete, no variants found |
| 2025394 | ca02140f3df0 | memory reporter on another thread | complete, no variants found. Superseded by 53fa8fe451d4 (bug 2087324) |
| 2025877 | a1948f353fcd | null dereference in `CommitFrameToCompositor` | complete, no variants found |
| 2025957 | 51af3f25799f | VkSemaphore freed while in use when a submit fails | variant: see 4; 2 and 3 were found in the same file |
| 2027173 | e51b9e99c91f | WebGPU `GetImageBuffer` ignored the result of the randomization | complete, no variants found |
| 2027277 | 4e964aea4cd0 | race of the EglDisplay map with terminate | complete, no variants found |
| 2027280 | 9e105c5ffa2c | raw pointers in `CanvasShutdownManager` | complete, no variants found (with 2086321) |
| 2027281 | 8db08a59c06d | more than 3 DMABUF planes | complete, no variants found. The WebGPU side checks as well |
| 2027455 | 89ea7e78909f | WebGL without a GPU process | not a vulnerability by itself; complete, weak lead on `webgl.ignore-blocklist` |
| 2027959 | 70c0420169cd | row count truncated to 32 bits in `ConvertIfNeeded` | complete, no variants found; 1 was found in the same file |
| 2028267 | a39dd5898cfe | map ended before the upload in `UploadSurface` | complete, no variants found |
| 2029429 | 30490bb17f94 | typed array data held over a GC in a warning | complete, no variants found |
| 2029906 | 8de66a179001 | wrapped Skia surface in `GetSkImageForSurface` | complete, no variants found |
| 2030320 | 2b20877d0072 | no keep-alive image for DXGIYCbCr and IOSurface | complete, no variants found |

Also checked without a finding: errors in WGSL next to characters of several bytes (`ShaderModuleCompilationMessage::new` in gfx/wgpu_bindings/src/server.rs slices the source at naga's offsets): `t/wgpu.py wgsl` compiles 900 such sources, 862 messages, no crash.

## Not examined

- bugs 2070629 (`GetZeroCopySurfaceFromDMABuf`) and 2094174 (`GetAndroidImageReaderSurfaceForCanvas`) beyond their callers, 2094308, 2073341, 2070441 and 2068213, which are later fixes in the area.
- gfx/wgpu_bindings/src/server.rs, lines 640-1000.
- Windows, macOS and Android code was only read; nothing of it ran.
