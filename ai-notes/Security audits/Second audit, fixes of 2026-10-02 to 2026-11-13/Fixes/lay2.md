# lay2: fixes for findings/layout-style.md

Working copy `~/tmp/ffperf-wk/sec-lay2` (branch `sec`), build of the same name on aclank, unfixed build `sec-fin`. New tests were run on both: `sec-lay2.t/basetest.sh` on aclank lays the test files over a throwaway overlay of a copy.

## Commits, in order, on 3e6740940888

1. cd367d075b13 Hold a native object from the start of its wrapping
2. 93ef4aa4e6eb Compare the integrity metadata of cached style sheets
3. 413d11fdcc74 Print: find replicated fixed-position frames on all pages
4. 2793c46b500d Insert table cells into the row next to generated cells
5. 22af1f711bdd Don't insert a node before native anonymous content
6. 88434c9fd604 Editor: return an error instead of unwrapping it
7. f4e6c1b71dbb Don't leave the line when moving the caret to it
8. 6aecb53e65bd Block scripts in ScrollbarActivity::ActivityStarted()
9. f73efd741385 Let a preload find a style sheet behind an expired one
10. 6566c2866a4e Skip generated table cells that aren't in a row element

The first eight were built together, and the last two together, not one by one. Two messages name a commit of this list by its hash, which has to be updated if the commits are picked elsewhere: 9 names 93ef4aa4e6eb, 10 names 2793c46b500d.

## 1. Use after free while the parent of a style sheet is wrapped: fixed

- Confirmed: `ps.py` with `ps4.html#empty` crashes `sec-fin` with signal 11.
- Neither of the two fixes in the finding. The cause is that the generated `Wrap()` takes its reference to the native object only after it has allocated the JS object. It has to take that reference anyway (the JS object owns it), so `BindingJSObjectCreator` now takes it in its constructor, and the generated code creates that object first, before `GetParentObject()` is wrapped.
- Cost: none measurable. It's the same AddRef, a few lines earlier. User instructions per iteration of a loop, unfixed and fixed build, two runs each: `document.createTextNode("")` 13677/13639 and 13570/13603, `new Range()` 10620/10571 and 10544/10578, `new DOMRect()` 9496/9367 and 9341/9322. The times differ by -1 to +3%, which is about the noise between runs. Only the rare exits (wrapping failed, or wrapping the parent wrapped us already) now release a reference.
- `ps4.html#style` doesn't crash the unfixed build, but shows the same: the owner node of the sheet is `null` after the wrapping, because it was collected during it. It's the `<style>` element on the fixed build. `#link` says nothing, as its rules can't be read from a file: page.
- Covers every class: each parent object is wrapped by its own generated `Wrap()`, and also the object itself if a getter returns a weak pointer. Every type can be referenced there, because `BindingJSObjectCreator` already had a `RefPtr<T>` for all refcounted ones.
- Hazard analysis: `Wrap()` returns a bool and gives the object back through a rooted handle, so no raw `JSObject*` is live when the reference is released. The hazard analysis itself can't run here.
- Other ways in, checked by reading: all overrides of `WrapObject` and `WrapNode` that do more than call the generated function don't allocate before it; objects wrapped by XPConnect (parents without a wrapper cache) are held by `XPCWrappedNative::GetNewOrUsed`; globals (`CGWrapGlobalMethod`) are held by their callers and weren't changed.
- `kungFuDeathGrip` in `StyleSheet::WrapObject` (bug 2081982) is redundant now. Left, as it's upstream's.

## 2. The style sheet cache ignores Subresource Integrity: fixed

- `SheetLoadDataHashKey::KeyEquals`: two regular loads (or two preloads) match only if each side's metadata can be delegated to the other's, i.e. the same hashes in any order. The rule for a preload and its consumer is unchanged. Hits on complete, loading and pending sheets all go through this key.
- **Second hole, not in the finding:** `SharedSubResourceCache::Insert` used `InsertOrUpdate`, which keeps the old key. A preload with hash X that has expired is replaced by a sheet loaded without `integrity`, which then sits under the key of the preload, and a `<link integrity=X>` in a third document gets it unchecked. Reproduced (the mochitest). Now the old entries are removed first.
- **A crash that the first version of this fix would have added**, found by re-reading: deferred loads (`media=print`, alternate sheets) of one URL can now be two entries, one without a hash and one with hash X. A preload with X matches both. If it takes over the one with X, the other one is started while it equals a load in progress, and `LoadStarted` has a `MOZ_RELEASE_ASSERT` against that. `CreateSheet` now lets the preload take over the entry without a hash. With that, no pending load ever equals a loading one: checked for each way a load is deferred, coalesced or started. The web platform test has both orders.
- The in-memory cache of scripts already compares the metadata (`IsSRIMetadataReusableBy`).
- Functional bug fixed on the way: a link without `integrity` failed to load if it was coalesced with one whose hash was wrong.
- Left: a preload with `integrity` that hits a complete sheet loaded without it fires `load`. A preload applies nothing, and its consumer is checked again, so nothing gets around the check.

## 3. Print: replicas of fixed-position elements: fixed

- Real for the page of the element, as in the finding, and for two more cases on the first page: a placeholder in a later continuation of the removed frame (the removed element spans pages), and one inside an absolutely positioned descendant. Each has a reftest that fails on `sec-fin`.
- The lists of all pages are searched, not only the first one's, since a frame that is inserted later goes into the list of the page of its parent.

## 4. Table editing next to generated cells: fixed

- Not with `NotFound` from `AtIndexInTableElement`, as the finding proposed: adding and removing rows find the row through any cell, so tables with `tr::before { display: table-cell }` would stop working. New cells go to the start of the row for `::before` and to its end otherwise.
- **Second way to the same crash, not in the finding:** the button that removes a row, if a cell of that row spans the next one and the next one starts with a generated cell. Reproduced on `sec-fin`.
- Deleting a column failed halfway at a generated cell; it skips it now.
- `EnsureAllowedAsChild` throws `NotFoundError` for a native anonymous reference child: one flag test, only if there is a reference child. No test, as no caller is left that gets there.

## 5. Missing return in `HTMLEditSubActionHandler.cpp`: fixed

No test: no input is known that makes the call fail.

## Weak leads

- `PeekOffsetForLine`: real hang, the same as finding 2 of `~/tmp/secaudit3/findings/layout-style.md`. If a line ends with generated content, its last frame is the inline frame of the `::after`, and the leaf iterator of `GetNextPrevLineFromBlockFrame` never returns that, so it ran past the end of the line. An editor user reaches it with the up arrow. Fixed by stopping at the end of the line, with a crashtest. `peek.html` and `peeked.html` of that audit hang `sec-fin` and give the same result as their controls now; Shift+Up, sent as a real key, too.
- `ScrollbarActivity::ActivityStarted`: fixed with the script blocker that its two siblings have. No trigger known, so no test.
- `PresShell::FlushPendingScrollResnap`: left. It iterates raw frames without a script blocker, but no way is known to run a script in `TryResnap`.
- `CharacterDataChanged` with replicated frames: left, no page found that reflows before the posted restyle.
- `GetNearestFragmentedTable` from a caption: dropped. Captions aren't in the cell map, which is what the fragmented tables can't update.
- `ContentWillBeRemoved` without `RecoverLetterFrames` (rendering only), the release checks in `nsPresArena` (hardening) and the rule type of `CSSNestedDeclarations.style` (harmless): left.

## Tests

"Unfixed" is `sec-fin` (same base commit), "fixed" the build of all eight commits.

- `dom/bindings/test/test_wrap_weak_parent_during_gc.html`: unfixed crashes (3 of 3 runs), fixed passes.
- `layout/style/test/test_resource_cache_integrity.html`: unfixed fails 2 checks, fixed passes.
- WPT `subresource-integrity/style-after-load-without-integrity.html`: unfixed fails 5 of the first 6 subtests, fixed passes 8 of 8. The last two are for the preload case; a build with only the first version of the fix crashes in them.
- WPT `css/printing/fixed-container-query-removal-00{1,2,3}-print.html`: unfixed fails all, fixed passes.
- `editor/libeditor/tests/test_table_editing_with_generated_cells.html`: unfixed crashes, fixed passes.
- WPT `selection/crashtests/selection-modify-line-to-unselectable-line-with-generated-content.html`: unfixed hangs, fixed passes.
- Plain mochitests of `editor/libeditor/tests dom/bindings/test dom/security/test/sri layout/style/test layout/base/tests layout/generic/test layout/forms/test layout/printing dom/html/test/forms`: 1142 tests, nothing unexpected.
- Chrome mochitests of `dom/bindings/test editor/libeditor/tests layout/style/test`: only `test_texteditor_keyevent_handling.html` fails, with the same 9 checks on both builds.
- WPT `subresource-integrity preload content-security-policy/style-src html/cross-origin-embedder-policy css/printing selection css/cssom`: 900 tests, two unexpected, `preload/link-header-preload-non-html.html` and `preload/single-download-preload.html`. Both time out on both builds. This run and the plain mochitests were before the preload case was fixed in `Loader.cpp`; after it, `subresource-integrity preload loading/early-hints html/semantics/document-metadata/the-link-element` were run, with nothing unexpected but the same two.
- `test_ext_webRequest_style_cache.js` and `browser_css_cache.js`: pass.

Trap: `--timeout-as-pass --max-timeouts 1000` stalls chrome-flavor mochitests on any build, also `sec-fin`. Use these flags with `--flavor plain` only.

## Follow-up: commits 9 and 10

1. **A preload with a hash and two complete sheets: true, fixed.** Since commit 2 a sheet without a hash and one with that hash can both be complete, and the preload matches both. On the build of commit 8, 10 of 16 preloads loaded again (which entry is found first depends on the hash of the URL and on how the table grew, hence 16 URLs in the test). If nothing usable is found, `CreateSheet` now looks for the sheet that the consumer would get. The debug assertion in `Insert()` only checks the first match, as `Lookup()` does. If the sheet with the hash is expired and the one without is fresh, the preload still loads and replaces both, which is right: the new one serves both kinds of consumers.
2. **`<td>` in a `<tbody>`: true, fixed.** Reproduced with `tbody::after` and a deleted row. An unset point alone isn't right for all callers: row deletion would stop with an error after it had already reduced the rowspan, so `InsertCell` returns `NS_OK` without a new cell, which its callers handle. Inserting a column didn't create a wrong cell, because `InsertTableCellsWithTransaction` refuses a parent that isn't a row, but it failed, for `tbody::after` after it had changed the other rows. It skips such a row now.
3. **A preload with a hash that is satisfied by a sheet without one: true, left.** The cost is only the head start of a preload, if pages of one site use the same sheet with and without `integrity`; the consumer still loads and checks its own. It isn't as easy as it looks: the preload may skip the complete sheet, but not loads in progress (that's the release assertion in `LoadStarted`), so `Lookup()` in the header shared with scripts would need a second mode, and the assertion in `Insert()` an exception for replacing a fresh sheet. Evicting the sheet instead would be short, but if the hash of the preload is wrong, links without `integrity` that would have hit the cache would fail with it.

Tests: `test_resource_cache_integrity.html` and `test_table_editing_with_generated_cells.html` have new cases, which fail on the build of commit 8 and pass now. Plain mochitests of `editor/libeditor/tests dom/security/test/sri` and `test_load_events_on_stylesheets.html`: 38258 checks, nothing unexpected. There is no debug build here, so the assertion in `Insert()` was built once as a release assertion: the mochitests above except most of the editor's, a temporary test of the reverse case in item 1 (14 of 16 preloads replaced a fresh sheet), and WPT `subresource-integrity preload html/semantics/document-metadata/the-link-element` didn't hit it. In that WPT run only the two tests that also time out on the unfixed build were unexpected.
