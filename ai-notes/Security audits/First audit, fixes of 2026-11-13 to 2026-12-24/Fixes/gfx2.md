# Fixes for the second graphics pass (2-graphics.md) and font descriptors (2-diffonly.md no. 1)

Working copy ~/tmp/ffperf-wk/sec-gfx2, branch `sec`, 13 commits on 8c8fbd5f298c. The state after all 13 was built and tested, not each commit on its own.

## Fixed

- Finding 1, 36cd17f4ad98: `IsSupportedTextureFormat` (A8 or 4 bytes per pixel) in `SupportsPattern`, so that Skia draws other surfaces, and in `AllocateTextureHandle`.
- Finding 2, e615cd357c1f: `ReadPixelsPbo` returns what was read, `ReadInto` compares it with the request. Callers fall back to a readback without a pixel buffer, as they do for other failures. Partial reads counted as success too.
- Finding 3, 330dab19c007: `BuildOverscrollHandoffChain` stops at a frame that is in the chain already. `FindDoubleTapHandlerFor` had the same endless loop.
- Font descriptors, 4f01911ca522: Windows accepts only drive paths, macOS only absolute UTF-8 paths. The sender uses the same check and else sends the font data, so an honest font on a network share still works.
- Weak leads:
  - 4039cebab82d: dependent surface that draws itself.
  - 4849e332aead: filter graph cycles, depth and composite input index.
  - aba72e359e51: `OP_COUNT` and the null path of `RecordedFill`.
  - c037dd02e53c: table transfers with more than 2 values.
  - d39f13ceb4e0: double fetch in `ValidateInvalidateFramebuffer`.
  - e03b0998502d: string traits of the WebGL queue, deleted.
  - 3410aa69d262: animation ids in the scroll data.
  - 5efab5ad18e4: `mContentCompositorBridgeParent` in `StopAndClearResources`.
  - 1124e2891e36: the lock in `GetCompositorBridgeParentFromWindowId`.

## Left

- WebGPU, `cleared = true` for imported swap-chain textures: with `false`, wgpu-core has to clear the texture on first use, but `create_texture_from_hal_inner` sets `TextureClearMode::None`, so it can't. Needs a change in wgpu.
- Font instance key in blob images without a namespace check: a blob can draw with another process's font but can't read the result.
- `mNumOctaves` in recorded turbulence filters: a compromised process can hang the replay thread; the element limits it to 10. One of many ways to use up time.
- Release assertions that content can reach in the GPU process: as agreed.
- `RemoteTextureOwnerClient::RegisterTextureOwner`, recycled `SharedTexture` device id: nothing bad follows today.
- `AsyncPanZoomController::mTreeManager` race: Android only, not traced further.
- Input block ids in `RemoteContentController.cpp` (`RecvContentReceivedInputBlock`, `RecvSetTargetAPZC`, `RecvSetAllowedTouchBehavior`) have no owner to check against; a process can only disturb the scrolling of an ongoing gesture.

## Audit of the unread parts

- `WebRenderBridgeParent.cpp` 1440-2475 and 2690-3520: pipeline ids go through `OwnsPipelineId`, OMTA ids through `OwnsCompositorAnimationsId`, image and font keys are checked by namespace or looked up in maps of the bridge, test and APZ messages use the bridge's own layers id. Only gap: the animation ids in the scroll data (fixed).
- `APZCTreeManager.cpp`: all loops checked. The parent links of scroll frames can't form a cycle: only the first node of a frame in tree order sets its parent, and that parent was visited before. So `ChainHasFastPathApzAwareListener`, `CommonAncestor` and the minimap loop end.

## Tests that fail without the fixes

Run on a copy of the build with the fixes taken out (the interfaces that the tests need stay), one at a time:

- `DrawTargetWebglTester.SourceWithTwoBytesPerPixel`: all 4096 pixels wrong. `DrawTargetWebglTester.FilterGraphHasNoCycles`: stack overflow (SIGSEGV).
- `APZHandoffCycleTester.*`: each of the 4 ends by its 10 second alarm, the test run goes on.
- `Moz2D.DependentSurfacesThatDrawEachOther`, `Moz2D.FilterGraphHasNoCycles`, `Moz2D.DeepestFilterChainFitsOnTheStack` (with a limit of 2000 instead of 500): SIGSEGV.
- `Moz2D.CompositeInputsAreSetInOrder`, `Moz2D.ReplayRefusesInvalidCompositionOp`, `Moz2D.ReplayRefusesFillWithUnknownPath`, `WebRenderScrollDataWrapperTester.RetainAnimationIds`: fail.
- `test_filter_long_chain.html`: the content process crashes (software canvas), also on the unchanged build `ipc`.
- `DrawTargetWebglTester.TableTransferWithThreeValues`: all 4096 pixels wrong.
- `test_filter_table_transfer.html`: fails only on a canvas that is really accelerated. In headless mode the canvas is never accelerated, whatever the preferences, and the test passes without the fix. With Xvfb, WebRender on llvmpipe and `gfx.canvas.accelerated.allow-in-parent` it fails (128 instead of 254).
- `WebGLReadPixelsPbo.ReportsWhatWasRead` doesn't compile without the change, since the function returned nothing.
- Not tested: the font checks (Windows and macOS only; the Windows objects and the tests compile with clang-cl, the macOS function was only checked for syntax on Linux), the double fetch, the removed string code, and the two changes in `CompositorBridgeParent.cpp`.

WebGL in gtests on aclank needs `LD_LIBRARY_PATH` with libglvnd and /run/opengl-driver/lib; otherwise the four new WebGL tests are skipped.

## Tests on the fixed build

- All new gtests, with WebGL; 61 gtests of the changed suites and 367 of APZ, WebRender and gfx: pass.
- The filter mochitests in headless mode, and the two new ones on an accelerated canvas: pass.
- Mochitests of `dom/canvas/test`: 3 of 137 fail (`test_capture_throttled`, `test_offscreencanvas_todataurl_stride`, `test_webgl_context_loss_gpu_process`), and the same 3 on `ipc`: no network and no WebGL.
- 7 WebGL mochitests (readPixels, pixel buffers, invalidateFramebuffer), APZ mochitests (59 tests), drawSnapshot and the iframe screenshot test: pass.
- Canvas reftests with `webgl.force-enabled`: all 328 pass, as on `ipc`. Without it the same 41 fail on both builds. `mach reftest` exits with 0 even then, so read the counts.
- Reftests of SVG filters (184) and printing (68), canvas crashtests (80): pass.

## New bugs found on the way

- Any page could crash its content process with a canvas filter of 20000 functions (stack overflow without a cycle). Fixed in 4849e332aead.
- Endless loop in `FindDoubleTapHandlerFor`. Fixed in 330dab19c007.
- macOS: a font path that isn't UTF-8 would crash on a null URL. Fixed in 4f01911ca522.
- Not fixed: surfaces or filters that use the same input many times still cost exponential time without a cycle. That hangs a process, no more.

## Changes that can be noticed

- Filter chains deeper than 500 nodes lose the deeper part. One SVG primitive can take several nodes, so an SVG filter with more than about 100 primitives in a row can be affected when it is drawn in software.
- Accelerated canvases now show feComponentTransfer tables with more than 2 values. These are drawn in software, so slower than before, when they were ignored.
- Windows: fonts on network shares are sent as data.

## Doubts

- Windows and macOS font code never ran. A font on a network share that OTS rejects would end the content process, because `ReadRawFont` treats that as an error.
- Local files are still open to a compromised process: any path on a drive, not only the font directories.
- 500 leaves about half of a 2 MB stack in an optimized build. Debug and sanitizer builds have larger frames and weren't measured.

## Merging

- With the branch of `sec-gfx` (at 61349fa92029) there is one conflict, in `dom/canvas/gtest/moz.build`: keep the lines of both.
- `review-commits` wasn't run, since the brief rules out codex and subagents.
- Copies of mine on aclank that can go: `sec-gfx2-old`, `sec-gfx2-winobj`, `sec-gfx2.t`, `sec-gfx2-old.t`.

## Review round

Branch `rev` of ~/tmp/ffperf-wk/sec-gfx2, on prime's 52d2dca9e088. "Repairs" names the commit on prime.

### Fixed

| Commit | What | Repairs |
| --- | --- | --- |
| 760fe0941df4 | A filter that is an input itself accepts filters without inputs (floods), as FilterInstance needs for an unused source graphic. No difference in optimized builds: a transparent flood and a missing input draw the same. Debug builds crashed on "missing input"; those assertions are gone, since a refused input makes null possible. | f4b091a146ae |
| 788478665921 | Filter graphs are rendered with a loop instead of recursion; limit 4096 instead of 500 filters; no more exponential work for rects, invalidation and deferred inputs | f4b091a146ae |
| 87ccff8b05c1 | A dependent surface is replayed 100 times at most; iframes can't draw the root of a snapshot | 07826abcc5bc |
| 6e6ab3c40f07 | RecvCheckAndClearWRDidRasterize and ScheduleForcedComposition don't wait for WebRender under sIndirectLayerTreesLock | older, next to 624d0c2cd26f |
| bec881fbd08d | A transfer table with one value divided zero by zero in software; now it's ignored, as in FilterSupport | older, next to dfee94abc0b7 |
| fba566875154 | Windows: device names (C:\COM1) aren't fonts | 077dcb943d7f |
| 70627a38de65 | macOS: leak of a CFString per font descriptor | older |
| ed58137c14a6 | ReplayRefusesFillWithUnknownPath crashed debug builds | c246e5d9e3a9 |
| 6a63cba24d9a | APZ gtests with a child process don't do that on Android | 657c628bc6c1 |
| da23d78982fa | WebGL commands with sizes that are too large fail instead of crashing the GPU process | older |

How the filter graphs work now: `RenderWithInputs` sorts the graph, passes the needed rects down from the last filter to the first, and renders in the opposite order, so `Render` finds its inputs in their caches. Only the tile filter still renders its input from its own `Render`, up to a depth of 100; deeper, it requests the whole tile before. A filter counts as having an unlimited output if finding out the exact rect would visit more than 256 filters. What still recurses per filter is small, which is why there still is a limit: destructor and `Invalidate` (at most 80 bytes per filter, measured) and the accelerated `Draw` (about 120 bytes at most, estimated from the code, so up to 480 KB for 4096 filters).

Both graphs of 4096 software filters in the gtests (a chain of functions, a chain of tiles) are drawn and freed with a stack of 320 KB and overflow one of 256 KB (optimized build). A worker always has 1 MB that JS can't use. On the main thread, a page that recurses as deep as it can leaves about 318 KB, so it could still crash its own content process with a filter near the limit. That takes intent, and hits the guard page.

This replaces what is said above about a limit of 500 filters and about exponential time.

### Real, but left

- `IsSupportedTextureFormat` in DrawTargetWebgl.cpp accepts UNKNOWN in release builds and counts 4 bytes per pixel. The surfaces are allocated with the same function, so nothing is read out of bounds. A list of allowed formats risks blank canvases.
- macOS font check: an empty PostScript name and files that aren't regular (/dev/zero) still pass, and sizes above 4 GB are cut to 32 bits. At most a hang as far as I can see, and nothing of it can be run here.
- Dependent surfaces can still be nested as deep as an attacker has tabs or iframes to nest; there is no limit on the depth, only on the replays.
- Leftovers without an effect: the check for trailing empty inputs in `FilterNodeSoftware::SetInput` is off by one, some `QueueParamTraits` specializations are unused, `ReadInto` with empty bounds has no caller.
- Commit messages that aren't quite right and weren't reworded: c6de590d38c0, 388ca701c81e, and "the 501st filter" in 788478665921 (it was the 502nd).
- Not mine: widget, updater and GMP (`platform`), WebRTCParent (`fe`).

### Wrong or overstated

- That refusing the source graphic's flood changes how honest SVG filters look: only debug builds noticed (assertion), see the first row.

### Tests

- On the finished branch, gtests (Moz2D, DrawTargetWebgl, APZ cycles, WebGL, Offscreen, WebRender): 120 run, 0 failures.
- Filter mochitests: 467 checks pass without acceleration; `test_filter_table_transfer` and `test_filter_long_chain` pass accelerated too.
- Reftests: SVG filters 184, canvas filters 30, printing 68; crashtests layout/svg 286, dom/canvas 80; drawSnapshot and iframe screenshots 26: all pass.
- SVG filter reftests with `gfx.webrender.svg-filter-effects=false` (everything through FilterNodeSoftware): 177 pass, 5 fail, the same 5 with the same number of different pixels on prime.
- WebGL mochitests: 2204 pass, 9 fail in 6 files. The same 6 files fail 9 times on prime (llvmpipe lacks the extensions, no AAC decoder).
- On the old sources, `FloodCanBecomeAnInputLate` and `TableTransferWithOneValue` fail, both `FilterGraphWithManyPaths` and `DependentSurfacesThatDrawTheNextOneTwice` hang (killed after 60 s), and 4 of 6 checks in `test_filter_long_chain.html` fail.
- `DeepestFilterChainFitsOnTheStack` and `DeepestChainOfTilesFitsOnTheStack` pass on the old sources too, where the limit was 500. They only guard the new limit.
- No test: the lock (6e6ab3c40f07) and the WebGL sizes (da23d78982fa) were only run through the existing tests. The Windows check was compiled, and tried by hand with Wine's `GetFullPathNameW`: C:\COM1, NUL, AUX, CON and lpt9: become `\\.\...`; ARIAL.TTF, console.ttf and com10.ttf stay local paths. The macOS change was never compiled.
- Not measured: stack use in debug and sanitizer builds.

### What can be noticed

- Filters with more than 500 nodes (SVG filters with more than about 100 primitives, long CSS filter lists) are drawn completely again, up to 4096 nodes.
- Filters in which more than 256 paths lead to the source may render more pixels than needed in software. The result is the same.

### Copies on aclank that can go

In ~/tmp/ffperf-wk: `sec-gfx2-o2`, `sec-gfx2-old`, `sec-gfx2-winobj`, `sec-gfx2.wine`, `sec-gfx2.{r,ra,rb,rbase,ro,stk,t}`, `sec-gfx2-old.t`.
