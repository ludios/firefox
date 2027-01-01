# Fixes by agent js

Working copy `~/tmp/ffperf-wk/s5-js`, branch `sec`, 11 commits on 8dfa41dd9491. On aclank: `s5-js` (browser with all fixes), `s5-js-shell` (JS shells with the fixes; `js-base` next to each `js` is without them). The unfixed runs of the new web platform tests used a copy of `s4-all` with the test files added (deleted again). Scripts and pages: `~/tmp/secaudit5/work/fix-js/`.

## Findings

- 5D1: fixed, f291cb7dcf14. The pin is in `CallData::ensureScript()` and in the two matchers. `getBreakpoints()` and `getOffsetsCoverage()` had the same gap (found by reading). The new jit-test fails by assertion in the unfixed debug shell; an unfixed optimized shell passes it, because there nothing shows.
- 5D2: fixed, a1c9f86a22f3. The new jit-test fails without the fix; `weakref-chrome.py` "destination" keeps its target now.
- 5L2: fixed, 213e98c1e7d3. The new jit-test fails without the fix in both shells.
- 5L1: fixed, 2c6ef63fa617. The `EndIter` of a non-local exit from for-in comes after the loop, as for for-of since bug 2066996. The new jit-test crashes both unfixed shells; the web console reproducer (`dt/run.py`) had no crash in 60 evaluations. Splitting the try note instead would break `WarpBuilder::addIteratorLoopPhis`, which expects the note to start at the loop head.

## Functional bugs

- White space (`ReplaceWhiteSpacesData::operator+`): fixed, 424005a0a3e1. The new web platform test has 4 failures unfixed.
- `EditorLineBreakBase::operator==`: a9cefd2d6045. Comparing with `aOther.mOffsetInText` (tried in a build) makes 2 subtests of `editing/other/inserttext-before-unnecessary-linebreak.html` fail, because both users compare with a line break found before a deletion moved it. So the operators are replaced by a method that compares nodes. No change in behaviour; the mistake had no effect.
- Anchor crash: fixed, ffaeadb8fa61. Four debug assertions about where fragments start and end went too; they are wrong for plain inline anchors as well (checked in the unfixed debug browser with `layout/a2.html`). Known rest: the anchor's rect lacks the height of a last part that lies in an earlier column than the overflow of the block that splits the anchor.
- Column freeze: fixed, 01357579d916, in `MergeSortedFrameLists` and not in `nsOverflowContinuationTracker::Insert`. Dropped first version: append in `Insert` if the list ends with the prev-in-flow. For block frames `DrainExcessOverflowContainersList` appends, so a list can be unsorted, and then the merge puts the frame elsewhere. What is committed only shortens the walk of the continuation chain, so the order can't change. Checked with a throwaway build that compared every short answer with the full walk and would have crashed on a difference: 3006 web platform tests (css-break, css-multicol, css-page, printing, editing) and about 2,150 fuzzed pages, no difference. 250 columns 0.4 s -> 0.04 s, 500 columns 9 s -> 0.35 s, 1000 columns 3 s. All 10 fuzzed pages that hung with the throwaway build finish.
- `min-height: stretch` with an aspect ratio: fixed, a8b50f11ae58. The new test crashes the unfixed browser (prefs on).

## Weak leads

- `InvokeToolHandler` (prefs off): fixed, 94b51ef36388. The new subtests crash the unfixed browser.
- `TransferArrayBuffer` ignores a failed steal: fixed, e8f376fda116, no test (needs an allocation failure in the content process).
- wasm `tableGrow` debug assertion after a failed grow: refuted. The range starts at 0xffffffff and wraps, so the check is an empty loop; ran it in the debug shell.
- `DashedCornerFinder`: left, never failed in 183,897 combinations.
- Left, no known path: constant pools, stub folding, `SheetLoadData` bit-fields, pushed absolute frames, `EncodedAudioChunk` padding, accessible caret (pref off), anchor lookup in the middle of a restyle with accessibility on (debug assertion).

## Tests with the final builds

- jit-tests: 22 directories, debug and optimized shell, 8892 pass each; with `--tbpl` in the debug shell for loops, debugger steps, ion, warp, typedarray, generators, using, weakrefs: 17,576 pass. No failures.
- jstests, optimized: 55,650 pass with and without the fixes. Debug (test262 language and staging/sm, non262): 23,680 pass.
- Web platform tests (css-anchor-position, css-multicol, css-break, css-sizing, css-page, editing, webmcp, streams, mozilla/editor, mozilla/printing): what is left also happens in the unfixed browser: `position-try-005`, `contain-strict-with-opacity-and-oof`, `svg-dynamic-opacity.tentative` (passes unexpectedly), `monolithic-overflow-024-print`, `page-rule-specificity-00{1,2,3}-print`, `video-00{3,4}-print`. css-anchor-position, css-page and streams ran with earlier builds of the same fixes (only the merging and the line break comparison differ).
- Reftests pagination and columns, layout/generic crashtests, editor mochitests, web console eager evaluation, devtools server xpcshell: no failures except `test_texteditor_keyevent_handling.html`, which is on the list of known failures.
- The final web platform runs for the anchor change: optimized builds only; there's no debug browser with the fixes.
