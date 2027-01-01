# layout-style (42 commits, 35 bugs)

File and line references: `/home/at/tmp/secaudit7-src` (b7849d4f0b61).

## Findings

### 1. `MiddleCroppingBlockFrame::Reflow` still reads the first line of an empty line list when the line was pushed (2025968 is incomplete)

Rating: **CONFIRMED** (assertion reproduced in the debug build). Severity guess: **low** ([PA]: only chrome documents and XUL documents; not reachable from web content). Upstream has the same code.

Original fix: bug 2025968, 80b2d8b2d19e, "Don't allow fragmenting a MiddleCroppingBlockFrame": `aStatus.Reset();` after `nsBlockFrame::Reflow`, and the label frame is reported complete.

Variant: `layout/generic/MiddleCroppingBlockFrame.cpp`, `MiddleCroppingBlockFrame::Reflow`:

    166      LinesBegin()->MarkDirty();
             ...
             nsBlockFrame::Reflow(aPresContext, aDesiredSize, aReflowInput, aStatus);
             ...
             aStatus.Reset();
    178      if (LinesBegin()->ISize() > sizeToFit) {

Root cause: the fix changes what is reported to the parent, but not what `nsBlockFrame::Reflow` did to this frame's own lines. With a constrained available block size the block can push its only line: `nsBlockFrame` → `PushTruncatedLine` (nsBlockFrame.cpp:5838) → `PushLines`, which moves it from `mLines` to the overflow lines property. `mLines` is then empty, `LinesBegin()` is the list's sentinel, and `LinesBegin()->ISize()` reads a field of an `nsLineBox` at the address of the `mLines` member, i.e. reads bytes of the frame as a line (and `MarkDirty()` at line 166 writes a flag bit there in the next pass or the next reflow). `UpdateDisplayedValue` (line 48) has the guard `LinesBegin() != LinesEnd()`; `Reflow` doesn't.

How it is reached: a XUL `<label crop="center" value="...">` (`MiddleCroppingLabelFrame`, nsCSSFrameConstructor.cpp ~4107) with `display: block; white-space: normal`, next to a float that takes the whole inline size, in a multicol container (or printed page) whose remaining block size is smaller than the float. `nsBlockFrame` moves the line below the float (`RedoNextBand`, push at nsBlockFrame.cpp:6058, since there is no block space left beside the float) and pushes it although it is the block's first line.

Reproducer: `/home/at/tmp/secaudit7/work/layout-style/mc.py` (`timeout 100 nice -n 10 python3 mc.py /home/at/tmp/secaudit7/ffdbg/firefox`, port 31040): builds in the browser window's document a `columns: 1; column-fill: auto; height: 100px; width: 300px` box with a `float: left; width: 100%` div of 80-120px and the label. Result: `Assertion failure: mCurrent != mListLink (running past end), at layout/generic/nsLineBox.h:752`. The stack in the log wasn't symbolized, so which of the two lines asserted is not known.

Refutation tried: the other subclass, the file name of `<input type=file>` (`MiddleCroppingBlockFrame` for `::-moz-file-content`), is always an inline-block inside the nsFileControlFrame block, which nsLineLayout reflows with an unconstrained available block size; the pseudo-element is `enabled_in = "chrome"`, so a page can't restyle it: not web reachable. With the default `white-space: nowrap` of cropped labels the line isn't pushed. No other user of `mLines.front()`/`back()`/`LinesBegin()->` in `nsBlockFrame.cpp` lacks the check.

Fix: `if (!mLines.empty()) { LinesBegin()->MarkDirty(); }` and stop the loop when `mLines.empty()`; or, which also keeps the text from disappearing, call `nsBlockFrame::Reflow` with a copy of the reflow input whose `AvailableBSize()` is `NS_UNCONSTRAINEDSIZE`, as the frame is meant to be unbreakable.

## Weak leads

- [PA] `nsScrollbarFrame::SetCurPos` (layout/xul/nsScrollbarFrame.cpp:238) uses `mSlider->GetPrimaryFrame()` after `scrollContainerFrame->ScrollbarCurPosChanged()`, whose own comment says that "'this' might be destroyed here"; its siblings have an `AutoWeakFrame`. No way found to destroy a frame synchronously there (the scroll's observers only post events), the same missing link as for `nsScrollbarButtonFrame::HandleButtonPress` and `nsSliderFrame::StartDrag` in the third audit. Worth a weak frame anyway.
- [PA] `AnimationTimelinesController::TriggerAllPendingAnimationsNow` walks the raw linked list `mDocumentTimelines` without a snapshot (callers: nsPrintJob.cpp:1406, nsDOMWindowUtils). No removal of a timeline during the walk shown.
- [WEB] `SheetLoadData`: the sheet thread's `mIsBeingParsed = true` shares a bitfield byte with flags that `Cancel()` writes on the main thread (`mIsCancelled`, `mIntentionallyDropped`), so a write can be lost; at most a failed `MOZ_RELEASE_ASSERT` or a load that isn't cancelled. `AllLoadsCanceled` also walks `mNext` off the main thread while `CoalesceLoad` can insert; the elements stay alive.
- [WEB] `FontFaceSet::GetReady` resolves the member `mReady` rather than a local strong reference: a null dereference at most.
- Hardening only: `SVGUtils::GetCanvasTM` (layout/svg/SVGUtils.cpp:310-330) has an unchecked `static_cast<SVGContainerFrame*>(aFrame->GetParent())`; only displayed frames get there today. `do_QueryFrame` would make it safe against the next 2029468.

## Every bug in the group

Every diff was read with `git show`, and the fixed function in the frozen tree. None was backed out without landing again.

| Bug | What it was | Verdict |
|---|---|---|
| 1736243 | SVG crash test only | complete, no variants found (the test has no code change; read with 2029411) |
| 2020190 | `FontFace::MaybeResolve` resolved its promise while scripts were blocked (a `then` getter ran at once) | complete, no variants found |
| 2021977 | `GetCharacterOffsetAtFramePointInternal` backed up over a flag ligature before the frame's start | complete, no variants found (the other loops over clusters and ligatures in nsTextFrame.cpp read too) |
| 2022026 | `nsFrameSelection::PageMove` used the scroll frame after a flush | complete, no variants found (also covered by an earlier audit) |
| 2023551 | range code made frames for suppressed white space and flushed in the middle of `getClientRects` | complete, no variants found |
| 2023599 | `Animation` resolved its `ready` and `finished` promises while scripts were blocked | complete, no variants found |
| 2023657 | accessible carets used the start and end frames after a layout flush | complete, no variants found (also covered by an earlier audit; backed out once, landed again as 3f42b60d5c04) |
| 2023927 | `EventHandler` decided from reflow counters, not a weak frame, whether its target survived the flush | complete, no variants found |
| 2024074 | runnable for the worklet thread kept a reference to the worklet's array of strings | complete, no variants found |
| 2024225 | `GetAnonymousRootElementOfTextEditor` could create a `TextEditor`, and so run script | complete, no variants found |
| 2024259 | post-refresh observer's action was called before the member that owns it was cleared | complete, no variants found |
| 2024361 | `SharedSubResourceCache::Result` held a raw pointer to the value | complete, no variants found |
| 2024420 | `calc()` node of a type that is `unreachable_unchecked` | complete, no variants found |
| 2024425 | `Element` didn't keep the PresShell alive over `EnsureReflowIfFrameHasHiddenContent` | complete, no variants found |
| 2025351 | `GeometryUtils` used frames after a flush | complete, no variants found |
| 2025361 | `attr()` on a pseudo-element used the wrong element | complete, no variants found (`UnbindFromTree`/`NodeWillBeDestroyed` only skimmed) |
| 2025968 | `MiddleCroppingBlockFrame` was fragmented | variant: see 1 |
| 2026282 | flush in `SMILCSSValueType::ValueFromString` | complete, no variants found |
| 2026287 | `ScrollContainerFrame` used after `CompleteAsyncScroll` | complete, no variants found (one weak lead: `nsScrollbarFrame::SetCurPos`) |
| 2026293 | `ScrollbarActivity` could run script while it started | complete with the fork's 450217b692fd, no variants found |
| 2026299 | `FontFace` promises resolved synchronously; owner kept alive after it was disconnected | complete, no variants found (one weak lead: `GetReady`) |
| 2026305 | row and column spans too big for the cell map's bitfields | complete, no variants found |
| 2027261 | later parts of a block-in-inline split were added to the sticky container | complete, no variants found (also covered by an earlier audit) |
| 2027423 | `@starting-style` rules put in the rule cache | complete, no variants found |
| 2028270 | loader's principal read off the main thread | complete, no variants found (one weak lead: `SheetLoadData` flags) |
| 2028288 | `nsRangeFrame::TickMarks` held a content list | complete, no variants found |
| 2029041 | visited style copied into shallow clones without taking a reference | complete, no variants found |
| 2029064 | a cancelled font loader stayed in the font set that had registered it | complete, no variants found |
| 2029401 | raw `EditorRawDOMPoint` used after DOM changes | complete, no variants found (all raw points and ranges in editor/libeditor read) |
| 2029411 | SVG rendering observers registered on a continuation | complete, no variants found |
| 2029446 | frames and re-entrant hash table in svg-glyphs documents | complete together with 2074167 (keeps a document made by a nested call), no variants found |
| 2029468 | display lists built for NONDISPLAY frames (drag images of a range) | complete, no variants found (one hardening idea: `GetCanvasTM`) |
| 2029699 | cached inline background data outlived a change of PresShell during painting | complete, no variants found |
| 2029708 | raw table cell pointer held over a selection change in `TakeFocus` | complete, no variants found |
| 2030115 | list of font preferences in `StaticPresData` read and extended on several threads | complete, no variants found |

Not done: no fuzzing, because the builds with this tree's code (`ffasan`, `ffdbg-new`) weren't ready by 13:05 on 2027-01-01 and the load was near 200. `EventStateManager.cpp` near lines 2885, 3041 and 6276 was read only in part, since earlier audits covered it.
