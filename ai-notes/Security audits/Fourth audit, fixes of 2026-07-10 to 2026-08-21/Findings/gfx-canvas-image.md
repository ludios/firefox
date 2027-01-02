# gfx-canvas-image

All file and line references are for /home/at/tmp/secaudit4-src. Test scripts are in /home/at/tmp/secaudit4/work/gfx-canvas-image/t/. All runs used the optimized build on Linux with Mesa 26.3.3.

## Findings

### 1. A page crashes the browser with an index range that holds only restart indices

- Rating: CONFIRMED (reproduced; the parent process died).
- Severity guess: low. It is a release assertion, so a denial of service and no memory corruption, but any page can take down the whole browser on Linux without a GPU process.
- Original fixes: bug 2053260 and bug 2059997 (index cache and index validation in the same function).
- Variant: dom/canvas/WebGLContextDraw.cpp, `WebGLContext::DrawElementsInstanced`, lines 1013-1015:

      const auto exactMaxVertId =
          indexBuffer->GetIndexedFetchMaxVert(type, byteOffset, indexCount);
      maxVertId = exactMaxVertId.value();

  Second site, lines 981-985, for legacy attribute 0 emulation (macOS or a compatibility profile), reached when `fakeVertCount == UINT64_MAX`:

      MOZ_RELEASE_ASSERT(exactMaxVertId);
      fakeVertCount = uint32_t{*exactMaxVertId};

- Path: in WebGL2, `WebGLBuffer::GetIndexedFetchMaxVert` ignores the restart index (0xff, 0xffff, 0xffffffff) and returns Nothing if the range holds nothing else. A page uploads indices `[0xffff, 0xffff, 0xffff, 5]` with a vertex buffer of 3 vertices and calls `drawElements` with count 3. The maximum of the whole buffer (5) is not below maxVerts (3), so the exact range is asked for, it is Nothing, and `Maybe::value()` hits its release assertion.
- Refutation tried: `[0,1,2,5]` and `[0xffff,0xffff,0xffff,2]` survive, as the reading predicts; the third case ends the parent process with exit code -11 (t2.py). The first site needs `mNeedsIndexValidation`, which is true on Mesa because GLContext.cpp marks robust buffer access unsupported there. The second site was only read, not run.
- Upstream: origin/main has the same code.
- Fix: treat Nothing as valid (no vertex is fetched), and use a `fakeVertCount` of 1 at the second site.

### 2. A rejected drawBuffers() turns off the undefined-output and output-type checks

- Rating: CONFIRMED for the bypass (reproduced). A leak of old data was not shown.
- Severity guess: low to moderate. The checks exist because a fragment output that the shader doesn't write is undefined and can hold leftover GPU data on native drivers.
- Original fixes: same class as bug 2050584 and the "state left behind after an error" question; the code came with 9ad028e86b25 (bug 1726265).
- Variant: dom/canvas/WebGLFramebuffer.cpp, `WebGLFramebuffer::DrawBuffers`, lines 1164-1181: `mDrawBufferEnabled.reset();` runs before the loop that validates each enum, and the error paths return without restoring it. `mColorDrawBuffers` and the driver keep the old draw buffers.
- Path: `WebGLContext::ValidateDraw` (WebGLContextDraw.cpp:502) takes `drawBufferEnabled = fb->DrawBufferEnabled()` and only checks outputs that are attached, enabled and writable. After a failed call none is enabled, so both the "no frag output at location N" and the float/int/uint type check are skipped, while the driver still draws to every attachment.
- Refutation tried: t1.py with RGBA8 and RGBA8UI attachments and a shader that writes only location 0. The draw gives 0x502 before; after `drawBuffers([NONE, 0x1234])` (0x500) the same draw gives no error and attachment 0 is written. Attachment 1 read back as 0 on this Mesa.
- Upstream: origin/main has the same code.
- Fix: fill a local bitset and assign it next to `mColorDrawBuffers` once validation has passed.

### 3. Recycling a pooled YCbCr texture reads its TextureData while an ImageBridge restart destroys it

- Rating: LIKELY. Every step was read; the race was not reproduced, and its window is short.
- Severity guess: low. It is in the content process; a null dereference is the more likely result, a read of freed memory is possible, and nothing is written. It needs a GPU process that crashes or restarts, so Windows, macOS and Android, not the default Linux setup.
- Original fixes: bug 2053159 (f56986b9ff7b, `GPUVideoImage` used `GetInternalData()` while ImageBridge destroyed the data) and bug 2068438 (eb05f7288c75, `ToSurfaceDescriptor` now takes `mMutex`). The fork's 6729fc1aa8de ("Don't destroy a TextureClient that another thread is drawing to") does not cover this, because a pooled client is not locked and so `mIsInUse` is false.
- Variant: gfx/layers/client/TextureClientRecycleAllocator.cpp, `YCbCrTextureClientAllocationHelper::IsCompatible`, lines 83-84:

      BufferTextureData* bufferData =
          aTextureClient->GetInternalData()->AsBufferTextureData();

  `GetInternalData()` (TextureClient.h:584) returns `mData.get()` without `mMutex`. The function then calls about ten getters on the object.
- Path, reading side: a WebRTC video that is decoded in software reaches `PipelineListener::RenderVideoFrame` (dom/media/webrtc/transportbridge/MediaPipeline.cpp:1646) off the main thread (libwebrtc calls the renderer from its own render task queue, `IncomingVideoStream`; the comment in `MediaPipelineReceiveVideo::Shutdown` also says that it is a different thread), then `ImageContainer::CreatePlanarYCbCrImage`, `SharedPlanarYCbCrImage::CopyData`, `CreateEmptyBuffer`, `TextureClientRecycleAllocator::CreateOrRecycle`. That takes the top pooled client, checks `IPCOpen()` and calls `IsCompatible`.
- Path, destroying side: the GPU process goes away, `ContentChild::RecvReinitRendering`, `ImageBridgeChild::ReinitForContent`, `ShutdownSingleton`, `ShutdownStep1` on the ImageBridge thread, which calls `TextureClient::Destroy()` on every managed texture. That moves `mData` out under `mMutex`, and `ShutdownStep2` deletes it. Only the main thread waits for this.
- Effects: (a) `mData` is already null while `IPCOpen()` is still true, because `MarkShutDown()` comes at the end of step 1: a virtual call on null. (b) The pointer was loaded before the move: the getters read `mDescriptor` of a freed object.
- Refutation tried: `IPCOpen()` is checked first, but nothing synchronizes it with step 1. For (b) the decoder thread must be preempted inside `IsCompatible` for the rest of step 1 and for step 2. If the channel error is handled before `ShutdownStep1`, no texture is managed any more and nothing happens; the comment in `ReinitForContent` names the other order as possible.
- Checked and not affected: `PersistentBufferProviderRemote` also uses `GetInternalData()`, but never hands out its texture, so the texture has no actor and step 1 does not see it.
- Same pattern on Windows, not verified: `IsCompatible` and `CreateOrRecycleClient` in gfx/layers/D3D11ShareHandleImage.cpp:131 and :231, `IsCompatible` in gfx/layers/D3D11YCbCrImage.cpp:34, `IMFYCbCrImage::GetD3D11TextureClient` in gfx/layers/IMFYCbCrImage.cpp:120. I think these run in the GPU or RDD process, where nothing calls `Destroy()` on another thread's client.
- Upstream: origin/main has the same code.
- Fix: do the comparison in a `TextureClient` method that holds `mMutex` and treats a null `mData` as not compatible.

## Weak leads

None of these is a confirmed problem. "Not reachable" means that I found no path today.

WebGL:

- `WebGLTexture`/`WebGLContext` lazy clears, `ResolveAttachmentData` (2050584): the scratch framebuffer is never checked for completeness, and its read and draw buffer stay COLOR_ATTACHMENT0. On desktop GL < 4.1 without `ARB_ES2_compatibility`, a framebuffer with only COLOR_ATTACHMENT1+ or depth is incomplete, so the clear is dropped but the image is marked initialized. `ClearDepthTexture` does check. Very old drivers only. Fix: read buffer NONE, or check the status.
- `WebGLFramebuffer::BlitFramebuffer`, `hasMultipleColorAttachmentsOrNonZeroBaseLevel` (WebGLFramebuffer.cpp:1649) indexes `mDrawBufferEnabled` with an index into the compacted `mColorDrawBuffers`, so `drawBuffers([NONE, COLOR1])` misses the Mali `glFinish` workaround (2068592).
- `WebGLBuffer::BufferSubData` updates the index cache but never looks at the driver's error (the same gap in `BufferData` with an unchanged size is already known).
- `texelFetch` with lod > 0 on a texture with a non-mipmap filter: levels with a mismatched size or above `TEXTURE_MAX_LEVEL` are not zeroed. Depends on the driver; not checked.
- `ScopedCopyTexImageSource`: errors of `fCopyTexImage2D`/`fRenderbufferStorage` are unchecked; an incomplete temporary framebuffer is a `MOZ_CRASH` (out of memory).
- Opaque (WebXR) framebuffers: `CompletenessInfo.hasAttachment` is never set, so `ValidateDraw` skips the undefined-output check.
- `ClientWebGLContext::Limits()`/`State()`/`IsExtensionEnabled()` dereference `mNotLost` without a check: near-null crash in the content process only.

Canvas 2D and software filters:

- `SharedContextWebgl::CopySnapshot`: with a handle, the size is intersected with the handle's bounds but the offset is still the unclamped `aRect.TopLeft()`. Not reachable: `SourceSurfaceWebgl::ExtractSubrect`, the only caller with a handle, checks containment.
- `DownscaleBlurInput` and `GetFilterInputTexture` trust the source rect; safe only because both callers intersect it with the surface rect first.
- `FilterNodeWebgl::SetInput(index, SourceSurface*)` passes the mapped input index, not the enum value, to `mSoftwareFilter->SetInput`. Harmless while the mapping is the identity.
- `std::clamp` in the software filter setters lets NaN through (blur deviation, light parameters) from a compromised recorder; only wrong pixels found.

Fonts:

- `gfxHarfBuzzShaper::InitializeVertical` (gfx/thebes/gfxHarfBuzzShaper.cpp:1318-1374) sets `mVerticalInitialized = true` first, then stores `mNumLongVMetrics`, `mVmtxTable` and `mVORGTable`, and destroys an undersized `mVmtxTable` after publishing it. `GetGlyphVAdvance` (:432-459) tests that flag and reads them without `mMutex`. Not reachable: workers are always horizontal and stylo threads are serialized. Fix: set the flag last.
- Graphite off the main thread: `~gfxFont` deletes `mGraphiteShaper`, which calls into the shared sandbox and `gfxFontEntry::ReleaseGrFace` (non-atomic `mGrFaceRefCnt`), but only `GetGrFace` asserts the main thread. A worker that still holds a font after `gfxFontCache::Flush()` destroys it itself. Needs a flush (font pref, system font list, GTK or ClearType setting), which a page can't cause. Fix: destroy such fonts on the main thread.
- `gfxPlatformFontList::RebuildLocalFonts` (gfxPlatformFontList.cpp:2931-2947) makes strong references from the raw pointers in `mUserFontSetList`, which is the class of 2057308. It needs `DoLoadNextSrc` to add a worker's set again after its `Destroy()`, and the last release on the worker just while the main thread copies the list. Very narrow. Fix: don't add a destroyed set, or store weak pointers.
- `gfxUserFontEntry::mUserFontLoadState`, `mFontDataLoadingState` and `mCurrentSrcIndex` are plain fields that the main thread writes while a worker reads them (no memory effect found).
- `AlwaysNeedsMaskForShadow` can cache "No" from a worker, where `TryGetSVGData` always says false (rendering only).

Font tables (only for fonts that skip OTS, so installed system fonts):

- `gfxFontUtils::ReadCMAPTableFormat4`: `FindPreferredSubtable` guarantees only 2 bytes at the subtable, but the length field at offset 2 is read; `gdata < aBuf + aLength` allows a read of 1 byte past the end when the remaining length is odd.
- `gfxFontUtils::MapCharToGlyphFormat12or13` reads `groups[0]` even if `numGroups` is 0 (12 bytes past the header), and `ReadCMAPTableFormat12or13` accepts 0 groups. OTS refuses such a table (gfx/ots/src/cmap.cc:289 and :363).
- `gfxFontUtils::ReadOtherFamilyNamesForFace` (gfxFontUtils.cpp:1948) compares `nameCount * sizeof(NameRecord)` with the length without the 6-byte header, and reads the header without a size check.
- `COLRv1Header::Validate` (gfx/thebes/COLRFonts.cpp) computes `offset + sizeof(T)` in `size_t`, which can wrap on 32-bit builds. OTS checks each offset against the length (only grepped), so web fonts should not reach it.

## All bugs of the group

Unless noted, "complete" means that I read the fix, the code around it and the sibling paths that I could find. Only findings 1 and 2 were tested in a browser. The code for Windows, macOS and Android was read and never run. For 30 of the bugs I checked in origin/main that the last action was a landing (2050584, 2054842, 1927289, 2057098, 2057308, 2058618 and 2060000 were backed out and landed again); 2028330 has only its test commit there.

| Bug | What it was | Result |
|---|---|---|
| 1927289 | Client WebGL objects used `mNotLost` after the context was lost | complete, no variants found; one weak lead (`Limits()` and others, null dereference in the content process) |
| 2027278 | `nullptr + offset` in the texture upload helpers | not security (undefined behaviour only); no variants found |
| 2028330 | A global in libaom's film grain code was shared between concurrent AVIF decodes | complete, no variants found. The landed commit is only the test; the other decoders were checked for writable globals with `nm` and by searching the Rust code |
| 2050584 | Lazy clear skipped array layers on COLOR_ATTACHMENT1 and above | variant: see 2 (same class, another path); one weak lead about very old GL drivers |
| 2053157 | Displacement map read out of bounds with a huge scale | complete, no variants found |
| 2053159 | `GPUVideoImage` used texture data that an ImageBridge restart had freed | variant: see 3 |
| 2053260 | The index count was cut to 32 bits for buffers above 4 GiB | variant: see 1 (same function, denial of service only) |
| 2053261 | The vertex limit was too high for overlapping attributes | complete, no variants found |
| 2053582 | Graphite cluster data from the sandbox was not fully checked | complete, no variants found |
| 2053606 | Stack buffer overflow in `gfxSparseBitSet::Dump`, logging only | complete; I did not search other code for the same `snprintf` pattern |
| 2054842 | Race on lazily made CTFont and DWrite font faces in font entries | complete as far as read: only the diff and the `GetScaledFont` functions; an earlier audit covered the platform classes |
| 2055056 | The transform feedback capacity underflowed | complete, no variants found |
| 2056065 | Worker font fallback used a platform font entry without a reference | complete, no variants found |
| 2056779 | Uninitialized memory returned after a failed canvas readback | complete, no variants found |
| 2057098 | A LOGFONT name without a terminator came from the recording process | complete: the code was removed. Other files that mention GDI were only listed |
| 2057100 | `DXInterop2Device` kept a raw `GLContext` pointer | complete, no variants found; the lifetimes of the GL helpers with raw pointers were not traced |
| 2057103 | Race on the cached ScaledFont when the ClearType setting changes | complete, no variants found in the four `GetScaledFont` functions |
| 2057308 | A surface cache key was checked and then referenced on another thread | complete in image/; one weak lead of the same class in fonts (`RebuildLocalFonts`) |
| 2057808 | A seek in the OTS output stream left bytes uninitialized | complete for web fonts; weak leads for system fonts only |
| 2058032 | GDI was asked twice for the Unicode ranges of a font | complete: the code was removed |
| 2058618 | Race on `gfxFontEntry::mCharacterMap` | complete, no variants found; weak leads about other font members |
| 2059188 | Missing texel unpack specializations returned stack memory | complete, no variants found |
| 2059424 | Follow-up to 2055056 | complete, no variants found |
| 2059997 | bufferSubData did not invalidate the index range cache | variant: see 1 (same check); one weak lead about driver errors |
| 2060000 | Uniform uploads wrote past the driver's array | complete, no variants found |
| 2060008 | `DrawTargetCairo::DrawFilter` cast a filter of another backend | complete, no variants found |
| 2060010 | `DrawTargetWebgl` cast a cairo path to a Skia path | complete, no variants found |
| 2061285 | Race on `DetailedGlyphStore::mLastUsed` | complete, no variants found |
| 2061495 | A sampling rect from a content process reached other canvases in the shared atlas | complete, no variants found |
| 2061505 | `CopySnapshot` ignored the offset of the texture handle in the atlas | complete; one weak lead that is not reachable |
| 2063994 | Signed overflow in the JXL row math | complete, no variants found (JXL, SurfacePipe, downscaling, animation frame rects, orientation, clipping) |

Fork commits in gfx/, dom/canvas/ and image/ that I read against the same classes, without finding a problem: the WebGL, canvas, readPixels and font fixes, the two commits for font file streams (993814bac33b, 398c3692b226), the transform feedback pause (6570f63a442c), matrix columns (2222b15629c0), maximum texture level (1a77b4b5a81c, 475e3425e250, ca387846fe9e), OTS limits (48f9deb4697d, 70a32c946586), ImageDecoder (f0e739e9d22f) and the image cache key and principal commits (b3078a77b295, 2337d5966f1c, 2b8d579ab792, 3c7adec8568e, 17c4940b4de7). 6729fc1aa8de is incomplete: see 3.

Not covered: the transform records in gfx/thebes/COLRFonts.cpp (lines 1520-1790), gfxFontUtils.cpp lines 1700-1760 and from 1960 on, most members of `SharedFontList` and `gfxFontFamily` (only skimmed), and the C++ code of the bundled image libraries beyond their globals.
