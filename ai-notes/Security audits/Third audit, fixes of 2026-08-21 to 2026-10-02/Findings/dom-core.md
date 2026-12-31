# Variant analysis, third audit: dom-core

Tree: `/home/at/tmp/secvar2-src` (HEAD 3e6740940888). "Upstream" is `origin/main` of the main checkout. Test browser: `~/tmp/ffperf-wk/b12/obj-perf/dist/bin/firefox` (2026-12-26, has the fix 053f0d31f95b of bug 2061327). Scratch files: `/home/at/tmp/secaudit3/work/dom-core/`.

## Findings

### 1. HTMLImageMapAccessible::UpdateChildAreas drops an aria-owned subtree without the aria-owns cleanup

**Rating:** CONFIRMED (reproduced: a defunct accessible is inserted into the tree again and the content process crashes; the control page survives). The use-after-free consequence is by analogy with 2061327 and was not shown.

**Severity guess:** moderate to high. The state is the one that 2061327 (sec-high, UAF) describes. I only saw a null pointer crash. Needs accessibility to be active in the content process.

**Original fix:** bug 2061327, 053f0d31f95b "Uncache subtree of hidden accessible when it is coalesced". A subtree was shut down while raw `LocalAccessible*` keys of it stayed in `DocAccessible::mARIAOwnsHash`.

**Variant:** `accessible/html/HTMLImageMapAccessible.cpp`, `UpdateChildAreas` (line 39), removal loop:

```cpp
    LocalAccessible* area = mChildren.ElementAt(childIdx);
    if (nsLayoutUtils::GetPrimaryOrAreaImageFrame(area->GetContent())) {
      continue;
    }
    mt.BeforeRemoval(area);
    RemoveChild(area);
```

The loop assumes that every child is an `<area>`. An image map accessible also accepts children through `aria-owns` (`LocalAccessible::IsAcceptableChild` rejects only option and optgroup).

**Path:** `<img usemap=#m aria-owns=c>`, where `c` has a role and `display: contents` (so no primary frame) and contains elements which have `aria-owns` themselves. `map.append(area)` -> `nsImageMap::UpdateAreas` -> `nsAccessibilityService::UpdateImageMap` -> `UpdateChildAreas`. `c` is removed with neither `UncacheChildrenInSubtree` nor a cleanup of `mARIAOwnsHash`. At the next tick `NotificationController::ProcessMutationEvents` calls `ShutdownChildrenInSubtree(c)`. The nested owners are shut down, and their stale raw keys stay in `mARIAOwnsHash`. `DocAccessible::UnbindFromDocument` only has `MOZ_ASSERT(!mARIAOwnsHash.Contains(aAccessible), ...)`.

**Test:** `a11y/imap2.html` with `a11y/v.steps`. After the append, the accessibles of `c` and its descendants are gone although the elements are still displayed. After GC/CC and adding 400 empty `<div role=group>`, the content process gets SIGSEGV (two of two runs). Stack: `SerializeAcc` (DocAccessibleChild.cpp:56, null `mDoc` of a defunct child) <- `InsertIntoIpcTree` <- `ShowEvent` <- `HandleAccEvent` <- `ProcessMutationEvents` <- `WillRefresh`. So a defunct accessible was inserted below an unrelated new div. The page uses plain DOM operations; the GC/CC was forced from a privileged script.

**Refutation tried:** the control `a11y/imap2c.html` with `c.steps` (`c` is `display: block` and goes through `DocAccessible::ContentRemoved`) survives all steps, no empty div gets a child, and the owned element goes back to its place.

**Upstream:** same file, byte for byte.

**Suggested fix:** skip relocated children in the loop (`if (area->IsRelocated() || nsLayoutUtils::GetPrimaryOrAreaImageFrame(...)) continue;`), or remove them with `mDoc->ContentRemoved(area)`. The insert loop below indexes `mChildren` by area number and is safe only while owned children come last; keep that order. As hardening, drop the `mARIAOwnsHash` entry in `UnbindFromDocument` instead of only asserting.

### 2. The custom clipboard container carries internal flavors past the flavor filter [CP]

**Rating:** CONFIRMED (every link read; I didn't run it). `frontend-extensions-devtools.md`, finding 3, reports the same path independently and ran both ends of it (packing in the content process, and `onDrop`), so count this as one finding.

**Severity guess:** low to moderate. Needs a compromised content process, a drag by the user from the page to a bookmarks view, and a later click on the bookmark.

**Original fix:** bug 2058417, 079a730afd38 "Use the normalized format consistently in DataTransfer::SetDataAtInternal". Web content could set internal `x-moz-*` types.

**Variant:** `dom/events/DataTransfer.cpp`, `FillInExternalCustomTypes(nsIVariant*, uint32_t, nsIPrincipal*)` (line 1886), which at line 1905 calls `SetDataWithPrincipal(format, variant, aIndex, aPrincipal)` for each type embedded in the container, without `PrincipalMaySetData`.

**Path:** `nsContentUtils::IPCTransferableDataItemHasKnownFlavor` (dom/base/nsContentUtils.cpp:10383) accepts the container `application/x-moz-custom-clipdata` and doesn't look inside. A compromised child can therefore supply `text/x-moz-place` to a drag session in the parent. In Places (`browser/components/places/content/controller.js`, `onDrop`) `externalDrag` stays false for a flavor that starts with `text/x-moz-place`, so a `javascript:` bookmark is saved without the dialog for external drags.

**Refutation tried:** looked for a second check between the container and Places; found none. `PrincipalMaySetData` is called only by the `setData`/`mozSetDataAt` paths, which run in the child here.

**Upstream:** `DataTransfer.cpp` is identical.

**Suggested fix:** in that loop, skip types for which `!PrincipalMaySetData(format, variant, aPrincipal)`. Real external drags use the system principal, and add-ons keep `text/x-moz-place`.

### 3. Null dereference in CrossShadowBoundaryRange::ContentWillBeRemoved

**Rating:** CONFIRMED (reproduced with a small page and a control; found by a fuzzer first).

**Severity guess:** low, denial of service of the tab. Only null pointer reads seen. Default prefs.

**Original fix:** bug 2045402, 7e33c0fa59a1 (offsets of cross-shadow selections after a mutation). The fix is right; this is another error in the same function's neighbourhood.

**Variant:** `dom/base/CrossShadowBoundaryRange.cpp`, `ContentWillBeRemoved` (line 118):

```cpp
      if (aChild == aBoundary.Ref()) {
        return Some(
            RawRangeBoundary::FromChild(*aChild, TreeKind::FlatForSelection));
      }
```

`RangeBoundaryBase::FromChild` returns an unset boundary if the child has no parent in the flat tree. `DoSetRange` (line 191) then stores one boundary without a container, and `UpdateCommonAncestor` passes it to `GetClosestCommonShadowIncludingInclusiveAncestor`, which dereferences it.

**Path (`csbr/slot.html`):** select from light DOM text to `(slot, 1)`, where the slot in a shadow root shows its fallback children. Append a node to the host, so the slot is filled and the fallback children leave the flat tree. Then `slot.firstChild.remove()` crashes: `GetParentOrShadowHostNode` <- `GetClosestCommonShadowIncludingInclusiveAncestor` <- `UpdateCommonAncestor` <- `ContentWillBeRemoved` <- `RemoveChildNode`. The control `csbr/slotc.html`, without the append, survives.

**Upstream:** same code.

**Suggested fix:** if a new boundary isn't set, call `mOwner->ResetCrossShadowBoundaryRange(ResetCommonAncestorIfInAnySelection::Yes)` and return, as the branches above it do.

## Weak leads

- `BrowserParent::RecvInvokeDragSession` [CP]: `aSourceWindowContext` and `aSourceTopWindowContext` come from the child and are stored without a check that they belong to it (`WindowContext`'s `ParamTraits` only checks that the group is known to the process). `nsContentUtils::CheckForSubFrameDrop` and `ContentAreaDropListener.canDropLink` rely on them, so a compromised subframe can hide that a drag came from a subframe. Low value. Fix: require that the source belongs to `Manager()`, and compute the top context in the parent.
- `BrowserParent::RecvInvokeDragSession` also reads `mFrameElement->OwnerDoc()` without a null check; `BrowserHost::DestroyComplete` clears the element while messages can still arrive. Null dereference in the parent. Read only.
- `BrowserParent::RecvUpdateDropEffect` [CP] takes the drag action from any child, not only from the drop target.
- `AsyncEventDispatcher::RunDOMEventWhenSafe(nsINode&, WidgetEvent&)` wraps an unowned `nsPresContext*` in `MOZ_KnownLive`, and `Event::mPresContext` is only a `WeakPtr` since bug 1931692. The one caller (`textInput` in `EditorBase.cpp`) passes the pointer on after script but never dereferences it, so there is no bug today. A `RefPtr` there costs nothing.
- `LocalAccessible::DispatchClickEvent` reads `mContent->OwnerDoc()` after it dispatched `touchstart`; `Shutdown()` clears `mContent`, so a handler with a nested event loop could cause a null dereference. Read only.
- `TextLeafRange::SetSelection` reads `mStart.mAcc->AsLocal()->Document()` after `ScrollIntoView`, with a raw `mAcc`. No way found to free the accessible in between.
- SimpleDB (2059222) [CP]: the fix rejects only NUL. On Windows a `:` in the name selects an NTFS alternate data stream (`foo:bar.sdb` creates the file `foo`), which gets past the `.sdb` usage filter in the same way; `nsLocalFile::AppendInternal` doesn't reject `:`. `dom.simpleDB.enabled` is false by default. Not tested on Windows.
- `CharacterData::CheckTextIsOnlyWhitespace` and `TextStartsWithOnlyWhitespace` scan with an unclamped offset behind a debug-only assertion (the sink of 2045402).
- `nsCSSPropertyIDSet::AssertInSetRange` is only a diagnostic assertion, which is off in this fork (the sink of 2068460).
- `PointerLockManager::SetLockedRemoteTarget`: `Suppress()` can run `dragend` handlers of the chrome between the check and the raw static assignment. No path found that destroys the `BrowserParent` there.
- `nsAutoMutationBatch` keeps raw `mObservers[].mObserver` and `mBatchTarget` (sibling of 2028727); not traced.
- 2064287 left the report's other root causes: `AllocPFilePickerParent` has no user activation check, and `FilePickerParent::RecvOpen` [CP] takes `aDisplayDirectory` from the child.
- 2067254 [CP]: the source URL of clipboard data is written by the child, so a compromised child can forge or omit it.
- `Notification` (2067657): an icon load that ends after the page was frozen can still show a notification. Behavior only.
- `MFCDMParent` handlers check `mIsInited` only with `MOZ_ASSERT`.
- `HTMLImageMapAccessible::UpdateChildAreas`: removed areas never get `RemoveDependentIDsFor`, so their relation providers keep the elements alive. A leak only.

## Table

| Bug | What it was | Result |
|---|---|---|
| 105707 | buffer bound in the xpcshell REPL | not security |
| 2023927 | stale frame while a click is dispatched | complete, no variants found (`DispatchClickEvents` uses `AutoWeakFrame`; `TouchManager` and `PositionedEventTargeting` not read closely) |
| 2028231 | WeakRef to a collected wrapper | complete as far as seen; read only the diff and the test |
| 2028727 | raw target in the animation mutation batch | complete; weak lead on `nsAutoMutationBatch` |
| 2045402 | stale offsets of cross-shadow selections | complete (six fuzzer runs of 8,000 steps found no wrong offset); variant: see 3 |
| 2055750 | roles that are only valid on documents | complete, no variants found |
| 2056767 | order of accessibility shutdown | complete, no variants found |
| 2057292 | static checker missed some refcounted types | complete; read the diff and about 60 unusual `MOZ_KnownLive` uses plus the boundary annotations in the .cpp files of `dom/base`, `dom/html` and `dom/events`; one weak lead |
| 2058417 | web content could set internal drag types | complete; variant: see 2 |
| 2059222 | NUL in SimpleDB names | weak lead (`:` on Windows) |
| 2059230 | Web Serial sharing state came from the child | complete as far as the diff was read |
| 2059631 | test for the clipboard flavor filter | complete, test only; see 2 for what the filter doesn't look into |
| 2060764 | DocAccessibleParent under the wrong embedder | complete, no variants found |
| 2061327 | stale keys in the aria-owns table | complete for its path; variant: see 1 |
| 2061784 | synchronous calls on an overlapped serial handle | complete; all I/O calls in `dom/webserial` and the output report of `WindowsGamepad.cpp` read, not run on Windows |
| 2064287 | drag start without a real gesture | complete for its path; weak leads |
| 2067254 | source URL of clipboard copies | feature; weak lead |
| 2067436 | viewport cache on something that isn't a document | complete, no variants found |
| 2067571 | RP ID claims of extensions | complete, no variants found |
| 2067657 | notification actor gone after freeze | complete, no variants found |
| 2067973 | PWebBrowserPersistDocument messages out of order | complete, no variants found (sweep of assertion-only checks in parent actors) |
| 2068337 | uninitialized member in ReportingHeader | complete, no variants found (the members without an initializer in the CSP, SRI, ReferrerInfo and ResourceHasher classes are set in the constructors; `TrustedTypePolicy` and `Feature` not checked) |
| 2068404 | raw document pointer while script runs | complete, no variants found |
| 2068422 | fullscreen element of an orphaned subdocument | complete, no variants found |
| 2068460 | keyframes changed during iteration | complete, no variants found; weak lead |
| 2069400 | test for invalid remote drags | complete, test only; weak leads in the same handler |
| 2069944 | WebGPU semaphore destroyed on the wrong device | complete, no variants found; the report isn't public, so judged from the diff. The other functions that take a device and a queue go through wgpu's own checks |
| 2072101 | raw accessibles held over calls | complete; the Windows, ATK and Mac wrappers and `DocAccessibleChild` methods that can run script were read, nothing found that uses the accessible afterwards; not run on those platforms |
| 2074208 | image observers changed during iteration | complete, no variants found |

None of these bugs ends in a backout.

## Checked and refuted

- Raw `nextEvent` across `DropMutationEvent` in `CoalesceMutationEvents`: needs a hidden subtree whose owned children weren't uncached, which only finding 1 creates.
- `ReplaceText`, `InsertText`, `DeleteText` and `CutText` of `HyperTextAccessible` run on a raw pointer, but use only a strong local `editorBase` once script can run.
- `LocalAccessible::SelectAll` iterates with raw pointers while `SetSelected` can move focus, but no message from the parent reaches it in a content process.
- `ClearCustomElementData` in the sanitizers can't run on an element whose reaction is running.
- External textures in WebGPU: buffer offsets and strides from the child end in release assertions of `Span` and `CheckedInt`.

## Not covered

- `dom/midi` beyond the list of known leads; there is no `dom/webusb` in this tree.
- Windows, macOS and Android code was only read.
- Finding 1: whether the use-after-free of 2061327 is reachable before the null pointer crash.
