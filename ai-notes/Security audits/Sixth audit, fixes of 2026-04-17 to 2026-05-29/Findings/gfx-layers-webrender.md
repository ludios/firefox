# Sixth audit: gfx-layers-webrender

28 commits, 25 bugs. All of this is by reading the code in `/home/at/tmp/secaudit6-src`; no browser, shell or test was run, and there are no reproducers. Upstream means `origin/main` at 249bbe33a9a0. Every file named under "Weak leads" except `widget/gtk/nsWindow.cpp` is identical there, and that one differs only in mouse button code, so all the leads are upstream's too.

## Findings

None. Every fix of the group is present in today's code, or replaced by a rewrite that is also right, and no sibling with a traced path to a memory-safety bug or a cross-process read was found.

## Weak leads

Printing and accessibility (code newer than the group):

- [CP, main process, accessibility active, `accessibility.tagged_pdf_output.enabled`, which is on by default] `PdfStructTreeBuilder::BuildStructSubtree` (accessible/pdf/PdfStructTreeBuilder.cpp) calls `aAcc->TagName()->ToString(tagName)` for the roles MATHML_EMPTY_GROUP, MATHML_ROW and MATHML_TEXT. `RemoteAccessible::TagName()` returns null if the child never sent `CacheKey::TagName`; honest children always send it for elements. Null dereference in the main process when such a page is printed. Fix: a null check that leaves the type string empty.
- [main process] `RemotePrintJobParent::RecvInitializePrint` (layout/printing/ipc/RemotePrintJobParent.cpp) waits for `PdfStructTreeBuilder`'s ready promise. If the actor is destroyed in the meantime, `InitializePrint` still runs: it begins a document that nobody ends and sets `mIsDoingPrinting` after `ActorDestroy` cleared it. No memory-safety effect found (`Send__delete__` on a dead actor fails cleanly). Fix: return from the lambda if `!self->CanSend()`.
- [CP] `PdfStructTreeBuilder` decrements `mPendingOopIframes` with only a `MOZ_ASSERT`, so a repeated `Printing` message wraps it and the print job never starts; a repeated `Printing` from a top document appends a second builder, and `Done` removes only one.

Linux:

- [CP, compositor process] A content process can put an fd of its own in `SurfaceDescriptorDMABuf.semaphoreFd` with `semaphoreFdIsSyncFd = false`. `DMABufSurfaceRGBA/YUV::ImportSurfaceDescriptor` accept it, and `RenderLinuxTextureHost::Lock` -> `DMABufSurface::MaybeSemaphoreWait` gives it to `glImportSemaphoreFdEXT` as an opaque fd and waits for it on the GPU. What a driver does with an fd that isn't a semaphore is up to the driver, and one that is never signalled can stall the GPU (like the known `LOCAL_EGL_FOREVER` wait for `fence`). The only senders I found are WebGPU, which runs in the compositor's process, and the FFmpeg Vulkan decoder, which runs only in the RDD and GPU processes ("Platform decoder works in RDD/GPU process only" in FFmpegVideoDecoder.cpp). So rejecting a descriptor from content that has this field is a cheap hardening.
- [CP, Wayland with the native compositor] `DMABufSurface::CreateWlBuffer` passes the child's size, strides, offsets, modifier and fds to `zwp_linux_buffer_params_v1_create_immed`. `SupportsDirectComposition` checks only the format and a minimal size. A compositor may answer bad parameters with a fatal protocol error, which ends the whole browser. Same class as the SHM lead of audit 4, but from content.
- [Linux] `AutoLayerManagerSetup` (gtk/nsWindow.cpp, `OnExposeEvent`) keeps a raw `FallbackRenderer*` over `listener->PaintWindow(this)`; the Windows equivalent was the crash of bug 1806249. No way from a page known.

Windows:

- [WEB, WMF media engine] `RenderDcompSurfaceTextureHost` (gfx/webrender_bindings/RenderDcompSurfaceTextureHost.h) keeps a raw `HANDLE` that belongs to `DcompSurfaceHandleHost` (UniqueFileHandle, compositor thread) and opens it lazily on the renderer thread. Same class as bug 2059019 (57b28210267e), which moved three other users to FileHandleWrapper but not this one. DirectComposition checks the type of the handle, so the worst case is a wrong or failed surface.
- [WEB?] `DCSurfaceDCompositionTextureOverlay::AttachExternalImage` (DCLayerTree.cpp) accepts any texture and `Present()` uses `AsRenderDXGITextureHost()` without a null check; `DCSurfaceVideo` and `DCSurfaceHandle` check. Needs WebRender to reuse an external surface id for a texture of another type, which I didn't show. GPU process null dereference at worst.

Fonts:

- [CP or installed font] FreeType's new VARC loader (modules/freetype2/src/truetype/ttvarc.c) limits the depth of components and conditions to 16 but not the total work, so a small font can take exponential time. OTS drops `VARC` from web fonts, so this needs an installed font, or a raw font from a compromised content process to the process that runs WebRender or to the printing parent.

## Every bug of the group

"Read" says how deep: F = the fixed files as they are now, whole or nearly so; P = the functions around the fix and the siblings named; D = mostly the diff and its presence today.

| Bug | What it was | Result | Read |
| --- | --- | --- | --- |
| 1806249 | raw WebRenderBridgeChild over a paint in nsWindowGfx (Windows) | complete (027ab50d0cb0; part 1, 8274f57990a4, was reverted by 765f5f3149bc), no variants found; weak lead GTK | P |
| 2023443 | ids in the compositor not tied to the sending process | complete, no variants found. Namespaces come from one 32-bit counter in the parent that isn't reset when the GPU process restarts; PCanvasManager looks actors up by content id. RemoteTextureMap, PWebGPU and APZ not read again | F |
| 2024851 | ANGLE: overflow in the draw path of Renderer11 | complete, no variants found | F |
| 2027883 | cairo: PDF image size overflow | complete; cairo is gone (bug 2101641), no sibling in SkPDF's image code | P |
| 2029325 | cairo: negative subroutine index; OTS update | complete; cairo gone, OTS vendored again since with the local patches kept | P |
| 2029463 | cairo: CFF string id not checked | complete; cairo gone. SkPDF subsets with HarfBuzz, which I didn't read | D |
| 2029814 | ANGLE: `back()` of an empty function body (HLSL) | complete, no variants found in the HLSL passes | F |
| 2029910 | cairo: FreeType bitmap size overflow | complete; cairo gone. WebRender's FreeType rasterizer sizes its buffers in usize | P |
| 2030108 | BufferTextureData's Shmem freed while in use | complete, no variants found (ShmemTextureHost, RenderBufferTextureHost, GPUVideoTextureHost, SHMBufSurface, the Wayland and macOS layers) | F |
| 2030323 | DirectComposition handle from a child not checked | complete; two weak leads | P |
| 2032040 | ANGLE: size truncated in `drawLineLoop` | complete, no variants found | F |
| 2032042 | ANGLE: cache of constant buffers evicts the entry in use | complete, no variants found | F |
| 2032043 | FreeType: SHZ with the wrong number of points | complete, no variants found | F |
| 2033610 | cairo: DirectWrite colour glyph surface not checked | complete; cairo gone. WebRender's DirectWrite rasterizer checks its bounds | P |
| 2033637 | ANGLE: image keeps a released texture storage | complete, no variants found | F |
| 2034420 | ANGLE: size truncated in `TextureStorage11::setData` | complete, no variants found | F |
| 2034422 | ANGLE: draw framebuffer not unbound when deleted | complete, no variants found for the other bindings | P |
| 2034496 | ANGLE: size overflow for emulated indexed storage | complete, no variants found | F |
| 2034498 | ANGLE: offset truncated for static attributes | complete, no variants found | F |
| 2034628 | ANGLE: offset truncated for dynamic attributes | complete, no variants found | F |
| 2035879 | ANGLE: size overflow for compressed texture initialization | complete, no variants found | F |
| 2035880 | Skia: SkRegion read from memory with wrong counters | complete; Gecko never calls `readFromMemory`. SkAAClip, SkRasterClip, SkScan not read | P |
| 2036516 | ANGLE: wrong type of resource descriptor | complete, no variants found | F |
| 2037596 | macOS: sampling filter sent as a plain integer | complete, no variants found in PNativeLayerRemote (macOS and Wayland) | F |
| 2038537 | FreeType: several interpreter fixes | complete, no variants found (the bug isn't public, so judged from the diff) | F |

## Siblings that I checked and that hold

- FreeType: all of ttinterp.c; the composite, hinting and phantom point code of ttgload.c; all of ttvarc.c; the gvar, cvar, avar, HVAR and item variation store code of ttgxvar.c, including the state that VARC sets up for a font without `fvar`.
- Shared memory and Wayland: `SHMBufSurface` keeps a plain pointer into a texture's shared memory, but `NativeLayerWaylandExternal` and `NativeLayerRemoteWayland` copy such a surface to a DMABuf at once and drop it, and WebRender's texture host keeps the memory until it is destroyed. A failed copy leaves no front buffer, and `RenderLayer` checks for that.
- Two render textures can't share one `ShmemDeallocRunnable`: `EnsureRenderTexture` makes one per host, and `MaybeDestroyRenderTexture` on a live host is only called at shutdown by `VideoBridgeParent`.
- DMABuf descriptors: the lengths of all arrays are checked against the number of planes, a surface declared as RGBA with a planar format isn't given to WebRender, and EGL checks fds, sizes and strides.
- Printing: `PrintTargetSkPDF`, `SkPDFTag`, `SkPDFBitmap`, `PrintTranslator`, `RemotePrintJobParent`.

## Not examined

- ANGLE's Metal and Vulkan backends; HarfBuzz's subsetter; Skia's SkAAClip, SkRasterClip and SkScan, and SkPDF's devices, gradients and metadata.
- DCLayerTree.cpp lines 1420-2190 and 2760-4040.
- RemoteTextureMap, PWebGPU and PAPZ for bug 2023443, and the owner checks for AHardwareBuffer, SurfaceTexture and IOSurface ids: earlier audits read them or list them as a known hole.
- What replays a print recording on Windows when it doesn't go to a PDF; who sets `mDisableValidation` in gfxOTSUtils.h.
- No build with ASan, and nothing was run.
