# layout-style

23 commits, 18 bugs. File and line references are for `/home/at/tmp/secvar2-src`. Work was reading, plus a few pages in the optimized b12 build (no assertions, without the 211 pending commits).

## Findings

### 1. A second `linear()` input percentage that can't be resolved at parse time panics the content process

- Rating: **CONFIRMED** (reproduced in b12, and read).
- Severity guess: low. It is a Rust panic (`unwrap()` on `None`), so a controlled abort of the content process, not a memory error. Any page can do it with one line of CSS or `CSS.supports()`.
- Original fix: bug 2075971, d03cad88b298 ("Propagate computed value errors due to lack of context properly"). Specified leaves such as `sibling-index()` stayed in values that had been computed without a context.
- Variant: `TimingFunction::parse_linear_function`, `servo/components/style/values/specified/easing.rs:129-141`. The guard looks at only one of the two percentages, and then both are unwrapped:

```rust
if matches!(input_start.as_ref().or(input_end.as_ref()), Some(p) if p.resolve().is_none()) {
    return Err(ParseError::custom(StyleParseErrorKind::UnspecifiedError));
}
...
builder.push(output, input_start.map(|v| v.to_percentage().unwrap()));
...
    builder.push(output, input_end.map(|v| v.to_percentage().unwrap()));
```

- Path: `linear(0 0%, 1 10% calc(10% * sibling-index()))` → `input_start` is `10%` and resolves, so `or()` never looks at `input_end` → `input_end.to_percentage()` is `None` for a `calc()` with `sibling-index()`, `sibling-count()` or `random()` (prefs `layout.css.tree-counting-functions.enabled` and the one for `random()` are both on by default) → `unwrap()` panics while the declaration is parsed.
- Reproduced: `/home/at/tmp/secaudit3/work/layout-style/t/linear.html` calls `CSS.supports('transition-timing-function', 'linear(0 0%, 1 10% calc(10% * sibling-index()))')`; the content process dies ("segfault at 0 ... error 6", which is how a Rust panic ends in this build). Controls in `t/ctl.html`: the same with `10% 20%` is true, and with the `calc()` as the only percentage is false, without a crash.
- Refutation tried: the other `resolve().unwrap()` and `to_percentage().unwrap()` calls in `servo/components/style` and `servo/ports/geckolib/glue.rs` (font-face descriptors, counter-style descriptors, webkit gradients, grid `repeat()`, color-mix, cubic-bezier, steps, font-palette-values) are all guarded at parse time. This is the only one left.
- Upstream: `origin/main` has the same line, since 647acb41cc0e (bug 2035572, 2026-05-10). It isn't specific to the fork.
- Fix: reject the value if either percentage doesn't resolve, e.g. `if [&input_start, &input_end].into_iter().flatten().any(|p| p.resolve().is_none())`.

### 2. Moving the caret up one line never returns if the line above ends with generated content

- Rating: **CONFIRMED** (cause read, reproduced in b12 with controls).
- Severity guess: low, a hang of the content process and no memory error. It is a loop in C++, so script can't be interrupted, and an editor user can lose a document by pressing the up arrow.
- Origin: not a variant of a fix in this group. It is the hang that the second audit saw in `nsIFrame::PeekOffsetForLine` with `sel.html#1` and didn't explain. I believe it's the same bug (that page has a `textarea`, which also makes a line end in anonymous content), but I didn't trace that page again.
- Where: `GetNextPrevLineFromBlockFrame`, `layout/generic/nsIFrame.cpp`:

```cpp
// Don't enter into native anonymous subtrees.
if (!lastFrame->ContentIsRootOfNativeAnonymousSubtree()) {
  nsIFrame::GetLastLeaf(&lastFrame);
}
...
if (aPos->mDirection == eDirPrevious && resultFrame == nearStoppingFrame) {
  break;
}
...
nsIFrame* tempFrame = frameIterator->Traverse(/* aForward = */ true);
```

- Path: the last frame of the line is a `::after` (or other anonymous root), so `nearStoppingFrame` is that inline frame and not a leaf. If nothing on the line can be selected, the second loop walks forward with an iterator of type `Leaf`, which never visits the inline frame, so it doesn't stop at the end of the line. It then accepts a frame *below* the line. If that frame is an empty block, `PeekOffsetForLine` enters it, finds no lines, goes back to the parent, moves up to the same line again, and so on for ever.
- Reproduced (all in `/home/at/tmp/secaudit3/work/layout-style/t/`):
  - `peek.html`: `<div class="ns a">foo</div><div></div><div id=t>bar</div>` with `.ns{user-select:none}` and `.a::after{content:"x"}`, then `getSelection().modify('move','backward','line')` from "bar": never returns.
  - `peeked.html`: an editor with `<div class=a contenteditable=false>foo</div>`, an empty `<div>` with a height, and `<div>bar</div>`: never returns either. `nsFrameSelection::MoveCaret` is also what the arrow keys use, but I didn't send a real key.
  - Controls that return at once: without `::after` (`peekctl1.html`, `peekedctl.html`), without the empty block (`peekctl2.html`), without `user-select: none` (`peekctl3.html`).
- Upstream: `origin/main` has the same code. The check moved to this function with e632ae5e4298 (bug 1974970, 2025-07-07); that message says it was in `GetLastLeaf` before (D216371).
- Fix: use the real last leaf for the stop condition of the leaf loop, e.g. keep `lastFrame` as it is for the first loop and compare the second loop with a copy that always went through `GetLastLeaf`. A guard in `PeekOffsetForLine` against a result that lies in the wrong direction would catch other cases too.

## Weak leads

- `nsFrameSelection::TableSelection::UnselectCells` (`layout/generic/nsFrameSelection.cpp`), second branch: `cellFrame->RowIndex()` without a null check; at most a null dereference.
- `AnimationHelper::ExtractAnimations` (`gfx/layers/AnimationHelper.cpp:455`, 579-591, 629-630; parent or GPU process): `iterationComposite`, `direction`, `fillMode`, `startComposite` and `endComposite` are raw `uint8_t` from the content process and are `static_cast` to enums. `CompositeOperation` and `IterationCompositeOperation` then go to Rust (`Servo_ComposeAnimationSegment`) as Rust enums, where an invalid value is undefined behaviour. The code there only compares and matches, so I found no bad effect. Hardening: enum serializers in `LayersMessages.ipdlh`.
- `AnimationTimelinesController::TriggerAllPendingAnimationsNow` iterates the raw `mDocumentTimelines` list while `TryTriggerNow` can resolve `ready`; its callers are printing of static clones and `nsDOMWindowUtils` test code, so I found no way for script to change the list.
- Crashes of the compositor process that need a compromised content process: mismatched property types in `AnimatedValue`, `Servo_AnimationValue_Get*`, empty animation arrays, missing `motionPathData` and short `coordBoxInsetRadii` hit release asserts or Rust panics in the compositor process. No memory error (next to known.md #144).
- Scrollbar frames keep using themselves after a scroll. `nsScrollbarButtonFrame::HandleButtonPress` returns `false` when its `AutoWeakFrame` died, and `HandleEvent` then calls `SimpleXULLeafFrame::HandleEvent` on the dead frame (it should return `true`). `nsSliderFrame::StartDrag` has no weak frame around `SetCurrentThumbPosition`, although `nsSliderFrame::HandleEvent` has one. Missing link: nothing in `ScrollContainerFrame::ScrollByLine`/`ThumbMoved` down to `ScrollToImpl`, or in the tree's versions, destroys frames synchronously now; scroll events are only posted, and nobody implements `ScrollPositionDidChange` any more. Cheap hardening. `nsSplitterFrame` is fine (`mOuter` is cleared, and it checks its weak frame).
- Functional only, seen while reading: `SVGFilterObserverList::Clone()` shares its observers with the raw list of the original; `CompositionTransaction::DoTransaction` clamps with the wrong value; `TextComposition::OnCharacterDataChanged` ignores a split; `nsRubyTextContainerFrame::Reflow` never reflows its absolute children; `WhiteSpaceVisibilityKeeper::DeleteContentNodeAndJoinTextNodesAroundIt` may return an old caret point (its callers cope).

## Candidate that I refuted

Siblings of 2064785: `nsCSSFrameConstructor::CharacterDataChanged` destroys frames synchronously, and it runs in the middle of the post-traversal and of `nsCounterList::RecalcAll` when generated text is updated in place (`UpdateGeneratedContentTextIfNeeded`, `nsCounterUseNode::Calc`, `nsQuoteList::RecalcAll`). Besides the whitespace flags there are two such paths:

- Single-character `<mi>` (`NS_FRAME_IS_IN_SINGLE_CHAR_MI` → `RecreateFramesForContent`): the flag is only set on a direct text child of the `<mi>`'s block. Generated text can't be one, because `adjust_for_prohibited_display_contents` turns `display: contents` on `::before`/`::after` into `inline`. If those pseudo-elements get real support for `display: contents` one day (bug 1418138), this path would free counter nodes while `RecalcAll` iterates over them.
- `RemoveLetterFrames`/`RecoverLetterFrames` of the block: destroys letter, placeholder and text frames of other content. The entries in the change list are safe, because `NotifyDestroyingFrame` puts every destroyed frame in `mDestroyedFrames`, which `ProcessRestyledFrames` checks. The counter and quote lists are safe, because their nodes belong to the pseudo-element's own frame, and `::first-letter` accepts no `counter-*`, `content` or `contain` property.
- 4800 documents with such markup (`t/letter.html`) ran without a crash in b12. So did about 7200 random documents with fragmentation, absolute positioning, ruby, tables, first-letter and generated content (`t/fz.html`, five seeds). That build has no assertions, so this only excludes visible crashes.

## Fork commits

- The second audit read the retained text, table, grid, block and float, clip chain, deferred drop and loader commits. I read what it left out: the `:has()` and invalidation series (b7066f40c667, 2a242356e50e, 494807fa0f36, c2751c05d7b7, cba788c218e8, 9f7f9bfb1687, f35fcf7289db, 34375ff32307, 23bb495e153a), 952e82e2e2f3 and e4524ed670ca. They are safe Rust or changes of flags and fields. `:visited` is only handled differently when invalidation matches (`AllLinksVisitedAndUnvisited`). None of them brings back a state that a fix of this group removed.
- Not read by me: the first-letter commits 8b1efb4bfd75, 696488217694, 752bbcbc5fd5 and 63e49dce2792, which an earlier report covers.

## Bugs in the group

"By reading" means the fix, the functions it touches and their callers or siblings, without running anything.

| bug | what it was | result |
|---|---|---|
| 2014830 | `TimeDuration` calculations for animations overflow (3 commits: saturate, zero the delays) | complete, no variants found (by reading) |
| 2022026 | `nsFrameSelection::PageMove` uses the scroll frame after it was destroyed | complete, no variants found (by reading) |
| 2029784 | table frame not valid any more after the selection was adjusted (`selectstart` listener) | complete, no variants found (by reading); weak lead in `UnselectCells` |
| 2045619 | `CompositionTransaction::DoTransaction` uses an old replace range after script changed the text | complete, no variants found (by reading) |
| 2061293 | script runs during the deferred update of animation timelines | complete; weak lead for printing (by reading) |
| 2064785 | whitespace flag on generated text makes a synchronous reframe | complete: the guard in `FrameConstructionItem::IsWhitespace` stands, the first patch was backed out. Two sibling paths refuted, see above |
| 2068354 | SVG observers invalidate frames while they are reflowed | complete, no variants found (by reading) |
| 2068442 | `insertText` during a composition is treated as part of the composition | complete, no variants found (by reading) |
| 2068443 | `HTMLEditor` goes on after script changed the `Text` that it edits (plus follow-up d1fb63c76d62) | complete, no variants found (by reading) |
| 2068458 | continuation offsets of text frames inconsistent when the first-letter length is set (relanded as ac6f83924d7e) | complete, no variants found (by reading); the fork's retained text runs have no such state |
| 2068459 | type confusion of `AxisEndPoint` (keyword or length) in shapes that come by IPC | complete, no variants found (by reading, all 10 types that cross IPC) |
| 2069765 | `PullAbsoluteFramesFrom()` told to pull every frame: wrong order of continuations, pushed list not emptied | complete, no variants found (by reading, plus the random pages) |
| 2071068 | `WeakFrame`s moved with `memmove` in the popup painting code (2 commits) | complete, no variants found (by reading; no other container in layout, dom, widget, editor or accessible holds a `WeakFrame` by value) |
| 2072438 | nested use of the bidi engine by `nsBidiPresUtils::Resolve` | complete, no variants found (by reading) |
| 2072488 | wrong C++ layout of computed colors (specified type exposed under the name of a computed one) | complete; compared every name that exists in both modules. Only `RandomKey` still has a wrong C++ layout, as its comment says (bug 2071971), and it can't get into a computed value since 2075971 |
| 2074212 | SVG background image and clip observers attached to continuations, which come and go in reflow | complete, no variants found (by reading) |
| 2074625 | properties of an animation updated with a retargeted effect | complete, no variants found (by reading) |
| 2075971 | specified leaves left in values that were computed without a context | variant: see 1 |

## Not examined

- The tree frames (`layout/xul/tree`, chrome only) beyond their scrollbar functions.
- The first-letter commits of the fork that are named above.
- Nothing ran in a build with assertions, so the "complete" results rest on reading.
