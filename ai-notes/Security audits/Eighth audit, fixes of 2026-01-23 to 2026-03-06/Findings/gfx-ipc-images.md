# gfx-ipc-images

Group: pictures, surfaces and display data that a content process sends to the GPU or parent process. 17 fixes of 2026-01-29 to 2026-03-05.

Everything here is by reading `/home/at/tmp/secaudit8-src` (3f28fee8843e). Nothing was run: no candidate survived long enough to need a reproducer, and the ASan and debug builds weren't ready.

## Findings

None. No fix in the group is incomplete in a way that I could trace to a memory error, and I found no sibling with the same mistake. All 17 fixes are still present; some were rewritten since, mostly by the fork's own commits (adcf501658be, 10a98c789d5a, 77086d9387b9, 3fd842dddc5c, db3a79c2498e, 0b736da2233c, 87471ffdacad, 68724c06e9fd, 3c40461eb272).

2018113 landed in two parts. The second (629a8193cb25, "validate more stuff in ComputeYCbCrBufferSize") is in none of the group files. It put the checks of the display rectangle and of the chroma size into the shared function, which is why the separate fixes of 2015268, 2016370, 2018103 and 2018126 now hold for every caller and not only for the one that each was written for.

## Weak leads

- [CP] Animations over PWebRenderBridge whose fields contradict each other (the type of a value and the property, missing `transformData` or `motionPathData`, two groups for one property, an id whose `AnimatedValue` changes type, a property that isn't known) end in release assertions, Rust panics or null dereferences in `AnimationHelper::ExtractAnimations`, `AnimationHelper::SampleAnimationForEachNode` and `CompositorAnimationStorage::StoreAnimatedValue`. Crash of the GPU process (the parent where there is none), no memory corruption found.
- [CP] `dom/webgpu/ExternalTexture.cpp`, `CreateFromBufferDesc`: a `MemoryOrShmem` that is a `uintptr_t` makes `get_Shmem()` fail its release assertion. Crash only. WebGPU is another agent's area; not compared with its list.
- [CP] A content process can shrink the file behind a shared memory handle after it has sent it (no seals), so that a read in the receiver gives SIGBUS. Crash only, and general to shared memory; the earlier audits noted it for audioipc2 only.
- `Factory::CreateWrappingDataSourceSurface` doesn't compare the stride with the width. Every caller in this area checks first.

Already known, so not counted: the release assertion "Unhandled external image format" in `RenderTextureHostSWGL::UpdatePlanes` (second audit); ids of AHardwareBuffers that can be guessed.

## Ordinary bugs

1. `gfx/layers/ImageDataSerializer.cpp`, `DataSourceSurfaceFromYCbCrDescriptor` (341) doesn't copy `aDescriptor.colorRange()` into `ycbcrData.mColorRange`, whose default is LIMITED (`ImageContainer.h:728`). Full-range video is then converted as limited range: wrong contrast. Reached by `CanvasTranslator::LookupSourceSurfaceFromSurfaceDescriptor` (`RemoteDecoderVideoType::Buffer`) -> `MaybeRecycleDataSurfaceForSurfaceDescriptor` -> `BufferTextureHost::GetAsSurface`, so by `drawImage(video)` on a remote canvas with software decoding. Every link read; not run. Upstream too. Fix: `ycbcrData.mColorRange = aDescriptor.colorRange();`. `ConvertAndScaleFromYCbCrDescriptor` has the same omission, but no callers: delete it.
2. `gfx/layers/wr/AsyncImagePipelineManager.cpp`, `UpdateImageKeys`: `canUpdate` compares type, size, format and depth of the old and new texture, but not `GetYUVColorSpace()` or `GetColorRange()`. Both are in the display item (for example `DMABUFTextureHostOGL::PushDisplayItems`), which isn't rebuilt when `canUpdate` holds. So a video that changes only its colour space or range between two frames keeps the old conversion until something else rebuilds the display list. By reading; not run. Upstream too. Fix: compare those two as well.
3. `widget/gtk/nsImageToPixbuf.cpp`, `SourceSurfaceToPixbuf`: the BGRA path uses the result of `GetDataSurface()` without a null check. Upstream too.
4. `DataSourceSurfaceFromYCbCrDescriptor` returns without `Unmap()` if `!aBuffer` or if the conversion fails. Harmless for the surface type in use.
5. `dom/media/webcodecs/VideoFrame.cpp:331` and `334`: `mCbSkip = 0` twice; the second should be `mCrSkip`. No effect, since 0 is the default.
6. `dom/media/platforms/wmf/WMFMediaDataEncoder.cpp`, `ConvertToNV12InputSample`: with an odd width the chroma stride (`width`) is one byte smaller than a chroma row, and `ConvertToYUV420` refuses it. So encoding an odd width through this path fails cleanly instead of working. Not run (Windows); the encoders may refuse odd widths before that.

## Which field combinations each consumer relies on

| Consumer | Relies on | Who checks |
|---|---|---|
| `ImageDataSerializer::ComputeYCbCrBufferSize` with offsets | display not empty, not negative and inside `ySize`; strides at least width * bytes for the depth; `ChromaSize(ySize, subsampling)` inside `cbCrSize`; planes in order; end at most INT32_MAX | itself; called by all five below |
| `RemoteImageHolder::DeserializeImage` | the above, and size at most the shmem; for RGB a size and stride that aren't Nothing | itself |
| `CreateBackendIndependentTextureHost` -> `BufferTextureHost`, `RenderBufferTextureHost` | the same | TextureHost.cpp 295 to 310 |
| `BufferTextureData::CreateForYCbCr`, `PlanarYCbCrImage::BuildSurfaceDescriptorBuffer`, `SharedPlanarYCbCrImage` (producers) | the same | the shared function; monochrome data with stride 0 is refused |
| `PlanarYCbCrData::From(SurfaceDescriptorBuffer)` | plane sizes against the display rectangle; width in samples, not bytes | enough: the only user, `GLBlitHelper::BlitPlanarYCbCr`, uploads stride * height bytes as 8 bit |
| `RecyclingPlanarYCbCrImage::CopyData`, `MappedYCbCrChannelData::CopyInto` | stride and skip against the width in bytes | the data was validated as above |
| `gfx::ConvertYCbCrToRGB32`, scaled, RGB565 and 8-bit variants | picture origin and strides not negative; picture inside the planes; alpha plane as large as Y | the function (2011062) and the callers |
| `ConvertToYUV420`, `ConvertToRGBA` (encoders, WebRTC, VideoFrame) | the destination strides hold a row; the source surface covers the image; 8-bit named layouts only | the functions; encoders allocate from the same `mConfig.mSize` and refuse a change of it |
| SWGL `UpdatePlanes` | stride, buffer size, alignment, number of planes | the fork's checks |
| WebRender upload (`device/upload.rs`, `renderer/upload.rs`) | stride at least the row, size at most the buffer | assertions that stay in release builds |
| `RenderDXGITextureHost`, `RenderDXGIYCbCrTextureHost`, `DXGITextureHostD3D11::GetAsSurface` | declared size and format equal to the real texture's | checked against `GetDesc()` |
| Wayland `SHMBufSurface`, `RenderLinuxTextureHost` | size, stride, format against the pool | checked |
| `SourceSurfaceSharedDataWrapper`, `SharedSurfacesParent::Add` | stride and size against the mapping; BGRA or BGRX only | `Init` |
| `WebRenderBridgeParent`: `UpdateResources`, `AddSharedExternalImage`, `UpdateSharedExternalImage`, `PushExternalImageForTexture` | format, size, number of planes, owner | checked |
| `RecvGetSnapshot` and every `MaybeReadback` | RGB, 4 bytes per pixel, buffer = width * height * 4 | `RecvGetSnapshot` |
| `CanvasTranslator` data surfaces and shmems | size of the surface against the shmem; no reference into `mDataSurfaceShmems` across a clear | checked |
| Drag image (`RecvInvokeDragSession`) | stride and size against the BigBuffer; image size equal to the drag rectangle | the same rectangle is used for both, on all platforms |
| `nsImageToPixbuf`, Windows, macOS and Android drag and cursor code | 4 bytes per pixel | other formats are drawn into a BGRA surface first |
| `IPCImage` users (cursor, clipboard, notification icon, media session, find bar) | stride * height against the BigBuffer | `BigBufferToDataSurface`; nobody assumes 4 bytes per pixel of the raw surface |
| `AnimationHelper` | at least one animation and one segment; an id of the sender | caller and function; for the rest see the first weak lead |

Formats: NV12 and P010 exist only as D3D11, DMABuf and IOSurface textures; no buffer descriptor can name them, since their `BytesPerPixel` is refused. 10, 12 and 16 bit planar data is covered by the stride check in bytes. 4:0:0 doesn't get through: `DAV1DDecoder` refuses it, and nsAVIFDecoder uses it only inside the process. `YCbCrDescriptor` has no alpha plane.

## Bugs

"Diff" = the fix read; "consumers" = the code around it, its callers and its siblings read as well.

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 2011062 | negative origin or stride in `ConvertYCbCrToRGB32` | complete, no variants found | consumers |
| 2011063 | snapshot into a descriptor that isn't RGB or has other than 4 bytes per pixel | complete, no variants found | consumers, all readback implementations |
| 2013744 | fd leak in `AndroidHardwareBuffer::DeserializeFromFileDescriptor` | complete, no variants found | consumers; Android, not run |
| 2014857 | `RemoteImageHolder` accepted a size of 0 | complete, no variants found | consumers |
| 2015268 | display rectangle against the plane sizes in `CreateBackendIndependentTextureHost` | complete, no variants found | consumers; its tests were reverted twice and landed in May |
| 2015291 | `nsImageToPixbuf` read 4 bytes per pixel of an A8 drag image | complete, no variants found (reverted once, relanded) | consumers on all platforms |
| 2016370 | display rectangle against the Y plane in `RemoteImageHolder` | complete, no variants found | consumers |
| 2016609 | assertion in `NVImage::GetAsSourceSurface` removed | not security | diff and callers |
| 2017108 | use after free of a data surface's shmem in `CanvasTranslator` | complete, no variants found | CanvasTranslator.cpp read completely |
| 2017303 | plane sizes against the display rectangle in `PlanarYCbCrData::From` | complete, no variants found | consumers |
| 2017521 | animation without segments | complete; weak lead 1 (crashes only) | AnimationHelper.cpp, CompositorAnimationStorage.cpp, OMTASampler.cpp |
| 2018090 | stride and size of the drag image | complete, no variants found | consumers, other IPCImage users |
| 2018103 | stride against the width in bytes for the depth | complete, no variants found | consumers |
| 2018113 | stride and size in `SourceSurfaceSharedDataWrapper`; second landing 629a8193cb25 | complete, no variants found | consumers |
| 2018126 | chroma size against `cbCrSize` in `RemoteImageHolder` | complete, no variants found | consumers |
| 2019062 | overflow of the size in `NativeLayerRootRemoteMacParent::RecvRequestReadback` | complete, no variants found (Wayland sibling checks too; automation only) | diff and siblings; macOS, not run |
| 2020091 | return values of the size functions weren't checked for 0 | complete, no variants found | all callers of `GetRGBStride` and `ComputeRGBBufferSize` in gfx, dom/media and dom/canvas |

## Not examined

- `RemoteTextureMap.cpp`, blob images, the recorded 2D events in `RecordedEventImpl.h`: earlier audits read them; I didn't repeat it. `GPUVideoTextureHost` read only in part.
- `RenderAndroid*` texture hosts beyond hardware buffers, `SharedRGBImage`, MacIOSurface code beyond the checks added by the fork.
- The encoders' platform code beyond the conversion of the input picture (the media agents' area).
- The attachments of the bugs. Of the longer bug reports I read the description and the discussion, not all of the pasted logs.
