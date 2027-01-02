# layout-style (fifth audit)

Tree: `/home/at/tmp/secaudit4-src` (15afc8cb2a25). Scratch and reproducers: `/home/at/tmp/secaudit5/work/layout-style/`.

## 1. A worker's CSP `font-src` is still not applied to fonts from the font cache or to `data:` fallback sources

**Rating: CONFIRMED (reproduced in the optimized build).** Severity guess: low. It is a CSP bypass without a network request: the font is either one that a document of the same principal already loaded in this process, or `data:` bytes that the worker's own script already has.

**Original fix:** bug 2044612, f50d71eff145. Font loads of a worker's `FontFace` were made without the worker's `ClientInfo`, so `LoadInfo::GetPolicyContainer()` returned null and the worker's CSP wasn't checked. The fix passes `*mClientInfo` in `FontFaceSetWorkerImpl::StartLoad` only.

**Variant:** `layout/style/FontFaceSetWorkerImpl.cpp`, two other functions still make a LoadInfo with a principal but no node and no ClientInfo:

- `FontFaceSetWorkerImpl::IsFontLoadAllowed`: `net::LoadInfo::Create(mWorkerRef->Private()->GetLoadingPrincipal(), principal, nullptr, nsILoadInfo::SEC_ONLY_FOR_EXPLICIT_CONTENTSEC_CHECK, nsIContentPolicy::TYPE_FONT)`
- `FontFaceSetWorkerImpl::CreateChannelForSyncLoadFontData`: `NS_NewChannelWithTriggeringPrincipal(aOutChannel, aFontFaceSrc->mURI->get(), mWorkerRef->Private()->GetLoadingPrincipal(), ...)`

**Path 1 (cache):** `FontFace.load()` in the worker -> `gfxUserFontEntry::DoContinueLoad` on the main thread -> `DoLoadNextSrc(true)` -> `gfxUserFontSet::UserFontCache::GetFont`, which calls `IsFontLoadAllowed` "to prevent cache poisoning. E.g. a.com loads a font into the cache but b.com has a CSP not allowing any fonts". Without a client there is no policy, so it always allows. The cache key contains the URL, the principal, private browsing, the family name and the descriptors, so the page must have loaded the same URL under the same family name.

**Path 2 (`data:` as a later source):** the first source fails after it started -> `LoadNextSrc` -> `DoLoadNextSrc(false)` -> `SyncLoadIsOK()` -> `SyncLoadFontData` -> `CreateChannelForSyncLoadFontData`. A `data:` URL as the first source goes through `StartLoad` and is blocked correctly.

**Reproducer:** `python3 run.py --wait 12 w/wf.html` in the scratch directory. With `font-src 'none'`: `fresh: NetworkError | docfont: LOADED | datafirst: NetworkError`. With `font-src 'self'`: `datafirst2: NetworkError | datafallback: LOADED`. Control: with `gfx.downloadable_fonts.disable_cache=true`, `docfont` is blocked too.

**Refutation tried:** the document's version (`FontFaceSetDocumentImpl`) passes `mDocument` and is right; `StartLoad` can't be skipped for a network source; no other caller checks the policy.

**Where:** upstream `origin/main` has the same code. All platforms. [WEB], for a site whose worker has a stricter CSP than its page.

**Fix:** pass `Some(*mClientInfo)` in both functions, and return false / `NS_ERROR_CONTENT_BLOCKED` if `mClientInfo` is empty, as `StartLoad` does. Both already hold `mMutex`.

## 2. `stretch` as a minimum or maximum block size is read as a length (only with prefs that are off by default)

**Rating: CONFIRMED as a bug (reproduced in the debug build with two prefs switched on), but not reachable with the default prefs.** Severity: none today; a type confusion on web content as soon as either pref is switched on.

**Original fix:** bug 2045609, a6484ea74f38. When the text run of the `...` ellipsis couldn't be allocated, `mStyle.AsString()` was called although the style's variant was `Ellipsis`. In release builds nothing checks the variant: `AsString()` and all the other `AsX()` of the unions that cbindgen generates only have a `MOZ_DIAGNOSTIC_ASSERT`, which is off here.

**Variant:** `nsIFrame::ComputeSize`, `layout/generic/nsIFrame.cpp:7171-7180`:

```cpp
const nscoord transferredMinISize =
    isAutoMinBSize ? 0
                   : ComputeISizeValueFromAspectRatio(
                         aWM, aCBSize, boxSizingAdjust,
                         minBSizeCoord->AsLengthPercentage(), aspectRatio);
```

and the same with `maxBSizeCoord`. `nsLayoutUtils::IsAutoBSize` returns false for `stretch` and `-webkit-fill-available` if the containing block has a definite block size. These variants have no payload, so `AsLengthPercentage()` reads whatever bytes are there. A `LengthPercentage` can hold a tagged pointer to a `calc()` node.

**Path:** an element with `aspect-ratio`, an indefinite inline size and `min-height: stretch` or `max-height: stretch`, in a container with a definite height.

**Reproducer:** in the scratch directory, `python3 run.py --dbg --wait 6 --pref layout.css.stretch-size-keyword.enabled=true --pref layout.css.webkit-fill-available.all-size-properties.enabled=true sz.html` gives `Assertion failure: IsLengthPercentage()` in `ServoStyleConsts.h`.

**Refutation tried:** both prefs are `false` in `StaticPrefList.yaml` here and in `origin/main`, and no other pref file sets them. What is on by default is safe: `height: -webkit-fill-available` is resolved before that code, and `-moz-available` in a minimum or maximum counts as auto. A fuzzer for sizing keywords (`t/sz2.html`, 815 documents, default prefs, debug build) hit nothing.

**Where:** upstream `origin/main` has the same code. All platforms, [WEB] once a pref is on.

**Fix:** resolve `stretch` first, as the later code in the same function does with `nsLayoutUtils::ComputeBSizeValueHandlingStretch`. Not urgent, but it has to come before either pref is switched on.

## Weak leads

- `css::Loader::ParseSheet` runs on StreamLoader's task queue and writes the bit-field `SheetLoadData::mIsBeingParsed`, which shares a word with `mIsCancelled` and others that the main thread writes; an update can be lost. `AllLoadsCanceled` walks `mNext` there while `CoalesceLoad` relinks it on the main thread. I found only a wrong load status as an effect, nothing about memory. (near bug 2045198)
- `AbsoluteContainingBlock::Reflow` (`layout/generic/AbsoluteContainingBlock.cpp:877-1062`) keeps pushed frames in the local list `newPushedAbsoluteFrames` while it reflows more children. If the reflow of a later child destroyed the placeholder of such a frame, `RemoveFrame` would not find the frame in a child list (only a `MOZ_ASSERT`), would destroy it anyway, and the dangling pointer would then go into `mPushedAbsoluteFrames`. I found no way to destroy a placeholder there, and the assertion never fired in the fuzz runs. Poisoned frames would make it a safe crash.
- `DashedCornerFinder::FindBestDashLength` (`layout/painting/DashedCornerFinder.cpp:303-311`) has the mistake of bug 2045614: when `GetCountAndLastDashLength` fails for `j > 0`, it goes on with uninitialized `count` and `actualDashLength`. They are only compared, so the worst case is a wrong dash length. With the code extracted into a test program (`dash/`), it never failed for `j > 0` in 183,897 combinations of widths and radii. Upstream has the same code. Fix: treat a failure as "too many segments" (`lower = dashLength; dashLength = (upper + lower) / 2; continue;`).
- `AccessibleCaretManager::SelectMoreIfPhoneNumber`: at most a null dereference, behind `layout.accessiblecaret.extend_selection_for_phone_number`.
- With accessibility on, `nsIFrame::Destroy` can reach `PresShell::GetAnchorPosAnchor` in the middle of a restyle, which breaks its debug assertion `mLazyAnchorPosAnchorChanges.IsEmpty()`. It only reads live frames; a release build can miss an anchor.

## Functional bugs, not security

- **A static page without a script crashes its tab (null dereference).** `AnchorPositioningUtils::ReassembleAnchorRect` (`layout/base/AnchorPositioningUtils.cpp:1675-1704`) follows the anchor's fragments with `GetNextContinuationOrIBSplitSibling`, but the containing block's with `GetNextContinuation`. If a block splits an inline anchor, the anchor's last part can lie in an earlier column than the overflow of that block. The containing block then runs out of fragments first, and `InkOverflowSize(nextCb)` is called with null. Always a read at address 0x58, so it's safe. Reproducer: `python3 run.py --wait 8 anc.html`; the page is

  ```html
  <div style="columns:2"><div style="contain:layout"><span style="anchor-name:--a"><div style="height:400px">x<div>x<div style="height:700px"></div></div><div style="height:60px"></div></div></span><div style="position:fixed;position-anchor:--a"></div></div></div>
  ```

  It also crashes the released Firefox 162.0.2, and `origin/main` has the same code. Smallest fix: `while (next && nextCb)`. The loop over `prev` and `prevCb` above it has the same shape, but I have no page that breaks it.
- **A few hundred column fragments freeze the tab.** When a block that spans many columns gets a small fixed height, each column moves all the later fragments to the next column (`nsOverflowContinuationTracker::Insert`, `layout/generic/nsContainerFrame.cpp:2577-2647`), and each move goes through the whole list and its chain of continuations. One reflow takes 0.4 s with 250 fragments and 9 s with 500, so doubling the count makes it about 25 times slower. Reproducer: `python3 run.py --wait 25 oc.html`. Released Firefox 162.0.2 needs 0.3 s and 4 s, so upstream's simplification of 17 December (2e5d3e81cb1b) didn't cause it, though it may have made it slower. `origin/main` has the same code. 10 of the 11 hangs in the optimized fuzz run below were in this merging of lists.
- **The editor deletes text that the user didn't select.** `HTMLEditor::ReplaceWhiteSpacesData::operator+` (`editor/libeditor/HTMLEditorNestedClasses.h:2051-2053`) passes `aOther.mReplaceEndOffset`, an offset, for the constructor's `aReplaceLength`. So when white space on both sides of the caret is normalized, too much after it is replaced. In `aaaaaaaaaaaa&nbsp; &nbsp; bbbbbbbbbbbbbbbbbbbb` with the caret at offset 14, Shift+Enter leaves 8 of the 20 b's. `insertImage` and `insertHorizontalRule` do the same to similar text. Reproduced in the optimized build: `python3 run.py --wait 6 ws.html`. No memory effect, because the length is clamped. Upstream has it too. Fix: pass `aOther.mReplaceEndOffset - mReplaceStartOffset`.
- `EditorLineBreakBase::operator==` (`editor/libeditor/EditorLineBreak.h:336`) has `return mOffsetInText == mOffsetInText;`, so two line breaks in one text node always compare equal. It should compare with `aOther.mOffsetInText`. Upstream has it too. I didn't look for an effect.

## The bugs of this group

I read all 14 diffs. All of them are on `origin/main`, and none was backed out.

| Bug | What it was | Result |
|---|---|---|
| 2044612 | font loads of a worker didn't use the worker's CSP | variant: see 1 |
| 2045181 | the line cursor for queries wasn't cleared in `PushLines` | complete, no variants found (read the users of the line cursors and iterators) |
| 2045198 | `OutermostSheet` walked up the parent sheets off the main thread | complete, no variants found; first weak lead is near it |
| 2045394 | the primary frame of a frameset's child was overwritten when fixed-position frames are replicated | complete, no variants found (read every `SetPrimaryFrame` caller, and the registration and removal of container query, sticky and anchor frames) |
| 2045405 | `PresShell::CompleteMove` kept a raw ancestor limiter | complete, no variants found (read the callers of flush, focus and scrolling in layout/base, layout/generic, layout/forms, dom/events and dom/base; of layout/xul the popup manager, the scrollbar parts, the splitter and the tree body) |
| 2045413 | an image map kept the frame of an `area` that was removed inside another element | complete, no variants found |
| 2045606 | a fragmented block with `content-visibility` skipped its layout | complete, no variants found (block, flex and grid all check for a continuation; other containers don't skip) |
| 2045609 | wrong variant read after an ellipsis text run failed | complete; the same kind of mistake: see 2 (went through about 210 unchecked union casts in layout) |
| 2045610 | `AccessibleCaretManager` kept a raw frame over `NotifyIME` | complete, no variants found (same callers as 2045405) |
| 2045611 | removing a child left ruby containers of mixed types | complete, no variants found. Read: the removal path, and the insertion of table captions. Only fuzzed: insertion and reflow for the other table parts, MathML, multicol, fieldset, details and first-line |
| 2045612 | the saved state was freed while a form control restored it | complete, no variants found (custom elements, scroll frames, `CaptureHistoryState`, the save functions of form controls) |
| 2045614 | uninitialized results in `DottedCornerFinder` | same mistake in `DashedCornerFinder`, without a memory effect: see the weak leads |
| 2045619 | composition offsets beyond the end of a split text node | complete, no variants found; the wrong clamp in `CompositionTransaction::DoTransaction` is functional only and was in the third audit |
| 2047718 | a range wasn't checked again after the DOM changed | complete, no variants found; the variants that I tried in both builds fail safely |

## The fork's own changes

I read the fork's commits to layout, style sheets, selector matching and invalidation, and found no security problem. The incremental rebuild of the cascade data (78b501c645f6) keeps its own reference to each sheet's contents, so nothing dangles. I read about two thirds of that diff. For 1b5e1b64fed2, 9f1453a9a01e and dbd2baae8eab (`:has()` invalidation) I only checked that they add no unsafe code.

## Fuzzing

All with one headless browser and pages from a local server. `fz.py START [--opt]` runs them; `PAGE` selects the page.

| Page | Build | Documents | Result |
|---|---|---|---|
| `t/f.html` (layout) | debug | 1824 | 10 crashes, all debug assertions without a memory effect |
| `t/f.html` with accessibility on | debug | 3202 | about 14 crashes, the same kind |
| `t/f.html` | optimized | 1588 | no crash, no hang |
| `t/ed.html` (editor) | debug | 2962 | about 575 crashes, all debug assertions; the most frequent are `HTMLEditor.cpp:6191` (189) and `HTMLEditorInsertParagraphHandler.cpp:1471` (143), and 40 come from `operator+` above. No out-of-range access |
| `t/ab.html` (nested absolute frames in fragmented containers) | debug | 320 | about 20 crashes, all debug assertions |
| `t/ab.html` | optimized | 1098 | 2 real crashes, both the null dereference in `ReassembleAnchorRect` above. No access to freed or poisoned memory. |

The optimized run of `t/ab.html` also reported 12 stuck documents, and 10 more as crashed whose processes my runner had killed or never started. I ran these 22 again, one at a time: 11 hung and 11 finished. 10 of the hangs were in the merging of lists described above. The other (seed 1633) creates columns in `nsColumnSetFrame::ReflowColumns` without end while its memory grows by more than 100 MB a second; that is probably the known endless layout with a multicol box in an absolutely positioned one (item 70 of the known list).

Not covered: printing and paged mode, and the editor page with the optimized build.
