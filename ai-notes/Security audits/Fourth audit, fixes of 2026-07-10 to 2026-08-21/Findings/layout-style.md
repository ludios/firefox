# layout-style

Three findings: one real security variant (upstream has it too), one crash that the fork introduced, and one pair of hardening nits without effect. File and line references are for `/home/at/tmp/secaudit4-src` (11a6f5f59bd1). Upstream was checked at `origin/main` e98bc733c15b. Reproducers are in `/home/at/tmp/secaudit4/work/layout-style/t/`; run them with `python3 run.py [--dbg] [--port P] [--wait S] PAGE` in the directory above it.

## 1. The attr() taint is lost if a custom property gets registered while a transition of it runs

**Rating:** CONFIRMED, reproduced (optimized build).

**Severity:** moderate, like the original (sec-moderate). The taint exists so that injected CSS can't send the value of an attribute (a CSRF token, for example) to a server by using it as a URL. This bypasses it. No memory safety problem.

**Original fix:** bug 2059168, ebe1ad9344b1 "Keep the attr tainting value when turning computed values into declared values". A transition turns computed values back into declarations and puts these into the cascade again; the taint was lost on the way. The fix added `VariableValue::explicitly_attr_tainted`, which `ComputedValue::to_declared_value` sets (`properties_and_values/value.rs:418`). Incomplete: only `VariableValue::is_attr_tainted()` reads the flag, and two places that parse such a value again don't ask.

**Variant (two places, both in `servo/components/style/`):**

1. `substitution/mod.rs:935-944`, `substitute_chunk`. The value has no references any more, so it takes this return, which says "not tainted" whatever `source.explicitly_attr_tainted` is:

        // Easy case: no references involved.
        if references.is_empty() {
            let result = &css[start..end];
            return Ok(Substitution::new(
                Cow::Borrowed(result),
                first_token_type,
                last_token_type,
                Default::default(),
            ));
        }

   It is reached from `cascade_custom_property` (`properties/cascade.rs:1825`) through `substitute_references_if_needed_and_apply` (`custom_properties.rs:743`).

2. `properties_and_values/value.rs:696-705`, `CustomAnimatedValue::from_declaration`, in the branch for a property whose registration isn't universal:

        SpecifiedValue::compute(
            &mut input,
            registration,
            &value.url_data,
            context,
            AllowComputationallyDependent::Yes,
            /* attr_taint */ Default::default(),

   `value.is_attr_tainted()` can be true here. Keyframes of a transition keep uncomputed declarations, which are read again after a style sheet change.

**Path:** `--w` isn't registered. `@starting-style` gives it `attr(data-leak type(<url>))`, and `transition: --w 100s allow-discrete` holds that start value. `background-image: var(--w)` stays `none`, because the value is tainted. Then a second sheet with `@property --w { syntax: "<url>"; ... }` applies. The value of the running transition is parsed again as a registered `<url>` without a taint, and `background-image` fetches it.

**Reproducer:** `t/taint1.html` with `t/reg.css`. Before the registration: `bg=none`. After: `bg=url("http://127.0.0.1:.../SECRET-dut.png")`, and the server gets requests for it. The page's script only inserts the second sheet; a slow `<link>` or `@import` should do the same without script (not tried).

**Refuted?** `?noreg` (no registration) stays at `none`. `#ctl`, which has the same `attr()` and registration but no transition, gets the initial value, so the normal path does block it. No earlier report or fork commit mentions it.

**Upstream:** has it too; both places are the same in `origin/main`.

**Suggested fix:** in `substitute_chunk`, return `source.explicitly_attr_tainted` as the taint in the easy case, and add the range to `attr_taint` if the caller passed one. In `from_declaration`, pass an `AttrTaint` that covers all of `value.css` if `value.is_attr_tainted()`, and mark the result as tainted. Fix both: I didn't determine which of the two the reproducer needs. `compute_variable_value` (`custom_properties.rs:~82`) also passes `AttrTaint::default()` and is worth the same treatment. A test can be made from `t/taint1.html`.

## 2. A page can crash its content process with duplicate hashes in `integrity` (fork regression)

**Rating:** CONFIRMED, reproduced (optimized and debug build).

**Severity:** low. It is a release assertion, so a safe crash, of the page's own process only.

**Original fix:** not one of this group. The fork's e183dbe0274c "Compare the integrity metadata of cached style sheets", with a83f622425f3, which followed finding 2 of the second variant audit.

**Variant:** `layout/style/SharedSubResourceCache.h:686-687`, `LoadStarted`:

    auto& value = mLoading.LookupOrInsert(aKey, &aValue);
    MOZ_RELEASE_ASSERT(value == &aValue, "Should've been coalesced");

It needs a key relation that is transitive. `SheetLoadDataHashKey::KeyEquals` (`layout/style/Loader.cpp:224-239`) compares a preload with a consumer in one direction only, with `SRIMetadata::CanTrustBeDelegatedTo` (`dom/security/SRIMetadata.cpp:163`). That compares the number of hashes, then checks that each of its own hashes is in the other list. With duplicates that isn't set equality.

**Path:** with hashes A, B and C, the consumers `{A,B,C}` and `{A,A,B}` don't match each other, so there are two pending loads of one URL. A `<link rel=preload>` with `{A,B,C}` matches both, but takes over only one. The other pending load belongs to a same-origin iframe; its loader starts it while the preload is still loading, `LookupOrInsert` finds the preload, and the assertion fails.

**Reproducer:** `t/sri3.html` (two alternate style sheets, one of them in an iframe, and a preload). Debug: `Assertion failure: value == &aValue (Should've been coalesced), at ...SharedSubResourceCache.h:687`. Optimized: the tab crashes; allow 30 seconds on a busy machine. The control `sri3.html?ctl`, without the first consumer, doesn't crash.

**Refuted?** The other relation that isn't transitive, a consumer without integrity metadata that matches every preload, is handled: `Loader::CreateSheet` makes the preload take over that pending load. Tried in `t/sri4.html`: no crash. Duplicates are the only hole that I found.

**Upstream:** doesn't have it. There, consumers with different metadata have equal keys, so they never become two pending loads.

**Suggested fix:** don't append a hash that the list already has in `SRIMetadata::operator+=` (`dom/security/SRIMetadata.cpp:109`). Equal length plus containment is then set equality. Note that its debug assertion `mHashes.Length() > 1` has to go or change.

## 3. Two more reads of a `Result` after its error was ignored

**Rating:** WEAK (read). No security effect; hardening only.

**Original fix:** bug 2058623, 1fab04c3f9fe: the result of a failed split of a link was used.

**Variant:** both log "failed, but ignored" and then go on to `inspect()`, which only a debug assertion guards.

- `editor/libeditor/HTMLEditor.cpp:6338`, `SetAttributeOrEquivalent`: `if (count.inspect())` on a `Result<size_t, nsresult>`. An undefined number, used only to decide whether to remove an HTML attribute.
- `editor/libeditor/HTMLTableEditor.cpp:1208`, row insertion: `insertNewRowResult.inspect().IgnoreCaretPointSuggestion()`. Sets a flag in the `Result`'s own unused storage.

A scan of the whole tree for this pattern (1,726 uses of `isErr()`, `work/layout-style/s/iserr2.py`) found no others. **Upstream:** has both. **Suggested fix:** move the use into an `else`.

Also, not a security matter: the check that 1fab04c3f9fe added in `HTMLEditorDataTransfer.cpp` (~998) looks inverted. It asks whether the link is inside the caret's container, not whether the caret is inside the link, so after pasting a link the caret stays in it. Upstream too.

## Weak leads

- `css::Loader::LoadInlineStyle` (`Loader.cpp` ~1959-2045) still holds the `WithInlineEntryHandle` entry while `ParseSheet` runs. This is the pattern of 2061299. I found no way to run script or reach the table again in between; inserting after the parse would end the question.
- `AttrType::Unit` (`attr.rs`) doesn't check that the attribute ends after the number: `data-x="1 foo"` with unit `px` gives `1 foopx`. Still tainted; a spec bug.
- `Animate for Value` (`value.rs` ~228) keeps only the taint of `self`, not of the other operand. Only numeric values get there.
- `link-parameters: param()` (a Nightly pref) hands a string to `env()` in SVG images without the taint.
- `nsFlexContainerFrame::PopulateReflowOutput` (~6163) subtracts from `AvailableBSize()` without the check for an unconstrained size that 2063893 added to the grid. It needs incomplete children in an unconstrained reflow, which I couldn't find a way to get; the result would be a wrong size.
- Random paged documents (small pages, tables with header and footer groups) sometimes paginate forever at 100% CPU. Denial of service only.
- One content process crash in the paged fuzzing (seeds 2170-2179 of an earlier generator) never came back in about 350 later documents. Unexplained.
- Fatal debug assertions from fuzzing, without a crash in the optimized build: `nsTextFrame.cpp:11877`, `nsLineLayout.cpp:3618` and `:3699`, `nsDisplayList.h:197` (read, no memory effect seen); `nsTableFrame.cpp:2595`, `nsCSSFrameConstructor.cpp:9169`, `DocAccessible.cpp:1980` when printing (not investigated).

## Bugs of the group

| Bug | What it was | Result |
| --- | --- | --- |
| 2014830 | animation timing overflow | complete, no variants found (read only the diffs; the third audit covered it) |
| 2045604 | canvas text run after `mozPrintCallback` changed things | complete, no variants found (real fix is d2254bc487e1; parent objects of all canvas contexts read) |
| 2046964 | stale first-continuation and first-in-flow caches | complete, no variants found (all setters read) |
| 2053272 | `StyleTextOverflowSide` read from the wrong variant | complete, no variants found (272 union reads in C++ read) |
| 2053578 | first-in-flow cache when a continuation stops being fluid | complete, no variants found (all setters read) |
| 2053580 | `nsFind`, whole-word search | complete, no variants found (all of `nsFind.cpp` read) |
| 2053631 | load events fired while the loader's table is in use | complete, no variants found (entry handles in layout/, dom/base and dom/script read, except those listed below); see also finding 2 |
| 2054161 | promise made in `FontFaceSet` in an unsafe region | complete, no variants found (code read) |
| 2054742 | table cells whose page-split row goes away | complete as far as read; ~900 paged fuzz documents; `PositionedTableParts` registration and collapsed borders not read |
| 2054788 | `nsFind`, soft hyphens | complete, no variants found (all of `nsFind.cpp` read) |
| 2055303 | absolutely positioned children of moved inline continuations | complete, no variants found (`AbsoluteContainingBlock.cpp` read, with the later fixes) |
| 2056795 | deferred loads started too early | complete, no variants found |
| 2057204 | untrusted drop on a file input | complete, no variants found (all native listeners, DataTransfer checks and editor drop read) |
| 2057778 | target in another document after `beforematch` | complete, no variants found (other callers of the revealing algorithm read) |
| 2058616 | simplified `clamp()` with `anchor-size()` | complete, no variants found (`calc.rs` simplification read; 48,000 random `calc()` values in the debug build) |
| 2058623 | result of a failed split used | variant: see 3 (no effect) |
| 2058667 | frame kept over a mouse event | complete, no variants found (callers of `GetPrimaryFrame(FlushType)` read) |
| 2059139 | first-letter range past the text run | complete, no variants found (all cluster and ligature checks read) |
| 2059168 | `attr()` taint lost in transitions | variant: see 1 |
| 2059655 | tainted range relative to the wrong string | complete, no variants found (other substitution routes read) |
| 2061292 | stale anchor of another document in `ScrollToAnchor` | complete, no variants found (anchor maps, scroll anchoring and content-visibility loops of `PresShell` read) |
| 2061299 | page style actor created while a sheet parses | complete, no variants found; one weak lead |
| 2062419 | raw pointers over script in the editor | read only the diff; upstream's static analysis covers the siblings |
| 2063893 | grid arithmetic on an unconstrained size | complete, no variants found (block, flex, fieldset and row-group code checked for the same arithmetic); one weak lead |

## Not covered

- Entry handles and entry pointers not looked at: `PerformanceContainerTiming`, `DocAccessible`, `nsAnimationManager`, `TimelineManager`, `EffectCompositor`, `XULBroadcastManager`, the `IdentifierMapEntry*` users in `Document` and `ShadowRoot`, `FontFaceSetDocumentImpl`, the second half of `SharedScriptCache`, and gfx.
- Tables: see 2054742. `adoptNode` and `document.open` in the middle of these operations were only considered while reading the fixes of 2057778 and 2061292. The mutation fuzzing (1,936 documents optimized, 1,023 debug, no memory error) doesn't use them.
- JS actors that accept untrusted events from pages.
