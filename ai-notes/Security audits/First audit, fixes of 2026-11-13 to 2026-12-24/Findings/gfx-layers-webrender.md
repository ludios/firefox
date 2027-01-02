# gfx-layers-webrender

Read at HEAD of `prime` (d126de8347ce). Every finding is from reading code; nothing in the repository was built or run. The one thing I ran is the small test program in finding 1. "Compromised content" below means a content process that sends arbitrary IPC messages.

## 1. The fix for 2050867 doesn't work: the chroma height check is compiled away, and P210 isn't validated

- Rating: CONFIRMED that the check does nothing (reproduced) and that the bad read follows (read). One link is not verified: that macOS lets a process create an IOSurface whose planes disagree like this. The original fix assumes that it does.
- Platform: macOS only
- Severity guess: sec-high, the same as the original bug: a heap over-read in the GPU process, from an IOSurface that a compromised content process supplies.
- Original fix: 2050867 (628da6805ea2), which added validation of plane sizes and strides.

**The height check.** `gfx/layers/MacIOSurfaceHelpers.cpp`, `CopyFromLockedMacIOSurface`, line 49:

    const size_t reqCbCrHeight = 0;
    if (ioFormatNV16) {
      const_cast<size_t&>(reqCbCrHeight) = height;
    } else {
      const_cast<size_t&>(reqCbCrHeight) = (height + 1) >> 1;
    }
    ...
    if (NS_WARN_IF(aSurface->GetDevicePixelHeight(1) < reqCbCrHeight)) {

Writing to a `const` variable is undefined behaviour. Compilers replace each use of `reqCbCrHeight` with its initial value, so the check is `GetDevicePixelHeight(1) < 0`, which is never true for a `size_t`. This affects NV12, P010 and NV16.

Reproduced with `/tmp/secvar/work/gfx-layers-webrender/constcast.cpp`, which has the same declaration, assignments and comparison. With plane 1 only 2 rows high and a surface 1000 rows high, clang 23.1.7 and gcc both accept it, at `-O0` and at `-O2`. I didn't compile the real file, which only builds for macOS.

Effect: `cbPlane` and `crPlane` are allocated as `cbCrWidth * cbCrHeight` from plane 1's own size. `ConvertYCbCrToRGB` is then called with `mPictureRect` set to the whole surface, so it reads `(height + 1) / 2` chroma rows (`height` for NV16) and runs past both heap buffers when plane 1 is shorter. `gfx/ycbcr/YCbCrUtils.cpp` takes no chroma plane size, so it can't notice.

**P210 is missing.** The validation starts with `if (ioFormatNV12 || ioFormatP010 || ioFormatNV16)`. `ioFormatP210` is declared but not listed, so P210 only gets the last `else`, `bytesPerRow < width * 4` on plane 0. The conversion branch below does handle P210, with the same allocation and the same over-read, in width as well as height. Its plane count and plane 1 stride aren't checked either.

**Ordinary 4:2:2 surfaces are now rejected, and that crashes.**

- NV16 is 8-bit but gets `yBytesPerPixel = 2`, so ordinary NV16 surfaces (`bytesPerRow(0)` about `width`) fail. Ordinary P210 surfaces (about `2 * width`) fail the `width * 4` check. The gtests use 16x16 surfaces, where row alignment padding hides both.
- `gfx/layers/opengl/MacIOSurfaceTextureHostOGL.h`, `GetAsSurface` ends with `return surf->GetDataSurface();` and no null check, so every rejected surface is a null dereference. `GetMacIOSurface()` can also be null, when the lookup of a child-supplied surface id failed.

Paths to `GetAsSurface`:

- `WebRenderBridgeParent::PushExternalImageForTexture`. The child picks this path by setting `TextureFlags::SNAPSHOT` on a texture made from its own `SurfaceDescriptorMacIOSurface`, because `TextureHost::Create` then skips the `WebRenderTextureHost` wrapper.
- `CanvasTranslator::MaybeRecycleDataSurfaceForSurfaceDescriptor`, for video frames drawn to a canvas. Those surfaces come from the decoder process, so a bad one needs that process to be compromised; the null dereference only needs ordinary 4:2:2 video.
- `dom/canvas/TexUnpackBlob.cpp`, `AsyncImagePipelineManager.cpp`, `CompositableHost.cpp`.

Tried to refute: `CreateTextureHostOGL` only checks that there are at most 3 planes (2090809). The width check on plane 1 does work, so for NV12, P010 and NV16 only the height is open.

Fix:

- Make it `const size_t reqCbCrHeight = (ioFormatNV16 || ioFormatP210) ? height : (height + 1) >> 1;`.
- Add P210 to the condition, and use 1 byte per sample for NV12 and NV16, 2 for P010 and P210.
- Return null from `GetAsSurface` when `surf` is null.
- Add gtests with a plane 1 that is too short, and make the 4:2:2 ones wider than the row alignment.

## 2. `OpAddRawFont` doesn't check the namespace of the font key: one content process can choose the font that another process's text is drawn with

- Rating: CONFIRMED (every link read; not run)
- Severity guess: sec-moderate. Needs a compromised content process. There is no memory-safety effect, but it changes what other origins and the browser UI display.
- Same mistake as: 2104909 (fe08b33e61d9), 2100184 (3c5eeeb7d03e): an op in `WebRenderBridgeParent` that takes an id from the child without checking who owns it. This one is old: it dates from fdc1b1ef3c33 (Bug 1639563, 2020).

`gfx/layers/wr/WebRenderBridgeParent.cpp`, `WebRenderBridgeParent::UpdateResources` (line 915):

    case OpUpdateResource::TOpAddRawFont: {
      if (!ReadRawFont(cmd.get_OpAddRawFont(), reader, aUpdates)) {
        success = false;
      }
      break;
    }

`ReadRawFont` (line 644) sanitizes the bytes and ends with `aUpdates.AddRawFont(aOp.key(), bytes, aOp.fontIndex());`. It never calls `MatchesNamespace`. All the other font and image ops in that switch do, for example `TOpAddFontDescriptor` just below: `if (!MatchesNamespace(op.key())) { MOZ_ASSERT_UNREACHABLE("Stale font key (add descriptor)!"); break; }`.

Path:

1. Content sends `UpdateResources`, `SetDisplayList` or `EmptyTransaction` with `OpAddRawFont { key: FontKey(V, h) }`, where V is another bridge's namespace and h is a handle which that bridge hasn't used yet. Both are predictable: namespaces come from a sequential counter (`NEXT_NAMESPACE_ID`, `gfx/webrender_bindings/src/bindings.rs`), and handles from `GetNextResourceId() { return ++mResourceId; }` (`WebRenderBridgeChild.h`).
2. `gfx/wr/webrender/src/api_resources.rs`, `ResourceUpdate::AddFont`, calls `self.fonts.font_keys.add_key(key, &template)`. `self.fonts` is the `SharedFontResources` of the renderer, or of the render backend pool, so all tabs and the browser UI of a window share it.
3. `gfx/wr/wr_glyph_rasterizer/src/rasterizer.rs`, `add_key`: `if locked.key_map.contains_key(font_key) { return None; }`. The first registration wins.
4. When the victim adds its own font under that key, the add is ignored without an error. Its `AddFontInstance` then does `map_key(&instance.font_key)`, which returns the attacker's font.
5. The victim's glyph indices are drawn with the attacker's outlines, so the attacker can remap what the text says.

The entry can outlive the attacker: `clear_namespace` only removes keys whose namespace is the one being cleared, so a key planted under V stays until V itself goes away.

Tried to refute:

- Does the IPDL layer or `wr_resource_updates_add_raw_font` check the namespace? No.
- Does OTS sanitizing stop it? No, any valid font passes.
- Is `key_map` per namespace? No.
- Can the attacker replace a key that already exists? No. It has to register the key first, which the sequential ids make easy (it can also register many).

Fix: in the `TOpAddRawFont` case, check `MatchesNamespace(op.key())` before calling `ReadRawFont`, as `TOpAddFontDescriptor` does. As a second layer, `add_key` could log or assert when it sees a duplicate key.

## 3. `FocusState::Update` loops forever, holding its lock, if two focus targets refer to each other

- Rating: CONFIRMED (every link read; not run)
- Severity guess: sec-low. It is a denial of service: a compromised content process can permanently hang APZ's updater thread, and with it the browser UI.
- Same mistake as: this group's unchecked-id bugs. Its closest sibling is 2059195 (a4cb3dee073a, not in this group), which made `WebRenderBridgeParent::SanitizeScrollData` clear referent layers ids that the sender doesn't embed. `FocusTarget` carries the same kind of referent and wasn't covered.

`gfx/layers/wr/WebRenderBridgeParent.cpp`: `RecvSetFocusTarget` and `RecvEmptyTransaction` call `UpdateAPZFocusState(aFocusTarget)`, which passes the child's data on unchanged: `apz->UpdateFocusState(rootLayersId, GetLayersId(), aFocus);`.

`gfx/layers/apz/src/FocusState.cpp`, `FocusState::Update` stores it (`mFocusTree[aOriginatingLayersId] = aState;`), then follows referents in a `while (true)` loop with `mMutex` held. The only guard is against a target that refers to itself:

    // Guard against infinite loops
    MOZ_ASSERT(mFocusState.mFocusLayersId != aRefLayerId);
    if (mFocusState.mFocusLayersId == aRefLayerId) {

Path: when tab A is focused, the root's target is `LayersId(A)`. A sends a target of `LayersId(root)`, or of another layer tree in its own process whose target is A. The walk goes root, A, root, A and never ends. Layers ids are sequential, and the variant with two trees of one process needs no guessing. `UpdateFocusState` runs on the updater thread, which with WebRender is the scene builder thread, so no scene is built again. The controller thread blocks on `mMutex` at the next key event (`ReceiveFocusChangingEvent`, `GetHorizontalTarget`).

Tried to refute: the `Variant` deserializer accepts any `LayersId`; `UpdateFocusState` in `APZUpdater` and `APZCTreeManager` checks nothing except the `apz.keyboard.enabled` pref; and the assertion doesn't fire for a cycle of two.

Regression test (untested): in a gtest, give `FocusState` a target for layers id 1 that refers to 2, then one for 2 that refers to 1, both with root 1. The second `Update` never returns.

Fix: for a non-root sender, replace a `LayersId` target with `NoFocusTarget` unless `mEmbedderLayersId` of the referent is the sender, as `ClearUnconfirmedReferentIds` does. Also bound the loop, for example to `mFocusTree.size()` steps.

## 4. `RenderMacIOSurfaceTextureHost::MapPlane` passes unchecked plane strides to SWGL

- Rating: LIKELY. Not verified: that macOS lets a process create an IOSurface whose `bytesPerRow` is smaller than the plane width times the size that Gecko assumes for the pixel format.
- Platform: macOS with software WebRender
- Severity guess: sec-moderate to sec-high (over-read in the GPU or parent process)
- Same mistake as: 2050867 (628da6805ea2), in the parallel path that maps the surface instead of copying it.

`gfx/webrender_bindings/RenderMacIOSurfaceTextureHost.cpp` (line 187):

    aPlaneInfo.mData = mSurface->GetBaseAddressOfPlane(aChannelIndex);
    aPlaneInfo.mStride = mSurface->GetBytesPerRow(aChannelIndex);
    aPlaneInfo.mSize = gfx::IntSize(mSurface->GetDevicePixelWidth(aChannelIndex), ...);

`RenderTextureHostSWGL::UpdatePlanes` hands these to SWGL's `Texture::set_buffer` (`gfx/wr/swgl/src/gl.cc`, line 490). There the check is `assert(new_stride >= size_t(new_bpp * width) && ...)`, which release builds drop. SWGL then reads `width * bpp` bytes per row, so the last rows can go past the mapping.

Tried to refute: the other hosts are fine. The D3D11, DMABuf, shared-surface, buffer and Android paths all validate the size and stride, or size their own buffer. The Windows path has explicit checks (`RenderDXGITextureHost::EnsureD3D11Texture2D`). The macOS host has none, and `CreateTextureHostOGL` only checks that there are at most 3 planes.

Fix: check in `MapPlane` that the base address is non-null and that the stride is at least width times bytes per pixel, and fail otherwise. Turning the `set_buffer` assertion into a real check would protect every host at once.

Related crash: `RenderTextureHostSWGL.cpp` has no cases for NV16 or P210, so a 4:2:2 IOSurface under software WebRender reaches `MOZ_RELEASE_ASSERT(false, "Unhandled external image format")`.

## Weak leads

Crashes or hangs that a compromised content process can cause, no memory effect shown:

- `gfx/wr/webrender/src/api_resources.rs`, `AddFontInstance`: `assert!(self.fonts.templates.has_font(...))` panics for an instance of a font that was never added.
- `RenderThread::RegisterExternalImage`: `MOZ_RELEASE_ASSERT(inserted, "ExternalImageId collision")` with an id the child chose. `TextureHost::Create` also uses `aExternalImageId.ref()` when it may be `Nothing`.
- `CanvasTranslator`: `RecvAddBuffer`, `RecvRestartTranslation` and `RecvSetDataSurfaceBuffer` dereference a null `mHeader` if they arrive before `RecvInitTranslator`.
- `sw_compositor.rs`: `panic!("unsupported number of YUV planes")`.
- `resource_cache.rs`: the `tile` of an image border comes from the display list; `template.tiling.unwrap()` panics if the image isn't tiled.
- 2093228 caps repetitions at 65536 but not repetitions times tiles (`prim_store/image.rs` `prepare_image_quads`, `clip.rs` image masks). A large tiled image drawn very small could still produce millions of quads. Not reproduced.
- Wayland: `BufferTextureHost` and `RenderLinuxTextureHost` dereference the result of `SHMBufSurface::Create` without a null check.

Incomplete fix, no reachable path found:

- 2058038 (0e9a045959bd) clears `mSyncedTextures`, a list of raw `ID3D11Texture2D*`, on a lock timeout. The other failures in `gfx/layers/d3d11/TextureD3D11.cpp` (`Init` failing in both `Synchronize` functions, `HasDeviceReset()`, `dev != mContentDevice`) return with the pointers still in it, and a later successful call would copy from freed textures. For video (`DXVA2Manager.cpp`), `Init` can only fail before its first success, normally on the first frame, and `MediaFormatReader` then replaces the hardware decoder and its sync object. Still worth clearing the list on every return, or holding `RefPtr`s.

Missing ownership checks, effect not shown or minor:

- `RemoteContentController`: `ContentReceivedInputBlock`, `SetTargetAPZC` and `SetAllowedTouchBehavior` accept sequential input block ids without checking that the block belongs to the sender's layers id.
- `WebRenderBridgeParent`: `RecvSetTestSampleTime`, `RecvLeaveTestMode` and `SetAsyncScrollOffset` are accepted from content in release builds.
- `WRHitTester`: the search for a positioned node matches a child-supplied animation id without checking the layers id.
- Android, `TextureHostOGL.cpp`: `GeckoSurfaceTexture::Lookup(desc.handle())` takes a child-chosen handle without an owner check.
- `RenderThread::GetRenderTextureForUnlock` (from the 2100210 fix) looks in the live map first, so re-registering an id between lock and unlock unlocks the wrong host. Looks benign.
- `TextureHost::RecycleTexture` copies all flags from the child, including `DEALLOCATE_CLIENT`, with only debug assertions. The shmem and memory hosts cope with this. Not traced for the others.

Hardening and cleanup:

- `gfx/wr/webrender/src/device/gl.rs`, `delete_vertex_array` doesn't reset `bound_vao`: the mistake that the second 2097439 patch fixed for framebuffers. Vertex arrays are only deleted at teardown today, so I see no effect.
- `render_backend.rs`: when a frame is requested but not built, `PublishPipelineInfo` is still sent without a document, the pattern that 2100197 removed. It seems to need an empty window, where nothing is drawn.
- `gfx/2d/MacIOSurface.cpp`, `MacIOSurface::GetAsSurface` copies `ioWidth * 4` bytes per row into a buffer of `bytesPerRow * ioHeight`, an overflow for NV12. I found no callers: delete it.
- `tile_cache/mod.rs`: the RGB path for compositor surfaces doesn't exclude snapshot images as the YUV path does. No bad effect found.
- `blendTextureNearestFast` in SWGL: `i.x + span` could overflow for coordinates near 2^31. Reachability not shown.

Ordinary bugs seen on the way (not security):

- `gfx/wr/swgl/src/composite.h`, `mask_row`: the last `width % 4` columns use `maskpx + dstpx - muldiv255(dstpx, maskpx)`, but the main loop uses `muldiv255(dstpx, maskpx)`, so those columns get wrong pixels.
- SWGL `BlitFramebuffer` passes `dstReq` where `linear_blit` expects the clip rect.
- `ImageClientSingle::UpdateImage` registers textures with the image bridge's D3D11 sync object, but I found nothing that calls `Synchronize` on that object, so its list would only grow.
- `NativeLayerWaylandExternal` compares `mLastSurface` as a raw pointer, so it can skip a new frame if an address is reused.

## Leads that I refuted

- `CanvasTranslator::UnlinkDataSurfaceShmemOwner` ignores a failed copy out of the shmem. Safe: `SourceSurfaceWebgl::Map` assigns the failed copy to `mData`, so it becomes null instead of dangling.
- `SHMBufSurface` (Wayland) outliving its shmem: the native layers copy into their own buffer and drop the reference.
- Image borders with a snapshot key (sibling of 2098346 and 2098347): the template's size is zero, so segment generation returns early.
- `CanvasTranslator` changing `mTextureInfo` while iterating in `ForceDrawTargetWebglFallback`: it only touches entries that already exist.

## The fork's own commits

The fork's gfx commits (a6446ed4d70f, 48d4b288c77e, 4ffd7b1894bb, dfffc2f5d5b8, 0c96fa488111, c2a9824d3b33) don't weaken any fix here that I could see. No fix in the group is currently backed out. 2098347 was backed out once and relanded (58cd73f011ad).

## Every bug in the group

For all of them I read the diff. "Siblings" says what else I read.

| Bug | What it was | Result | Siblings read |
|---|---|---|---|
| 2023749 | integer overflow in plane offsets when copying YCbCr images | complete, no variants found | `NVImage::SetData` in the same file |
| 2050867 | MacIOSurface readback without plane checks | variant: see 1 (the fix is ineffective) and 4 | all callers |
| 2058038 | raw texture pointers kept in the D3D11 sync object | incomplete; see weak leads | all callers of `RegisterTexture` and `Synchronize` |
| 2070141 | `GetSnapshot` allowed on non-root bridges | complete, no variants found | the other `Recv*` in `WebRenderBridgeParent`; see the test-only messages under weak leads |
| 2074322 | stale shmem contents after a failed `GetDataSurface` | complete, no variants found | all of `CanvasTranslator.cpp`; not the Moz2D recorded events |
| 2077729 | pipeline holder shared between registrations | complete, no variants found | all of `AsyncImagePipelineManager.cpp` |
| 2084696 | overflow when validating image descriptor sizes | complete, no variants found | `ImageDataSerializer.cpp`, the other descriptor users |
| 2088563 | SWGL `blendYUV` didn't compare the strides of the chroma planes | complete, no variants found | `swgl_ext.h` lines 150 to 1770 |
| 2089580 | image formats that have no surface format | complete, no variants found | the other users of the conversion |
| 2090809 | MacIOSurface with more than 3 planes | complete for the plane count; for strides see 4 | the D3D11, DMABuf and Android hosts |
| 2092767 | SWGL sample bounds when nothing intersects | complete, no variants found | `texture.h`, `composite.h` |
| 2093228 | unbounded image repetitions | complete for repetitions; see weak leads for tiles | `image_tiling.rs`, `clip.rs`, `image.rs` |
| 2093770 | pipeline id registered twice | complete, no variants found | the other pipeline ops |
| 2094614 | hit tests with a layers id outside the APZ tree (two patches) | variant: see 3 | `WRHitTester.cpp`, `RemoteContentController.cpp`, `FocusState.cpp` |
| 2094815 | YUV planes with different texture kinds | complete, no variants found | `composite.rs`, tile cache promotion |
| 2095168 | non-2D texture as an image mask | complete, no variants found | images, borders, clips |
| 2095564 | compaction of alpha16 textures | complete, no variants found | read only the diff |
| 2096595 | SWGL lock count overflow | complete, no variants found | `gl.cc` lock and unlock paths |
| 2097439 | depth and color attachments of different sizes; stale framebuffer cache (two patches) | complete; see weak leads for `bound_vao` | `gl.cc` lines 1870 to 3180, `gl.rs` delete functions; not `rasterize.h` |
| 2097690 | render idle callback after shutdown | complete, no variants found | only a search for other timers and delayed tasks in `gfx/layers`, `gfx/ipc`, `gfx/webrender_bindings` |
| 2097995 | uninitialized indirect buffer in `SwCompositor` | complete, no variants found | `sw_compositor.rs` |
| 2098346 | snapshot images used as ordinary images | complete, no variants found | the other users of image keys |
| 2098347 | out-of-date snapshots being read | complete, no variants found | as above |
| 2100184 | external image update with a mismatched key | variant: see 2 | every op in `UpdateResources` |
| 2100197 | pipeline info published before its document | complete; see weak leads | the other senders of these messages |
| 2100199 | memory texture buffer freed while a render texture used it | complete, no variants found | `TextureHost.cpp`, the render hosts |
| 2100210 | unlock of a different render texture host than was locked | complete; see weak leads | `RenderThread` lookup paths |
| 2100342 | texture cache copy inheriting render state | complete, no variants found | read only the diff, which covers both copy paths |
| 2100443 | empty transactions with pending async image work dropped | complete, no variants found | the other transaction handlers |
| 2101343 | unchecked semaphore creation | complete, no variants found | all other `CrossProcessSemaphore::Create` calls outside tests, except the child's in `CanvasDrawEventRecorder.cpp` (seen in a search only) |
| 2101484 | borders drawn from non-2D textures | complete, no variants found | `borders.rs`, `border_image.rs` |
| 2102064 | repeat shader sampling outside the image | complete, no variants found | `ps_quad_repeat.glsl`; `brush_image.glsl` no longer exists; not the other shaders |
| 2102065 | nine-patch slices larger than the image | complete, no variants found | `border_image.rs` |
| 2102112 | delayed clear skipped too much | complete, no variants found | the other delayed-clear paths in `gl.cc` |
| 2104908 | repeated pipeline info | complete, no variants found | `AsyncImagePipelineManager.cpp` |
| 2104909 | async image ops on a pipeline the sender doesn't own | variant: see 2 and 3 | every op in `WebRenderBridgeParent` |

## Not examined

- `PImageBridge`, `PCompositorBridge` and `RemoteTextureMap` id checks, beyond their use from the code above.
- The Moz2D recorded events that `CanvasTranslator` replays (`gfx/2d/RecordedEventImpl.h`).
- SWGL `rasterize.h` (depth runs), and shaders other than `ps_quad_repeat`.
- Shutdown ordering beyond the search described for 2097690.
