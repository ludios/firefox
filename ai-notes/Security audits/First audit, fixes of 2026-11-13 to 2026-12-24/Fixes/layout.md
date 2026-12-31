# Fixes: layout and style

Working copy: `~/tmp/ffperf-wk/sec-layout`, branch `sec`, 18 commits on 8c8fbd5f298c. State: all fixes are committed and built (opt and debug, both `exit 0`). The coordinator has taken 3645fffdc3a1 into the combined build; nothing came after it.

## Fixed, in commit order

| Commit | Finding | Fix |
|---|---|---|
| 933f44c5fa46 | layout-style 2: absolutely positioned table that breaks before (print) | relands bug 2103842 with a narrower condition, see below |
| 176c3215a057 | (needed for the next commit) | a text frame takes text back from a next-in-flow with another bidi level |
| f1fc907086c0 | weak lead: crash half of bug 2096565 | relanded unchanged, see below |
| 40de44869798 | hang x7.html | two wrong cases in the `mIsTopOfPage` decision of `nsColumnSetFrame::ReflowColumns` |
| 1b97a3498c44 | layout-style 3: `content` change on `::backdrop` | early return in `UpdateGeneratedContentTextIfNeeded` |
| 1157a28df450 | layout-style 4: `text-decoration-inset` on a floated `::first-letter` | uses the letter frame's box; a failed line lookup falls back to the block's content box |
| 568148ce1355 | weak lead: flex item at the block-start edge | `mIsTopOfPage` is set if the container can't be pushed |
| 24b297f21fb3 | weak lead: continuation of a block math element | right frame class |
| bc8a4d6ef5b6 | weak lead: `StealFramesAfter` | right list; nothing reaches it, so no test |
| d833274fdd49 | 2-diffonly 5: float edges in a block line | only for inline lines |
| 89961ed822ae | 2-diffonly 6: `text-wrap: balance` with `line-clamp: auto` | leaves the loop after the ellipsis line |
| 752bbcbc5fd5 | 2-diffonly 4: null child in `nsFirstLetterFrame::Reflow`, and the weak lead "ruby line break assertion" | the style of the text after a `::first-letter` lacked the flag that forbids breaks in ruby |
| 63e49dce2792 | 2-diffonly 4, second way to the same null child | an inline box ended its line after an empty `::first-letter` |
| 8dcfd69d8f16 | 2-diffonly weak lead: `::first-line` after a removal | recreates the block's frames in that case |
| e94dc8849e9c | layout-style 1: autofill preview changes measurable sizes | `forms.css`: the previewed text gets the control's own line height; for `textarea` also a clipped box of fixed size |
| 8b1efb4bfd75 | new, found by fuzzing | in a block with `::first-letter` and `white-space: pre-line` or `pre-wrap`, all lines after a line with right-to-left text were missing |
| 696488217694 | new, found on the way | mixed left-to-right and right-to-left text in a block with an inline `::first-letter` didn't wrap |
| 3645fffdc3a1 | new, found by fuzzing | endless layout if border and padding with `box-decoration-break: clone` fill the column or page: `ReflowInput` keeps at least 1px for the content, as css-break asks |

Each commit has a test that fails on the unchanged build `ipc`, except bc8a4d6ef5b6 (unreachable) and the pair 176c3215a057 and f1fc907086c0: their shared test crashes only with the second commit and without the first one. The tests of d833274fdd49 and 89961ed822ae fail only in a debug build. The tests of 8b1efb4bfd75 and 696488217694 were compared with their references as screenshots in both builds: different on `ipc`, identical on mine. For 3645fffdc3a1, four of the eight boxes in the test hang on `ipc`.

### Why bug 2103842 was reverted twice

The original condition, `!CanBreakBefore(aOuterRI)`, is also true for a later fragment of a floated table: it has a previous fragment, so it "can't break before", but the float code can still push it. Rows that didn't fit were then kept instead of pushed, which gave the "data loss" assertion in `1442018-1.html` and `table-row-group-float-crash-print.html`. Only absolutely positioned tables need the change. Checked in a debug build: with the original condition each of the two tests asserts once, with the narrower one neither does. `p3.html` (an absolutely positioned table with `break-inside: avoid` on a row that is taller than the page) still gives that assertion, which is not fatal; the row has to be placed somewhere.

### Bug 2096565, the hard crash on a wrong text offset

On its own, the crash hit a page that works today: `::first-letter`, `white-space: pre-wrap`, a right-to-left override and a newline, when the block gets narrower. The text frame had given its newline to the next frame, which has another bidi level, so that the rebuilt text run ended before the text that the frame wanted. `nsTextFrame::ReflowText` now takes that text back first. After that, 160000 random pages and all suites below reached no wrong offset. If another page does, its tab crashes, where before the offset was clamped and logged.

## Dropped

- `css::Loader` with a dead loader: `LoadSheet` drops such loads earlier.
- `GeometryUtils`: the checks can't change over the flush.
- `SharedWorker::GetEventTargetParent`: unreachable.
- Fieldset overflow containers: only debug assertions.
- `ScriptLoader`, `SharedSubResourceCache`, bug 2087928, `HTMLEditor`, the nscoord additions: no defect that a page can reach.
- Continuations inside MathML tables (`mtd`, rows): plain frames are right there.

## Left

- Rare hangs (3 of 6000 random pages, unchanged build too) with negative margins in columns: `<div style="columns:1 40px;height:100px;width:200px"><div style="height:100px"><div style="float:left;padding:10px;margin:40px">b cc aa bb cc</div></div><fieldset style="margin:-10px">l<div style="width:20px;height:84px"></div></fieldset></div>`.
- Debug-only checks that random pages still fail, in the unchanged debug build too: "aPrevFrame must be the last continuation in its chain" (a floated `::first-letter` goes into the float list of a block that spans columns) and `!childNIF || mFrames.ContainsFrame(childNIF)` in `SanityCheckChildListsBeforeReflow` (a flex container over several columns). No opt build crashed or hung on such a page.
- `text-decoration-inset` is never applied to the end of a `::first-letter` that isn't floated (cosmetic).

## Tests

On the final build (opt, 3645fffdc3a1):

- crashtest `layout`: 2412 passed, 0 unexpected.
- mochitest `layout/forms/test`: 1798 passed, 0 failed. On `ipc`, 6 fail: 5 in the new preview test and one in test_bug287446, which passed this time.
- reftests forms, columns, pagination, printing, css-break, flexbox, first-letter, first-line, text-decoration, generated-content, table-width, floats, text, css-page, css-ruby, bidi: 3142 successful, 29 unexpected. 17 of them fail on `ipc` too. The others are in bidi and first-line, for which there is no full run on `ipc`: I rendered these 11 tests and their references in both builds, the pictures are identical, and they differ from their references in both.
- wpt css-break, css-multicol, css-tables, printing, css-pseudo, CSS2/bidi-text: 7377 checks, 4 unexpected. Three are in the results of `ipc` too. The fourth, `CSS2/bidi-text/bidi-002.xht`, differs by one colour level in one pixel; it has no `::first-letter`, and wasn't run through wpt on `ipc`.

On earlier builds only, not repeated:

- without the last three commits: wpt css-text, css-ruby, css-inline, css-flexbox, css-text-decor, css-content, line-clamp, CSS2/pagination, CSS2/floats-clear, mathml/relations. No failure that `ipc` doesn't have.
- without the last three commits, 176c3215a057 and 63e49dce2792: wpt css-page and the rest of mathml. No failure that `ipc` doesn't have, apart from one timeout in printing that hasn't come back.

Debug build: all reproducers and new tests ran without an assertion on the first 17 commits, apart from the one for `p3.html` above; with 3645fffdc3a1 on top, only its own test ran, also without one. The suites themselves ran only on opt builds.

Random pages: about 160000 with `::first-letter`, ruby and bidi text on opt builds without a crash or hang, all before 3645fffdc3a1. That commit was tested with its own test, the two pages that hung, and the suites, but not with random pages.

## Leftovers

`/tmp/seclay` on both machines (scripts, pages, messages), and on aclank `~/tmp/ffperf-wk/sec-layout-dbg` and `~/tmp/ffperf-wk/sec-layout.*.log`. No browser or loop of mine is running.


## Review round

Branch `rev` in `~/tmp/ffperf-wk/sec-layout`, eight commits on f16c626c214f.

### Fixed

- 946af4e8e458 (repairs 3645fffdc3a1): a float with `box-decoration-break: clone` that started near the end of a column or page stuck out of it instead of moving on. The minimum of 1px for the content now applies to continuations only; those are the ones that can be created endlessly. This also settles the margins that `nsBlockReflowContext` subtracts afterwards, because continuations have none.
- a53e45dd9435 (repairs 40de44869798): in a column set with a fixed height that isn't at the top of its own column or page, a tall float, image or `break-inside: avoid` box landed in the first overflow column, outside the container. It now goes into the second column. All such pages hung before 40de44869798.
- 1d1820f259b4 (repairs e94dc8849e9c): a textarea with one row of short lines got a scroll bar during the autofill preview, and accents were cut off. Now the preview shows the same glyphs as typed text, without a scroll bar, and the page can't measure it.
- 58802a76bb18 (completes 696488217694): `DrainOverflowFrames` had the same check. Nothing visible.
- 523e7bad8a96, c3d247e349f0 (complete 8dcfd69d8f16): `::first-line` after the removal of a block at the edge of a column, or of an anonymous table.
- 4555247929f7: the comments in gfxSkipChars.h, and the unused include.
- 10762551c9c7 (completes 1157a28df450, older): the end value and percentages of `text-decoration-inset` on a `::first-letter`. The entry under "Left" above is done with this.

### Real, but left

- A flex container with `flex-flow: column wrap` ignores a break before its first item (bug 1806717), so an item with `break-inside: avoid` can stick out of the column or page. I tried to force the item to fit there, as 782307699e73 does for other containers. That split items with a fixed height which now move to the next column as a whole, so I dropped it.
- In the column sets of a53e45dd9435, the first column stays empty if a float that doesn't fit comes first. If the first column forced content, column sets that now move to the next page as a whole would stay and be cut off.
- A `column-fill: auto` column set in a new block formatting context that isn't at the top of the outer column forces its content (`NS_FRAME_HAS_MULTI_COLUMN_ANCESTOR` isn't inherited). As before my commits.
- FormAutofillHandler: if the next highlighted entry has no value for a select, the select keeps showing the label of the previous entry, because `previewFields` doesn't clear `previewValue` there. Older, and in another component. Setting it to "" where the state goes back to normal, and where no option matches, should do.
- A negative `text-decoration-inset` on a floated `::first-letter` is cut off at the glyph's ink. The overflow is computed before the frame has its size.
- CSS Break wants cloned borders and padding that fill the page to be truncated; we let them overflow.
- Older ones in line clamping (flow roots, ellipsis on a block line, balancing), the form of math operators across columns, `text-combine-upright` after a floated `::first-letter`, `::first-letter` when the first line is in a later column, and the size of a flex item after it asked for a break.
- Removing a block after a `<br>` still rebuilds the parent of a `::first-line`. Harmless.
- Test placement (mochitest instead of testing/web-platform/mozilla), wording and line lengths.

### Wrong

- "An operator that is alone in a later column loses its spacing since 24b297f21fb3": `IsMrowLike` does answer for that column only, but the spacing is right on prime's build in 14 variants (resizing, changed fonts, attributes and text, a replaced operator). The first column always tries to take the operator first, and the values from there are kept. I dropped the change that I had for it.
- "The saturated sum turns into an unconstrained size": yes, but that ends the layout. It takes more than 17 million px of border and padding, which leave no space for content on any page; capping it one unit lower would bring the endless loop back. Two such pages finish at once. A comment says so now.
- "`field-sizing: content` makes the textarea grow during the preview": `:autofill` sets `field-sizing: fixed`, also during a preview.
- "The computed font of a select exposes that the entry has a match": `:autofill` matches during a preview, so the page can see that state anyway, in upstream Firefox too.
- "first-letter-bidi-preserved-newline-crash.html needs a left-to-right first line to reach 176c3215a057 again": the test really doesn't reach that code any more, but neither does the suggested case. A build without the code survived 630 combinations of text, direction and `white-space` with 252 sequences of widths each. 8b1efb4bfd75 splits the frames first, so the code is a second line of defence now, and I left the test as it is.

### What an honest user could notice

- Floats with cloned decorations move to the next column or page again, instead of sticking out.
- Tall images and floats in fixed-height column sets, nested or printed, appear in the second column instead of outside the container.
- No scroll bar and no cut accents in one-line textareas while an autofill entry is highlighted.
- `::first-line` stays right after a script removes a block at the edge of a column, or a lone table cell.
- `text-decoration-inset` works at the end of a `::first-letter`, also with percentages.

### Tests

The opt build that I tested has the C++ and CSS of the eight commits, plus the math change that I dropped afterwards. I didn't rebuild without it.

- wpt css-break, css-multicol, css-pseudo, css-text-decor, css-ruby, mathml/relations: 11900 checks, 38 unexpected. 35 of them fail on `ipc` too; the other three were timeouts under load (css-multicol/spanner-fragmentation-010, css-pseudo/active-selection-025, css-pseudo/first-letter-005) and passed when repeated.
- crashtests layout/base, layout/generic, layout/mathml: 1412 loaded, 0 unexpected.
- mochitest test_autofill_preview_size.html: passed.
- reftests forms/textarea, forms/select, columns, pagination, first-line, first-letter, mathml, text-decoration: 527 successful, 4 unexpected. decoration-css21 fails on `ipc` too; first-line/parent-style-2 and -3 look the same on `ipc` (see "Tests" above). The fourth was my new autofill-preview-short-line: its reference had another width. With that corrected, forms/textarea passes completely (27).
- The new or extended tests of 946af4e8e458, a53e45dd9435, 1d1820f259b4, 523e7bad8a96, c3d247e349f0 and 10762551c9c7 fail on the build of prime without my changes, as they should.
- No "Processing error" in any log. No debug build this time, and no random pages apart from the check for 176c3215a057.
