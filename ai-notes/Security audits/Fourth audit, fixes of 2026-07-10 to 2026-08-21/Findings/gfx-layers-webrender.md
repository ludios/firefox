# gfx-layers-webrender (fourth audit)

Line numbers are for /home/at/tmp/secaudit4-src (prime 11a6f5f59bd1).

## 1. `SHMBufSurfaceYUV` keeps plane offsets in `int32_t`: on Wayland, a compromised content process can make the compositor process read up to 2 GiB before a texture's shared memory

- Rating: CONFIRMED by reading every link; not run (it needs a Wayland compositor and a content process that sends its own descriptor).
- Severity: low to medium. An out-of-bounds read in the parent process (the GPU process is off by default on Linux). The effect is a crash, or foreign memory drawn as chroma; I found no way for content to read it back. It needs a compromised content process and a limited configuration (see below).
- Class: bug 2028440 (f6cf28ce35c5: plane lengths and offsets computed in signed 32 bits). The variant's code is newer than that fix: bug 2084900 (c5b23792ba28), used by `RenderLinuxTextureHost` since e1da14d64fab.
- Where: `widget/gtk/BufferSurface.h:277` and `widget/gtk/SHMBufSurface.cpp`, `SHMBufSurfaceYUV::CreateImpl` and `SHMBufSurfaceYUV::MapPlane`:

```cpp
  int32_t mOffsets[BUFFER_SURFACE_PLANES] = {};
...
  mOffsets[1] = static_cast<uint8_t*>(
                    ImageDataSerializer::GetCbChannel(aBuffer, descriptor)) -
                aBuffer;
...
  uint8_t* buffer = static_cast<uint8_t*>(GetImageData());
  return buffer + mOffsets[aPlane];
```

  The offsets of a `YCbCrDescriptor` are `uint32_t`. One of 2^31 or more becomes negative here, so the plane is read from `buffer - 2 GiB` up to just below `buffer`.
- Why the validation lets it through: `ImageDataSerializer::ComputeYCbCrBufferSize` (`gfx/layers/ImageDataSerializer.cpp:104`) requires only that the planes are in order and that each end fits in `uint32_t`. `BufferTextureHost`'s creation then compares that end with the size of the shmem. The shmem can be that large: its size is a `uint64_t` over IPC, and `Platform::IsSafeToMap` checks the seals and that the file is large enough, but has no maximum. A sparse memfd of 2 to 4 GiB costs the sender nothing.
- Path: PTexture constructor (PImageBridge or PCompositorBridge) -> `TextureHost::Create` -> `CreateBackendIndependentTextureHost` -> `ShmemTextureHost` -> `BufferTextureHost::CreateRenderTexture` -> `RenderLinuxTextureHost(uint8_t*, const BufferDescriptor&)` -> `SHMBufSurface::Create` -> `SHMBufSurfaceYUV::CreateImpl`; then `RenderLinuxTextureHost::Lock` or `UploadToDMABufSurface` -> `CreateTextures` -> `SHMBufSurfaceYUV::UploadTexture` -> `MapPlane` -> `gl::UploadImageDataToTexture`, which reads `stride * height` bytes from the wrong address.
- Conditions: `gfxVars::UseWebRenderCompositor()` and `gfxVars::UseDMABufYUVDirectComposition()`, i.e. Wayland with the native compositor. `gfxPlatformGtk::InitHDRConfig` turns that off unless HDR or the GPU process is on. `gfx.color_management.hdr` is on by default in Nightly builds, but it also needs a compositor with HDR and fractional scaling and a driver with the right dmabuf formats. Elsewhere (`RenderBufferTextureHost`, `GetCbChannel`) the offsets stay unsigned and are right.
- Refutation: looked for a cap on the shmem size, on the descriptor offsets and on the plane count between IPC and `CreateImpl`; none. `MapPlane` checks only the plane index. There's no later check of the pointer.
- Upstream origin/main has the same lines.
- Fix: the smallest is to reject `crEnd.value() > INT32_MAX` in the second `ComputeYCbCrBufferSize` (no real video frame is that large; it also protects any other consumer that uses `int32_t`). Alternatively make `mOffsets` `uint32_t`; the dmabuf classes also store fd offsets there, so that touches more code.

## 2. Printing a page whose web font turns one character into more than 8192 glyphs crashes the parent process

- Rating: CONFIRMED (reproduced on the optimized and the debug build).
- Severity: low. It is a write to address 0 in the parent process, so the whole browser goes down, but nothing else: the index is always 0 on this path. No compromised process is needed, but the user has to print or save as PDF (a page can only open the dialog).
- Original fix: none in this group. The code came with the replacement of Cairo's PDF code by SkPDF (bug 2055405 part 4, 685913c15905), which is what replaced the code of bugs 2045711, 2053327, 2053599, 2054626 and 2054627.
- Where: `gfx/2d/DrawTargetSkia.cpp`, `DrawTargetSkia::DrawGlyphs` (about 1346-1392):

```cpp
      while (offset + batchSize < aBuffer.mNumGlyphs && batchSize > 1 &&
             clusters[batchSize] == clusters[batchSize - 1]) {
        --batchSize;
      }
...
      textSize = maxByte - minByte;
...
    auto runBuffer = haveClusters
                         ? builder.allocRunTextPos(font, batchSize, textSize)
...
        runBuffer.clusters[i] = aBuffer.mClusters[offset] - minByte;
```

  If more than 8192 glyphs in a row have the same cluster, the loop goes down to `batchSize == 1`, the next glyph still has the same cluster, and so `textSize` is 0. `SkTextBlobBuilder::allocRunTextPos` with a text size of 0 makes a run that isn't "extended", and `SkTextBlobPriv.h` returns null for its `clusterBuffer()`. `runBuffer.clusters[0] = 0` then writes to null.
- Path: web font with a GSUB MultipleSubst (type 2) that maps one character to N glyphs (accepted by OTS and HarfBuzz) -> `gfxFont::DrawGlyphs` calls `SetNextCluster` with the same offset for all of them -> `RecordedFillGlyphs` in the content process -> `PRemotePrintJob` -> `RemotePrintJobParent::PrintPage` -> `PrintTranslator::TranslateRecording` -> `RecordedDrawGlyphs::PlayEvent` -> `DrawTargetSkia::FillGlyphs` -> `DrawGlyphs` in the parent.
- Runs (scripts in /home/at/tmp/secaudit4/work/gfx-layers-webrender/, `mkfont.py` makes the font from DejaVuSans, `t3.py` prints through WebDriver:Print): 8000 glyphs: a PDF, browser alive. 9000 glyphs: main process exits with SIGSEGV. The debug build gives the stack above.
- Refutation: combining marks (one base and 10000 marks) don't do it, since each mark has its own cluster. The clusters of a recording are validated (`RecordedEventImpl.h`: monotone and below the text length), but equal ones are allowed. `textSize == 0` implies `batchSize == 1`, so `i` is always 0 and this is never more than a null write.
- Upstream origin/main (e98bc733c15b) has it too. Windows records with the same flag (`PrintTargetWindows.cpp:37`), but I didn't check what replays it there.
- Fix: decide per batch, i.e. `const bool useText = haveClusters && textSize > 0;` and use it in the three places. Better: when the loop reaches 1, go back to the full batch and draw it without text; that also removes a scan of 8192 entries per glyph.

## 3. A child can make APZ (and WebRender) walk the same child frame any number of times (bug 2059190 was backed out and never relanded)

- Rating: CONFIRMED. That repeated references are accepted and walked once each was run (with honest content); the denial of service was only read.
- Severity: low. Denial of service of the parent or GPU process by a compromised content process. I looked for memory unsafety and found none.
- Original: bug 2059190, 03666146cce8, backed out by 167d26cbe19a. It rejected scroll data that references the same child layers id twice.
- What goes wrong: `APZCTreeManager::UpdateHitTestingTree` (`gfx/layers/apz/src/APZCTreeManager.cpp:450`) goes into the scroll data of the referent for each reference (`WebRenderScrollDataWrapper::GetLastChild` -> `mUpdater->GetScrollData(referent)`). A process that references its child frame N times, whose own process does the same, and so on, gets N^depth nodes, built on the updater thread with `mTreeLock` held.
- Why not worse: `mApzcMap` has one APZC per (layers id, scroll id). Later visits make non-primary `HitTestingTreeNode`s, and only primary ones set the APZC's parent, so there's no cycle and no dangling pointer. Transforms come from the first instance; animation infos are duplicated.
- Do other checks cover it: no. `WebRenderBridgeParent::SanitizeScrollData` -> `ClearUnconfirmedReferentIds` (bug 2059195) drops referents that the sender doesn't embed, so there are no cycles and no foreign ids, but it doesn't look at how often one occurs. WebRender's scene builder (`gfx/wr/webrender/src/scene_building.rs`, `build_all`/`push_iframe`) skips a pipeline that is already on its stack and applies the embed policy, but it also builds the same iframe pipeline as often as it is referenced, so a check in APZ alone doesn't close the denial of service.
- Why the reftests failed: in paged mode an honest process does this. `nsDisplayRemote` is made once per page, so `layout/reftests/bugs/1743533-1.html` (an out-of-process iframe that is 1000vh high) references the same layers id on each page, and the fix hit its `MOZ_ASSERT(false, "Content sent malformed scroll data...")`. A real print preview of a cross-site iframe that spans pages does the same.
- Run: `t1.py` on the debug build with fission and `MOZ_LOG=apz.manager:5`: the tree dump has the same subtree (`l=0x2800000000` in `l=0x2700000000`) once for each of 11 pages, with the same APZC pointer, and no assertion failed.
- Fix that keeps the reftests: don't reject. In `ClearUnconfirmedReferentIds`, keep the first reference to an id and call `ClearReferentId()` on later ones (a hash set of ids seen). The first is the one that owns the primary node today. This changes hit testing in APZ only for the later pages of a print preview, which can't scroll separately anyway (not tested). For WebRender, cap the number of iframe pipeline builds per scene rather than forbid repeats.
- Upstream origin/main has the same state.

## Weak leads (none traced to an effect)

- WEAK `dom/webgpu` on Linux (remainder of bug 2059002): the VkImage of a swap chain is created with only `COLOR_ATTACHMENT` usage and without `MUTABLE_FORMAT`, while the page's usages and srgb `viewFormats` are accepted; Vulkan valid-usage errors whose effect depends on the driver. (Swap-chain textures imported with `cleared = true` are an older weak lead; still so.)
- WEAK `create_texture_with_imported_d3d11_resource` (`gfx/wgpu_bindings/src/server.rs`) doesn't compare the opened resource's description with the declared size and format; only a compromised decoder process could use it.
- WEAK `WebGPUParent::RecvCreateExternalTextureSource` doesn't check `gfxVars::AllowWebGPUExternalTexture()`; no effect seen.
- WEAK `copyFTBitmap` (`gfx/skia/skia/src/ports/SkFontHost_FreeType_common.cpp`) writes nothing for GRAY2 and GRAY4 bitmaps, so uninitialized glyph memory would be drawn; needs an installed font with 2 or 4 bit strikes (web fonts lose these tables, and none of about 1655 installed fonts here has them). Clearing the image in the else branch would close it.
- WEAK `NativeLayerRootRemoteWaylandParent::HandleChangedSurface` -> `SHMBufSurfaceRGBA::Create(SurfaceDescriptorSHMSurface)` doesn't compare the size with the handle; GPU process to parent only, and the effect is a Wayland protocol error.

Not security, but bugs:

- `CanvasTranslator::RecvSnapshotExternalCanvas` returns IPC_FAIL if the WebGL context was lost between flush and request.
- `CrossProcessPaint::QueuePaint(CanonicalBrowsingContext*)` returns without decrementing `mPendingFragments` if the clone promise is rejected, so that print never finishes.
- `SHMBufSurfaceYUV::CreateImpl` treats 12 and 16 bit buffers as 8 bit (only a `MOZ_ASSERT`): wrong colours, no wrong reads.

Looked real, but isn't reachable: `CanvasDataShmemHolder::Destroy` (`gfx/layers/ipc/CanvasChild.cpp`) uses a raw `WorkerPrivate*` after it unlocks, and `SourceSurfaceCanvasRecording::ReleaseOnMainThread` has a release assertion for the main thread. Canvases in workers use `ImageBridgeChild` as their allocator, which doesn't override `TextureForwarder::GetCanvasChild()` (it returns null), so they never get a recorded texture. If somebody adds that override, both become real.

## Every bug in the group

Depth: for each bug I read the fix and the code around it in the current tree, unless the last column says otherwise. "Complete, no variants found" is by reading.

| Bug | What it was | Result |
|---|---|---|
| 2028440 | `NVImage` buffer lengths beyond integer limits | variant: see 1 (the fix itself is complete) |
| 2045711 | Cairo TrueType subsetting, size check | complete, no variants found: gfx/cairo was removed by bug 2101641; the SkPDF code that replaced it has finding 2 |
| 2045762 | Skia: blit of 1-bit masks, and which glyph bitmaps are copied | complete, no variants found (weak lead `copyFTBitmap`) |
| 2045777 | pixman: overflow when rounding in the rotation fast path | complete, no variants found: libpixman was removed with gfx/cairo |
| 2045796 | pixman: overflow when rounding trapezoid edges | as 2045777 |
| 2053327 | Cairo Windows printing: unchecked allocations for gradients | as 2045711 (not checked: how Windows prints now) |
| 2053599 | Cairo TrueType subsetting: glyph index bounds | as 2045711 |
| 2053607 | SWGL: planes of a YUV image with different formats | complete, no variants found (read only the diff; earlier audits read the SWGL headers) |
| 2054626 | Cairo CFF subsetting: end of a charstring | as 2045711 |
| 2054627 | Cairo Type 1 subsetting: skipping tokens | as 2045711 |
| 2054652 | resource namespaces not checked when display lists are built | complete, no variants found |
| 2054673 | compositor animation ids of other processes | complete, no variants found |
| 2054691 | dependencies of cross-process paints not validated | complete, no variants found |
| 2055704 | WebGPU device descriptor not validated before the Vulkan device is made | complete, no variants found |
| 2056558 | pipeline ids of other processes in parent commands | complete, no variants found |
| 2057101 | declared format against the format of a D3D11 texture | complete, no variants found (`DXGIYCbCr` host only skimmed) |
| 2059002 | WebGPU canvas with an invalid configuration | complete, no variants found (weak lead on Linux) |
| 2059019 | raw shared handle used after its owner could close it | complete, no variants found |
| 2059190 | the same child layers id referenced twice | variant: see 3 (the fix was backed out, so the original is open) |
| 2059191 | APZ messages accepted from other than the root layer tree | complete, no variants found |
| 2059192 | the same, for more APZ messages | complete, no variants found |
| 2060039 | remote printing kept a BrowsingContext instead of a WindowContext | complete, no variants found |
| 2060047 | WebGPU actor made although the pref is off | complete, no variants found |
| 2060245 | WebGL actor used after a nested sync call | complete, no variants found |
| 2060357 | cached surface of an image used from two threads | complete, no variants found |
| 2061325 | one lock flag for two ways to lock an SWGL texture | complete, no variants found |
| 2061532 | external textures read before the GPU was done with them | not examined, because the class was removed by bug 2077889 (63f1a659b30d) |

## Also read, nothing found

- `SkPDFFont.cpp`, `SkPDFSubsetFont.cpp`, the FreeType typeface in `SkFontHost_cairo.cpp`, `CanvasDrawEventRecorder.cpp`, `WebGLChild.cpp`, `TextureHostWrapperD3D11.cpp`.
- The fork's commits that are newer than the last audit, or that touch these classes: 312b3b75d51a (freed tile textures are kept for 5 s), 5a76f0686ff4 (staging uploads), fce4f674a714 and c420f9dcc004 (limits for tiled images), 737801c1c76a, a468c8874905 (external image ids; the shared surface ids can't collide with them, since their namespace is never 0 and they have to increase), d729629c1a08, 408bead62f16, a20e8f8999fc, 7192b5477879, 03f89def7c8e, 54325927eb9e (the sibling bounds and lookups in `RecordedEventImpl.h` are right). Retained text (0fa4b30bb697, 3c654880d685, 0e50b0f70e6c, 380f4cdaab19): read only the diffs; the audit of 2026-12-26 read it.

## Not examined

- `SkPDFTag`, `SkPDFGradientShader`, `SkPDFBitmap`, and what replays recordings when printing on Windows.
- AHardwareBuffer and IOSurface texture hosts, and the SWGL headers: earlier audits covered them, and I didn't reread them.
- Nothing for Windows, macOS, Android or Wayland was run, only read. WebGL isn't available in the headless browsers here, so accelerated canvases weren't run either.
