# layout-style

75 commits, 64 bugs. Line numbers are for `/home/at/tmp/secvar2-src`. "b12" is `~/tmp/ffperf-wk/b12/obj-perf/dist/bin/firefox` (optimized, no assertions, contains all the original fixes named here). Test files and drivers are in `/tmp/secvar2/work/layout-style/`. All five findings are in upstream `origin/main` too (the code there was compared); the fork didn't introduce any of them.

| | Rating | Severity guess |
|---|---|---|
| 1. Use after free of a style sheet's parent while it is wrapped | CONFIRMED, reproduced (with privileged GC/CC timing) | high |
| 2. The style sheet cache ignores Subresource Integrity | CONFIRMED, reproduced, also between documents | low to moderate |
| 3. Print: replicas of a fixed element outlive the original | wrong state CONFIRMED, reproduced with controls; a memory-safety effect was not found | low, unless a dereference turns up |
| 4. Inline table editing inserts before a generated cell | CONFIRMED, reproduced, null pointer write | low |
| 5. `unwrap()` of an error in the editor | WEAK: the code is wrong, no input reaches it | hardening |

## Findings

### 1. Use after free of a Document (or ShadowRoot, owner node, sheet) while the parent chain of a style sheet is wrapped

**Rating:** CONFIRMED. Reproduced in b12 in the content process: SIGSEGV at `call *0x8(%rax)` with rax = 0xe5e5e5e5e5e5e5e5 (jemalloc's poison).
**Severity:** high. It is a virtual call through freed memory, from web content. It depends on GC and CC timing, as the original bugs do.

**Original fixes (incomplete):** 2079687 (e54211ea08ef: `parentRule` etc. return strong references), 2081980 (a471ebfcf8fa: the same for `parentStyleSheet`), 2081982 (309a5a015112: `kungFuDeathGrip` in `StyleSheet::WrapObject`), 2089704 (058133494935: `ownerNodeForBindings`; not in the group list). They keep the sheet or rule itself alive while it is wrapped, but not the objects that are wrapped on the way, as its parents.

**Variant:** `layout/style/StyleSheetInlines.h`, `StyleSheet::GetParentObject` (from line 11) returns raw pointers which the sheet itself holds weakly:

    if (mDocumentOrShadowRoot) {
      return dom::ParentObject(&mDocumentOrShadowRoot->AsNode());
    }
    if (mOwningNode) {
      return dom::ParentObject(mOwningNode);
    }
    return dom::ParentObject(mParentSheet);

and `dom/bindings/BindingUtils.h`, `WrapNativeISupports` wraps such a parent without a reference to it (`xpcObjectHelper helper(ToSupports(p), cache);` holds a raw pointer).

**Path:**
1. The page keeps only a `CSSRule` R of a sheet in a document that it made with `document.implementation.createDocument(XHTML, "style")` (the root is a `<style>` without children; the rule comes from `insertRule`). The wrappers of the document and the sheet have been collected.
2. An incremental CC is in progress and has the document in its garbage. A major GC is pending.
3. `R.parentStyleSheet` → `StyleSheet::WrapObject` (holds the sheet) → `CSSStyleSheet_Binding::Wrap` → `FindAssociatedGlobal(cx, sheet->GetParentObject())` → `WrapNativeISupports` → `XPCOMObjectToJsval` → `nsINode::WrapObject` → `XMLDocument::WrapNode` → `XMLDocument_Binding::Wrap` → `BindingJSObjectCreator::CreateObject`.
4. `CreateObject` allocates the JS object before it takes its reference (`mNative = aNative`). The allocation starts the pending GC; `nsCycleCollector_prepareForGarbageCollection` finishes the CC, which frees the document.
5. `mNative = aNative` calls `AddRef` on the freed document.

**Evidence:** `PAGE='ps4.html#empty' N=5 ROUNDS=1 timeout 60 python3 -I /tmp/secvar2/work/layout-style/ps.py` (page `t/ps4.html`, gdb log `t/gdb.log`). gdb shows the GC inside `CreateObject` for the XMLDocument, with a reference count of 1 before it and 0xe5 bytes after it.

**What limits it:** the reproducer uses `Cu.forceGC` and `Cu.ccSlice` from a system sandbox, and the pref `javascript.options.mem.gc_allocation_threshold_mb=1`, to get the timing. I didn't show that page content alone gets it. If the `<style>` has children, the document isn't freed right away (`ContentUnbinder` holds it), only unlinked.

**Same root cause:** every object whose parent object is the sheet starts the same chain: `Rule::GetParentObject` (`Rule.h:116`, `mSheet`), `ServoCSSRuleList::GetParentObject` (`ServoCSSRuleList.h:40`), `MediaList::GetParentObject` (`MediaList.cpp:40`), and the declarations of rules. Those weren't run.

**Fix:** hold the parent while it is wrapped, in one place for all bindings. In `WrapNativeISupports`:

    JS::Rooted<JSObject*> retval(cx);
    {
      nsCOMPtr<nsISupports> grip = ToSupports(p);
      xpcObjectHelper helper(grip, cache);
      ...
    }
    return retval;

and the same around `parent->WrapObject(cx, nullptr)` in `WrapNativeHelper<T, true>`, with the result rooted. The reference must be released before the raw object is returned, or the hazard analysis fails: 2081982 was backed out twice for that. Whether every `T` there can be addref'd wasn't checked.

The smaller fix is in `StyleSheet::WrapObject`: hold the document or shadow root, the owner node and the parent sheet too, next to the `kungFuDeathGrip`. That also covers rules, rule lists and media lists, because wrapping their parent goes through this function. It leaves the same trap for other classes whose parent object is a weak pointer.

### 2. The in-memory style sheet cache ignores Subresource Integrity

**Rating:** CONFIRMED, reproduced in b12.
**Severity:** low to moderate. `integrity` isn't enforced if a document of the same partition has loaded the same URL without it before, and the sheet is still in the cache. So an attack needs control of the file on the CDN, and a load without `integrity` on the same site.

**Original fix:** 2079209 (ee6eaa5a9b93) added "loaded as image" to the cache key. The question there, which properties of the consumer belong in the key, has this second answer.

**Variant:** `layout/style/Loader.cpp`, `SheetLoadDataHashKey::KeyEquals` (line 226) compares the metadata only if exactly one side is a preload:

    if (mIsLinkRelPreloadOrEarlyHint != aKey.mIsLinkRelPreloadOrEarlyHint) {
      ...
      if (!consumerPreloadMetadata.CanTrustBeDelegatedTo(linkPreloadMetadata)) {

and `Loader::CreateSheet` (line 1072) clones the cached sheet without looking at `sriMetadata`: `sheet = cacheResult.mCompleteValue->Clone(nullptr, nullptr);`.

**Path and evidence:**
- One document, `t/sri/i.html`: `<link href=s.css>`, then `<link href=s.css integrity="sha256-AAAA…">` → the second one fires `load` and its rules apply. The same wrong hash with an uncached URL fires `error`.
- Two documents from `http://127.0.0.1`, `t/sri/a.html` (no integrity) and `b.html` (wrong hash): b alone → `error`; a, then b → `load`.

**Refutation tried:** the script cache checks this. `ScriptLoader::TryUseCache` and two more places call `LoadedScript::IsSRIMetadataReusableBy(aRequest->mIntegrity)` and evict the entry otherwise, so it isn't a deliberate rule for these caches.

**Origin:** since the cross-document cache of 2020 (088eb7522a08, c839695adcba).

**Fix:** treat a hit as a miss if the consumer's metadata isn't empty and can't be delegated to that of the cached sheet. In `KeyEquals` the relation must stay symmetric for a hash table, so the simple version is to compare the metadata of both keys for equality; the version with fewer reloads checks after the lookup, as the script loader does. Loads that are still in progress (`mLoading`, `mPending` hits) need the same check.

### 3. Print: replicas of a fixed-position element outlive the original if its placeholder isn't on the first page

**Rating:** the wrong state is CONFIRMED, reproduced in b12 with two controls. I found no crash and no memory-safety effect.
**Severity:** low as shown (content that should be gone is printed). The original bug was about frames in this state, so it deserves a fix.

**Original fix (incomplete):** 2083514 (ed6a5a08f468) makes the frame constructor rebuild more if an ancestor of a replicated fixed-position element is reframed during printing.

**Variant:** `layout/generic/nsIFrame.cpp:9587`, `nsIFrame::ContainsReplicatedFixedPosPlaceholders`:

    auto* ancestorPageContent =
        nsLayoutUtils::GetClosestFrameOfType(this, LayoutFrameType::PageContent);
    ...
    for (auto* f : ancestorPageContent->GetChildList(ChildListID::Absolute)) {

It looks only at the absolute list of the page that `this` is on. The original fixed frame is in the list of page 1; the lists of later pages have only replicas, whose placeholders aren't below `this`.

**Path:** an ancestor E of the element is on page 6; a container query sets `display: none` (or `flex`) on E in the static clone, which interleaves style and layout → `nsCSSFrameConstructor::ShouldRebuildFrameTreeForReplicatedFrames` is false → only E's frames are removed, with the placeholder and the original fixed frame → the replicas on pages 2 to N stay, for content that has no primary frame any more.

**Evidence** (`t/a2.html`, 12 pages, `#target::before { position: fixed }` in a container on page 6 whose query sets `display: none`; pages read with `mutool draw -F txt`):
- a2: page 1 has no "abcd1“", pages 2 to 12 still have it.
- a3 (control, E on page 1): no page has it. That is the case that the fix covers.
- a4 (control, no `display: none`): all 12 pages have it.

**Refutation tried:** all 24 variants `t/b_{iframe,img,input,svg,canvas,cq,list,table,abs,flex,mathruby,fl}_{none,flex}.html`, `w1`, `a1` printed without a crash in the optimized build. `ReplicateFixedFrames` uses `nsLayoutUtils::GetStyleFrame(content)->Style()`, a null dereference if it ran again for such content; I didn't find a way to that.

**Fix:** look at the lists of all pages, or only the first page's, for a replicated fixed frame whose placeholder is below `this`: start from `ancestorPageContent->FirstInFlow()`, if the page content frames are in one flow at that point, else walk the pages of the `nsPageSequenceFrame`.

### 4. Inline table editing inserts a cell before a generated `::before` cell

**Rating:** CONFIRMED, reproduced in b12; gdb shows a write through a null pointer.
**Severity:** low. A safe crash of the content process. It needs `contenteditable`, `document.execCommand("enableInlineTableEditing", false, "true")` and one click of the user on the editor's "add column before" button.

**Original fix (incomplete):** 2090123 (159d7613e3cc, 89e1e28730e1, 7d141c850d53) makes the callers of `GetMaybeGeneratedTableCellElementAt` ignore generated cells.

**Variant:** `editor/libeditor/HTMLTableEditor.cpp:153`, `HTMLEditor::CellData::AtIndexInTableElement`, gets the cell from the frame in its own way:

    Element* cellElement = Element::FromNodeOrNull(cellFrame->GetContent());

That is the generated element for `tr::before { display: table-cell; content: "g" }`.

**Path:** the button → `InsertTableColumnsWithTransaction` (line 830, `return EditorDOMPoint(cellData.mElement);`) → `InsertNodeTransaction::DoTransaction` → `nsINode::InsertBefore(td, ::before)`. `EnsureAllowedAsChild` (`dom/base/nsINode.cpp`) passes, because the parent node of the generated element is the row → `nsINode::InsertChildToChildList`: the generated element isn't in the child list, so its `mPreviousOrLastSibling` is null → `previousSibling->mNextSibling = aKid;` (line 2385).

**Evidence:** `cd /tmp/secvar2/work/layout-style; timeout 60 python3 -I cell.py cell.html` → crash of the content process. With `cellg.py` (gdb): SIGSEGV at `mov 0x48(%r12),%rdi` with r12 = 0 in `InsertChildToChildList`, stack as above. The control `cell.html#ctl` (no `::before`) inserts the column. The buttons for removing a column or row and for adding one after don't crash on this page; "add row before" wasn't run.

**Fix:** in `AtIndexInTableElement`, return `CellData::NotFound` if the element `IsInNativeAnonymousSubtree()`. Check that the loops over cells in this file advance in that case. And as defence in depth, throw `NotFoundError` in `EnsureAllowedAsChild` if `aRefChild->IsRootOfNativeAnonymousSubtree()`; `RemoveChild` has such a check already.

### 5. `InsertPaddingBRElementToMakeEmptyLineVisibleIfNeeded` unwraps an error

**Rating:** WEAK. The mistake is certain from reading, but I found no input that makes the call fail.
**Original fix:** 2089267 (521a9a00ef5e), a missing `return` after `isErr()` in `AutoDeleteRangesHandler::Run`.

**Variant:** `editor/libeditor/HTMLEditSubActionHandler.cpp:3023`:

    if (caretPointOrError.isErr()) [[unlikely]] {
      NS_WARNING(
          "WhiteSpaceVisibilityKeeper::DeleteInvisibleASCIIWhiteSpaces() "
          "failed");
    }
    caretPointOrError.unwrap().IgnoreCaretPointSuggestion();

`Result<CaretPoint, nsresult>` doesn't initialize its value for an error, and `unwrap()` only asserts, so this would release garbage `RefPtr`s.

**Missing link:** a failure of `DeleteInvisibleASCIIWhiteSpaces` there. The scanner is initialized, the text is editable, and nothing runs script during the deletion of text now. A script over all of `editor/` (`iserr.py`) found no other real case of this mistake. Came with cb42ef186c13 (bug 1996500 part 4).

**Fix:** `return caretPointOrError.propagateErr();` in the block.

## Weak leads

- 2089592 (8dc7ad9a543e), `nsCSSFrameConstructor::CharacterDataChanged`: with replicated frames it only posts a restyle of the root. `PresShell::DoFlushLayout` calls `RecalcQuotesAndCounters()` and then `ProcessReflowCommands()`, so a dirty reflow root (`contain: strict`) could reflow text frames with old offsets. No page found that gets there.
- `nsIFrame::PeekOffsetForLine`, a content hang, not memory safety: `Selection.modify("extend", "left", "line")` never returns on `t/sel.html#1` in b12 (gdb: always below `GetNextPrevLineFromBlockFrame`). The page wasn't reduced; `last.json` has the last step. The anchor was in the text child of a `textarea` in a `select`, the focus in `body`. Probably the outer loop goes back into a block that it just left.
- `PresShell::FlushPendingScrollResnap` and `FlushPendingScrollAnchorAdjustments` iterate raw `ScrollContainerFrame*` while they scroll. `ScrollbarActivity::ActivityStarted` sets an attribute without the script blocker that its siblings have (2073686). No trigger known.
- `ContentWillBeRemoved` after 2061395 returns after `RemoveLetterFrames` without `RecoverLetterFrames` if the container is recreated: rendering only.
- `GetNearestFragmentedTable` doesn't find the inner table from a caption of a fragmented table (next to 2075432): not followed.
- `nsPresArena::Allocate`/`Free` (2083301): a wrong size for a type and a double free are only `MOZ_ASSERT`ed; now that the arena is shared by all documents, a release check would be cheap hardening.
- `CSSNestedDeclarations.style` in a group rule passes the parent's rule type, so `allowed_in_rule` allows everything, e.g. `size` of `@page` (next to 2081985): harmless.

## Fork commits

I looked for unsafe code, raw pointers that are kept, and lifetime changes in the fork's own commits in `layout/` and `servo/components/style`. None of them brings back a state that a fix of this group removed.
- Read as diffs: retained text (de79142d8717, e1098de0a363, 73ff6de01cb5, dbe32ec07d15), grid (4b19410059f9, 087824a30acc), tables (c9a252cb2f9a), blocks and floats (8c6bbb8eaa61, 0835d177b581), clip chains (6f6908882fb9), deferred drops of style data (0050a72f38ac, b95e6fc46f52), the cache for comparing custom properties (f69ce5e86493), c001777ecd4f, 35da845a1a1a, 10bdce39f012, and the loader (b3078a77b295, 00fc8029d5b1, 0db604d4e0b6).
- Read in part: 78b501c645f6 (partial update of the cascade data): the message, the invalidation maps and the media query keys, not the update itself in the stylist.
- Only messages and stats: f917c7731054, 86ae343b788f, b5c3f7078644, 8f9925ed436d, 8efe15adca4a. For 02292d8ab891, f4836ebb6f12, 16d684ae6155, b407855b9b65, 7aedd565b6ae, 44f47c7a99b7 only a search for unsafe code.
- Not looked at: 1b5e1b64fed2 and the other `:has()` commits.

## All bugs of the group

"Read" means the diff and the code around it, with a look at the sibling places. "Diff only" means just that.

| Bug | What it was | Result |
|---|---|---|
| 2038439 | sheets not cleaned up when a Document or ShadowRoot goes away (fix 12e1a557224f; the group has its test, bug 2039065) | read; complete, no variants found |
| 2059110 | range freed in `ReplaceAnchorFocusRange` | read; complete, no variants found |
| 2061395 | frame constructor uses stale frames after letter frames are removed | read; complete, no variants found (weak lead: rendering) |
| 2068458 | text continuation offsets with first-letter | diff only; no variants found |
| 2072573 | opacity of text in the urlbar | not security |
| 2073686 | script in `ScrollbarActivity::BeginFade` | read; complete (weak lead: `ActivityStarted`) |
| 2074199 | scroll frame destroyed in `ScrollToCSSPixelsForApz` | read; complete, no variants found |
| 2075432 | table continuations with another border-collapse model | read; complete (weak lead: captions) |
| 2075977 | InspectorUtils with an element of another document | read; ChromeOnly, no variants found |
| 2076268 | generated content initializer, counter style scopes | diff only; no variants found |
| 2076983 | observers in the grid container frame | diff only; no variants found |
| 2077035 | `:visited` could be told from the touch target | read; complete, no variants found |
| 2077756 | frames for `area` elements | diff only; no variants found |
| 2078981 | text-overflow with a root textarea | diff only; no variants found |
| 2078993 | scripts in `AccessibleCaretManager` | diff only; no variants found |
| 2079035 | abspos children of later inline continuations | diff only; no variants found |
| 2079036 | damage area of a table cell out of range | read; complete, no variants found |
| 2079053 | editor's anonymous elements in another document | read; complete, no variants found |
| 2079062 | FontFaceSet promise and events | read, with the later rework 2080641; complete, no variants found |
| 2079209 | "loaded as image" missing in the sheet cache key | complete for that property; variant: see 2 |
| 2079252 | cached text provider in SVGTextFrame | read; complete, no variants found |
| 2079255 | block-break-before in multicol | read; complete, no variants found |
| 2079686 | unconstrained flex reflow pushes items | diff only; no variants found |
| 2079687 | weak `parentRule` / `ownerRule` | variant: see 1 |
| 2079924 | SVG text correspondence dirty flag | diff only; no variants found |
| 2079937 | Text node gone in `WhiteSpaceVisibilityKeeper` | read; complete, no variants found |
| 2079938 | `display: contents` pseudo-elements in SVG | diff only; no variants found |
| 2080119 | text-overflow with `line-clamp: no-ellipsis` | diff only; no variants found |
| 2080889 | autofill preview leaks through field-sizing | read; complete (related leaks are known 29) |
| 2081280 | external import in an SVG image | read; complete, no variants found |
| 2081380 | null check in a computed style getter | read; complete, no variants found |
| 2081781 | addresses in the base value of `random()` | read; complete, no variants found |
| 2081939 | frames that escape repeated headers | diff only; no variants found |
| 2081940 | abspos in inline containing blocks, floats | diff only; no variants found |
| 2081972 | `-moz-label-content` made two elements | diff only; no variants found |
| 2081977 | style changes in replicated subtrees | diff only; no variants found beyond 3 |
| 2081980 | weak `parentStyleSheet` | variant: see 1 |
| 2081982 | sheet freed while it is wrapped | variant: see 1 |
| 2081985 | declarations in `@position-try` inside `@scope` | read; complete (weak lead, harmless) |
| 2082009 | generated content bit lost in replicas | read; complete, no variants found |
| 2082033 | sync events for pending load triggers | diff only; no variants found |
| 2082040 | subdocument frame destroyed | diff only; no variants found |
| 2082044 | inline style declaration and the CC | read, except for the body of `GetKeptAliveByDocument`; complete, no variants found |
| 2082064 | file input's label (middle cropping) | diff only; no variants found |
| 2082075 | selection in generated content after a caret move | diff, and about 125,000 random `Selection.modify` calls (without "line") with no boundary in generated content; no variants found |
| 2082205 | cached styles array changed during iteration | read; complete, no variants found |
| 2082450 | continuations left without reflow | read; complete, no variants found |
| 2083139 | grid computed style getters | read; complete, no variants found |
| 2083301 | frame arenas process-global | read; complete (weak lead: hardening) |
| 2083514 | ancestors of replicated fixed frames reframed | variant: see 3 |
| 2083733 | resource timing for cached cross-origin imports | read; complete, no variants found |
| 2086062 | refcount of `SVGContextPaint` across threads | diff only; no variants found |
| 2088658 | frame constructor | read; complete, no variants found |
| 2089267 | missing return after an error in the editor | variant: see 5 |
| 2089592 | text changes with replicated frames | read; weak lead |
| 2089704 | weak owner node (058133494935, not in the group list) | variant: see 1 |
| 2089819 | buffer for `getIntercepts` | diff only; Skia's limit of 2 per glyph is from memory; no variants found |
| 2090088 | flex container grows to max-bsize | diff only; no variants found |
| 2090109 | `moveBefore()` without a restyle | diff only; no variants found |
| 2090123 | generated table cells in the editor | variant: see 4 |
| 2090147 | cleanup after a failure in `BuildTextRunsScanner::FlushFrames` | diff only; no variants found |
| 2090182 | first-letter frame in the overflow list | diff only; no variants found |
| 2090620 | continuation pointers in `nsSplittableFrame` | diff only; no variants found |
| 2090996 | `@position-try` changes other longhands | read; complete, no variants found |
| 2091877 | one-line fix in `nsIFrame.cpp` | diff only; no variants found |
