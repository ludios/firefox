# layout-style

Test pages and scripts are in `/tmp/secvar/work/layout-style/`.

## Findings

### 1. An autofill preview in a `<select>` still tells the page which option was picked, before the user accepts

- Rating: CONFIRMED for the measurement (optimized build, real preview state); the popup that normally triggers the preview was not driven end to end.
- Severity guess: low to moderate. It leaks saved address and card data (country, state, card type, expiry month) when the user only highlights an autofill entry. The page needs a form that autofill recognizes and a user who opens the popup.
- Original fix: bug 2098817, 7b276a628b7c, forces `font-family: system-ui !important` on `select:-moz-autofill-preview`, so that the page's fonts can't make the previewed text measurable. The same idea for `textarea`: bug 2088015, 87a1e4215a2a.
- Where: `layout/style/res/forms.css:249`:

      select:-moz-autofill-preview {
        font-family: system-ui !important;
      }

  Nothing fixes the block size of the label. With an auto height, glyphs that `system-ui` doesn't have come from fallback fonts, whose ascent and descent change the height of the `<select>`.
- Path: `FormAutofillHandler.sys.mjs` picks the option with `matchSelectOptions`, which compares the saved value with `option.value` as well as `option.text`, then sets `element.previewValue = option.text`. So the page chooses the previewed text freely: `<option value="US">a`, `<option value="JP">` + a CJK character, and so on. `HTMLSelectElement::SetPreviewValue` puts that text in the label; the page reads `getBoundingClientRect().height`.
- Measured (`prev.html`, `mar.py`; font-size 100px; `previewValue` and `autofillState = "preview"` set by a privileged frame script, sizes read by the page): height 127 for Latin, Arabic and Devanagari, 139 for a CJK character, 131 Thai, 151 Hangul, 128 emoji, 288 Tibetan. That is 6 classes with one character each; mixed texts may give more.
- `textarea`: `scrollHeight` also changes with the script of the previewed text (121 to 282), because `::-moz-text-control-preview` only has `overflow-inline: clip`. There the text is the user's own, so it reveals only the script. `input` is fine.
- Refuted how: the width doesn't leak (it comes from the longest option), nor does `input`. A page-set `line-height` doesn't remove the difference.
- Fix, tested as an extra agent sheet, all heights and the baseline then stay the same: `select:-moz-autofill-preview::-moz-select-content { line-height: 1.2 !important; block-size: 1.2em !important; }` and `::-moz-text-control-preview { line-height: 1.2 !important; overflow: clip !important; }`.

### 2. Printing a page with an absolutely positioned table crashes the content process (release assertion); the fix was reverted twice

- Rating: CONFIRMED (optimized build: content process exits with signal 11 while printing; debug: `Assertion failure: !kidStatus.IsInlineBreakBefore() (CanBreakBefore should prevent this from happening)`).
- Severity guess: low as a vulnerability (deliberate release assertion), but it hits ordinary pages, so it matters for stability. Before the assertion the ignored status left a half-reflowed subtree.
- Original fix: bug 2102306, ecdce10ec3a0 (abspos must not report break-before; the check became `MOZ_RELEASE_ASSERT`).
- Where: `layout/generic/AbsoluteContainingBlock.cpp:996` (assertion), `layout/tables/nsTableWrapperFrame.cpp`, `nsTableWrapperFrame::Reflow` (missing propagation).
- Path: `ShouldAvoidBreakInside`/`CanBreakBefore` look at the frame they are called on. For a table only the wrapper is absolutely positioned. The inner table, row group and row frames still see `mIsTopOfPage == false`, and return break-before (`nsTableFrame::ReflowChildren`, `nsTableRowGroupFrame::SplitRowGroup`, `nsTableRowFrame::Reflow`); the wrapper passes it on to `AbsoluteContainingBlock::Reflow`.
- Reproducer (print it): a 100px block, then `position: relative` with a tall `table{position:absolute; top:600px; break-inside:avoid}` that doesn't fit the page.
- Upstream: bug 2103842 has the fix (1129af0c23ef, "Fix break propagation on abspos tables"), landed 2026-12-12 and 2026-12-16 and reverted both times (3420a45d1cd3, 4f7a12d6d167, because of non-fatal assertions in two tests). The tree has the new release assertion but not this fix.
- Fix: take the hunk of 1129af0c23ef: in `nsTableWrapperFrame::Reflow`, `if (!CanBreakBefore(aOuterRI)) innerRI->mFlags.mIsTopOfPage = true;`.
- Refuted how: printed the same page with a `div` instead of the table, without `break-inside: avoid`, and with the containing block at the top of the page: no crash. `p1.html` (table) and `p3.html` (avoid on the row, cell or row group) crash both builds. Tables in grid and flex containers (`q1`-`q4.html`) are fine. Tables only split when printing, so normal pages on screen can't reach it.

### 3. Changing `content` on `::backdrop` crashes the content process (null dereference)

- Rating: CONFIRMED (debug: assertion; optimized build: content process dies with signal 11).
- Severity guess: low (null dereference, denial of service from plain page content; no attacker control over the address).
- Original fix: bug 2098841, 1092f19f4f37 (frames destroyed by the in-place generated-content text update during the restyle post-traversal). This is a different bug in the same feature (upstream bug 1986640, 5f23caa19d0b).
- Where: `layout/generic/nsIFrame.cpp`, `UpdateGeneratedContentTextIfNeeded` (line 836, called from `nsIFrame::DidSetComputedStyle`):

      nsIContent* child = content->GetFirstChild();
      ...
        MOZ_ASSERT(child, "Mismatch between content items and generated content nodes?");
        if (isString && item != oldItems[i]) {
          MOZ_RELEASE_ASSERT(child->IsText(), ...

- Path: `nsCSSFrameConstructor::CreateGeneratedContentItem` creates the content nodes only `if (aPseudoElement != PseudoStyleType::Backdrop)`, but the frame is still a generated-content frame, and `nsStyleContent::CanUpdateGeneratedContentText` looks only at the two item lists, so a change from `"abc"` to `"xyz"` gets no reconstruct hint and takes the in-place path with no children.
- Reproducer: `#d::backdrop{content:"abc"} .t #d::backdrop{content:"xyz"}`; `d.showModal(); d.offsetTop; document.documentElement.className="t"; d.offsetTop`.
- Fix: return early in `UpdateGeneratedContentTextIfNeeded` for `PseudoStyleType::Backdrop` (or when there is no first child).
- Refuted how: ran `backdrop.html` in both builds. Checked the other generated-content users: only `::backdrop` skips creating the content nodes.

### 4. `text-decoration-inset` on a floating first letter reads an uninitialized LineInfo

- Rating: CONFIRMED (debug: `Assertion failure: isOk()` in Result.h; the same page without `text-decoration-inset` is fine).
- Severity guess: low (garbage rectangle used for decoration geometry; no pointer from it is used).
- Original fix: bugs 2082113 / 2082015 (failed or stale line iterator lookups).
- Where: `layout/generic/nsTextFrame.cpp`, `ComputeDecorationInset`:

      const int32_t lineNum = GetFrameLineNum(aFrame, iter);
      const nsILineIterator::LineInfo lineInfo = iter->GetLine(lineNum).unwrap();

- Path: `p::first-letter{float:left; text-decoration:underline; text-decoration-inset:5px}`. The decorating frame is the floating letter frame, which is on no line; `GetFrameLineNum` returns -1, `GetLine(-1)` is an Err, `unwrap()` only `MOZ_ASSERT`s.
- Fix: when `lineNum < 0` or `GetLine` fails, use `lineContainer->GetContentRectRelativeToSelf()` as the no-iterator branch does.
- Refuted how: `layout.css.text-decoration-inset.enabled` is true by default. The optimized build doesn't crash; from the code, only a rectangle is read from the `LineInfo`.

## Other bug found (a hang, not a variant)

- CONFIRMED in the optimized build, denial of service only: layout never finishes for `x7.html`: a 40px high `columns:3; column-fill:auto` container, in it `position:relative` > `position:absolute` > `columns:2` > a float with 14px of margin, border and padding on each side and a 60px high child. `nsBlockFrame::TrialReflow` runs forever, the time goes to `FindTrailingClear` walking the previous continuations, and memory grows slowly, so it looks like continuations are created without end (inferred from the profile, cause not found). Without the absolute position, the inner columns or the 28px of extra size it finishes. I don't know whether a recent change caused it.

## Weak leads

- Flex variant of 2094163 / 2106062 / 2102306, `nsFlexContainerFrame::ReflowFlexItem`: when the container can't break before (`!CanBreakBefore(aReflowInput)`, e.g. an absolutely positioned flex container), an item next to the block-start edge doesn't get `mIsTopOfPage = true`. Its break-before status is then ignored and it stays half reflowed (`f1.html`: item 70px high, content 140px, not split). Wrong layout reproduced; no memory-safety effect found. Fix like the fieldset one.
- `nsCSSFrameConstructor::CreateContinuingFrame` (variant of 2090116): a split `nsMathMLmathBlockFrame` or `nsMathMLmtdInnerFrame` still gets a plain `nsBlockFrame` as continuation. Inserting, removing and positioning children in the second fragment (`m1.html`, `m2.html`) showed nothing bad for the block case.
- `SharedWorker::GetEventTargetParent` (variant of 2102344): `QueueEvent` can keep an `Event` made by `EventDispatcher::CreateEvent` from a widget event that it doesn't own, without `DuplicatePrivateData`. All dispatches I found pass a DOM event, so the branch looks unreachable.
- `GeometryUtils` `GetBoxQuads` / `TransformPoints` (after 2074188): `CanConvertCoordinates` runs before the flushes and isn't repeated after them.
- `nsFieldSetFrame::Reflow` (variant of 2090108): an overflow-container fieldset can report incomplete, and its inner box gets the full min-block-size again. Only assertions seen.
- 2096565: the hard crash in `gfxSkipChars` (cb1edd23d0ee, reverted by cf131ec5c3a2) was not relanded; the remaining clamp is memory-safe.
- `nsContainerFrame::StealFramesAfter`: the overflow-list branch calls `mFrames.TakeFramesAfter(f)` instead of `overflowFrames->TakeFramesAfter(f)`. Its only caller has drained parents.
- css::Loader (near 2105341 / 2108595): a coalesced preload whose document went away is parsed with a dead loader, and `CheckContentPolicy` then returns `NS_OK`, so `@import` children skip the content policy. Effect not shown.
- `HTMLEditor::HandleInsertText` (2081546): passes an untracked end-of-text point to `InsertPaddingBRElementIfNeeded`. Looks harmless.
- `ScriptLoader::LoaderPrincipal` / `PartitionedPrincipal` dereference `mDocument` without a check; not shown to be reachable with a null document.
- `SharedSubResourceCache` (2085992): clearing on a pref change doesn't affect loads in flight (privacy only).
- 2087928 is a wallpaper: why a text frame isn't reachable from its text run's flow owners is unknown.
- Additions of `nscoord` that still don't saturate after 2095618 (geometry only): `nsTextFrame.cpp` 10185, 10194, 10274, 10314, 10518, 10608, 10632; `nsIFrame.cpp` 6710, 6730; `nsRubyBaseContainerFrame.cpp` 173, 203, 234; `nsBlockFrame.cpp` 892, 974, 1033.
- Debug-only assertions; the first three are harmless in release from reading the code: `mIndex >= 0` (`Selection.modify` by word over an empty block); `mListLink == aOther.mListLink` (`nsBlockFrame::AddFrames` with overflow lines during bidi resolution); "Why is there no non-anonymous descendants" (`n1.html`: the only child of a split anonymous flex item is removed). Not analysed, no crash in the optimized build: `nsLayoutUtils.cpp:4770` (`d1.html`), `Baseline.cpp:57` (`d2.html`), `nsFrameManager.cpp:74` (`d3.html`).

## Fork commits

No fork commit touches `layout/painting`, `nsBlockFrame`, `nsContainerFrame` or `forms.css`. The fork's `servo/components/style` commits (4be1de851077, 34238486f7d7, a1f995e9f042, b526833735ec, 76d9de6353d1, 257f77cc412a, d0726c3dfd61, 31fc4ffbea22) don't weaken any fix here. Read only by title and message: 6d2c4f9320b0, f6e0cb6ce20e, 1b60ee4fdc24, dda2842a8b5b, dd97ce2da5c2, a10d4d92d117, 969fcda45b37, b492434638af.

## Fuzzing

Small generated pages in the debug build, right-to-left text and fragmentation, more than a hundred seeds. The absolutely positioned flex and grid profile hits debug assertions or a hang early, so it covered little; its 32 optimized runs logged no progress, so they count as no evidence. There was no AddressSanitizer build.

## Table

"code read" means the function and its siblings at HEAD, "diff only" means just that.

| Bug | What it was | Result |
|---|---|---|
| 2074188 | GetBoxQuads used a stale owner document | complete, no variants found (weak lead); code read |
| 2078986 | retained display list lost items or kept stale scroll state (3 parts) | complete, no variants found; code read |
| 2078993 | crashtest only | not examined further, because only the test is in this window; real fix 955b3b5b7fc1 read as diff |
| 2081546 | stale end-of-text point after an editor deletion | complete, no variants found (weak lead); code read |
| 2082015 | stale line iterator in GetNextPrevLineFromBlockFrame | variant: see 4; all line iterator users read |
| 2082113 | cached line iterator reused after leaving SVG text | variant: see 4; all line iterator users read |
| 2085992 | shared subresource cache not cleared on pref change | complete, no variants found (weak lead); code read |
| 2087928 | text run flow count underflow | complete as a wallpaper, root cause unknown; code read |
| 2088015 | textarea autofill preview caused overflow | variant: see 1 |
| 2088656 | diagnostic assertion made a release assertion | not security by itself; callers read |
| 2089674 | bidi resolution re-entered SVG text positioning | complete, no variants found; code read |
| 2089689 | line with hidden content skipped although it had a continuation | complete, no variants found; other hidden-content early returns read |
| 2089778 | deferred loads blocked XML pretty-printing and FontFaceSet | complete, no variants found; code read |
| 2090108 | flex overflow container reported incomplete | complete for flex; fieldset is a weak lead |
| 2090116 | wrong class for the continuation of inline math | weak lead for block math; code read |
| 2090117 | first-line reparenting changed properties it shouldn't | complete, no variants found; code read |
| 2090135 | no reflow on content-visibility changes | not examined for variants; diff only, relanding complete |
| 2090136 | frames left behind after a missed style invalidation | not examined for variants; diff only |
| 2090165 | wrong containing block for block ruby | not examined for variants; diff only |
| 2090170 | fieldset inner box break-before couldn't be propagated | complete; flex is a weak lead |
| 2090171 | previous viewer got a synchronous resize | complete, no variants found; code read |
| 2090665 | pushed floats not at the start of the float list | complete, no variants found; code read |
| 2090668 | dirty overflow container continuation skipped | complete, no variants found; table and column set partly read |
| 2090670 | overflow containers inserted in the wrong order | complete, no variants found; code read |
| 2093673 | stale item list in a subgrid | complete, no variants found; append, insert, remove and Init read |
| 2093675 | null line in balanced line-clamp | not examined for variants; diff only |
| 2093721 | SplitNodeDeepWithTransaction returned success without splitting | complete, no variants found; code read |
| 2094162 | iterator advanced before the absolute frame list changed | complete, no variants found; surrounding code read |
| 2094163 | grid row break-before after it had grown | complete for grid; flex is a weak lead |
| 2094168 | fragmented table lookup used the wrong parent | complete, no variants found; similar parent walks only listed |
| 2095234 | continuations pushed after a forced break | complete, no variants found; flex, grid, table and block read |
| 2095608 | bidi lost the previous content at a newline | complete, no variants found; code read |
| 2095618 | nscoord overflow in inline intrinsic sizes | complete for its function; other sums are a weak lead |
| 2095630 | embedder frame use in nsSubDocumentFrame | complete, no variants found; all embedder frame users read |
| 2095734 | stale offset-path observer | complete, no variants found; list of observer properties read |
| 2096559 | DidReflow returned early for a reflowed hidden frame | complete, no variants found; code read |
| 2096564 | overflow continuation tracker simplified | complete, no variants found; code read |
| 2096565 | bad gfxSkipChars offsets, and a style change list fix | crash half not relanded (weak lead) |
| 2098621 | initial ScrollToRef ran script at an unsafe point | complete, no variants found; callers read |
| 2098817 | page fonts made the select preview measurable | variant: see 1 |
| 2098841 | frames destroyed during the restyle post-traversal | different bug in the same feature: see 3 |
| 2099297 | nsSubDocumentFrame embedder frame | complete, no variants found; code read |
| 2100192 | wrong parent when pulling inlines, RemoveFrameFromLine | complete, no variants found; code read |
| 2100201 | line-break suppression bit not propagated | complete, no variants found; code read |
| 2100226 | floating first-letter checks depended on style | complete, no variants found; all checks read |
| 2100451 | atom handling between Gecko and Servo | complete, no variants found; code read |
| 2100465 | reparenting in the cascade | complete, no variants found; code read |
| 2100554 | generated text update on a non-text child | same function as 3 |
| 2100733 | spellchecker word splitting recursion and indexes (7 parts) | complete, no variants found; code read |
| 2101065 | foreignObject allowed in the parent process | complete; diff only, relanding complete |
| 2102306 | break-before reported by absolutely positioned frames | variant: see 2 |
| 2102344 | suppressed mouse event kept a stack widget event | complete; SharedWorker is a weak lead; all CreateEvent callers read |
| 2105341 | css::Loader lifetime | complete, no variants found (weak lead); code read |
| 2106062 | fieldset legend break-before | complete; flex is a weak lead |
| 2106370 | render unblocking order in the style loader | complete, no variants found; code read |
| 2108020 | font inflation roots, missing grid containing block | not examined for variants; diff only |
| 2108595 | css::Loader and Document coalescing | complete, no variants found (weak lead); code read |
