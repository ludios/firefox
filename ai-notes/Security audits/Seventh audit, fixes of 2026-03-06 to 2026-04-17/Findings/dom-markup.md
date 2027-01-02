# dom-markup: variants of upstream's fixes of 2026-03-06 to 2026-04-17

File and line references are for `/home/at/tmp/secaudit7-src`.

## Findings

None. The fixes of all 28 bugs are in this tree and hold (for 2024419, whose own fix was backed out, a later one does the job); I found no incomplete fix and no sibling with the same mistake that I could trace from an attacker to a bad effect.

This is the result of reading, not of running: no browser, shell or test case was started. The ASan build (`ffasan`) and the new debug build (`ffdbg-new`) didn't exist yet at 13:05 on 2027-01-01, and I had no candidate that needed them. Memory errors in XSLT, SVG lists and the tree builder are what a run of the group's test cases in the ASan build would still be worth checking.

## Weak leads

- `txMozillaXMLOutput::endElement` (dom/xslt/xslt/txMozillaXMLOutput.cpp) keeps a raw `Element* element` over `endHTMLElement(element)`, which can drop the last counted reference to an added `<tbody>` that script removed; only the deferred deletion of DOM nodes makes that safe. Hardening: `RefPtr`.
- `XSLTProcessRequest::Cancel` dereferences a null `mState` if it is cancelled after `Done()` (null crash at most).
- `nsHtml5TreeOperation::CreateHTMLElementWithRegistry`: `GetDocGroup()` can be null for a scoped-registry element in a document without a browsing context (null crash at most).
- `SVGSVGElement::SetCurrentTime` rechecks `mTimedDocumentRoot` after the first flush, but not after `FlushAnimations()` (null crash at most).
- `StyleSheetList`, `ChromeObserver` and `BFCachePreventionObserver` null their node pointer in `NodeWillBeDestroyed` without unlinking themselves from the observer list; this matters only if they were freed in the same `LastRelease` walk, and I found no path to that.

- macOS menus: `nsMenuGroupOwnerX::UnregisterForContentChanges` leaves its observer on a node that was outside the menu's subtree when it was registered and is inside it now; the wrapper would keep a raw pointer to the freed owner. Only browser code moves such nodes (`<command>`, `<key>`), and I know of no code that does.
- `nsContentUtils::StreamAppendHTMLUnsafe` (dom/base/nsContentUtils.cpp) parses straight into the target without the sanitization that `innerHTML` and `setHTMLUnsafe()` get in system and about: documents (`kParseFragmentPrivilegedDefaultSanitization`). Off by pref (`dom.template-for.enabled`), and no privileged code calls it. Worth closing before the pref is turned on.
- `nsExpatDriver::ResumeParse` checks `consumed <= passedToExpat + mExpatBuffered` only with `MOZ_ASSERT`. Only an expat that is already compromised inside its RLBox sandbox can violate it, and the effect that I see is a hang in `nsScannerIterator::advance`.
- `nsXMLContentSink::AddAttributes` uses `IsKnownNewAttr::Yes`, so the same compromised expat could give an element two attributes with the same name. I found no memory error from that.
- `L10nMutations` and `DOMLocalization` dereference `mDOMLocalization` or `mMutations` without a null check if they are used after unlinking (null crash at most).
- Deep recursion in XSLT over deep DOMs, and brotli blocks in which 3 bytes of input cause about 16 million commands without output: resource use only.

Refuted, so that nobody has to look again:

- `txStylesheetCompilerState::loadIncludedStylesheet` gives nested includes the principal of the URL before redirects (`mStylesheetURI`; only the base URI follows redirects), with default origin attributes. It doesn't decide what can be read: `DeterminePrincipalForCORSChecks` uses the loading document's principal.
- The dictionary of a `dcb` response: `BrotliWrapper` holds a raw pointer into `DictionaryCacheEntry::mDictionaryData`, which `UseCompleted()` frees although the wrapper has a reference to the entry. Every converter of a channel finishes its data before the `OnStopRequest` that calls `SetDecompressDictionary(nullptr)`, and the other channels count as users. zstd copies the dictionary.
- `CrossShadowBoundaryRange::UpdateCommonAncestor` uses `previousCommonAncestor` after dropping its reference: safe because DOM nodes are deleted by the cycle collector, later.
- `nsINode::sObserverChainSkipTo` and the observer bits (upstream bugs 2000355 and 2095047, newer than this group): the cached pointers are dropped on insertion, removal, `ParentChainChanged` of each unbound node and shadow root, and in `~nsINode`.

## Table

| bug | what it was | result |
|---|---|---|
| 2025969, 2025970, 2025971, 2025973, 2025976, 2025977 | XSLT: re-entrant evaluation with references into node sets and key tables | complete, no variants found (read nearly all of dom/xslt; nothing run) |
| 2024462 | SVG view fragment: raw root pointer over attribute changes | complete, no variants found (read) |
| 2026278 | SVG view fragment: `EndUpdate` unwinds the last script blocker | complete, no variants found (read) |
| 2024463 | DOMSVG*List indexes truncated by the bitfield | complete, no variants found (read all four lists and their items) |
| 2023925 | SVG filter enums read from IPC | complete, no variants found (read) |
| 2027425 | template insertion modes | complete, no variants found (read) |
| 2028289 | declarative shadow root fallback | complete, no variants found (read) |
| 2029071 | form and foster parent handles in tree operations | complete, no variants found (read nsHtml5TreeOperation.cpp completely) |
| 2025360 | pretty printer deleted while it's still in the observer list | complete, no variants found (read every class that calls `AddMutationObserver` in dom, layout, editor, widget and toolkit; all unlink on destruction and CC unlink, or die with the observed node, apart from the weak leads above) |
| 2029813 | attribute count from the sandboxed expat | complete, no variants found (read nsExpatDriver.cpp and the XML, XUL and XSLT sinks' handlers: counts, enums, byte indexes and columns are verified, and the element stacks handle a wrong nesting) |
| 2025740 | sanitizer: CSS at-rules | complete, no variants found (read; the two matches over rule types have no wildcard, so a new rule type must be classified) |
| 2029840 | sanitizer: SVG attributes | complete, no variants found (read) |
| 2022505 | SmartBlock's sanitizer configuration | complete, no variants found (read the diff and the other callers of `setHTML` and `new Sanitizer`; Reader View is the known 5B2) |
| 1362365 | ISO-2022-JP autodetection | complete, no variants found (read). Upstream restored the detection for plain text and its source view on purpose (bug 2048944, e78b04b8ca35); a guessed ISO-2022-JP can't reach an HTML document through a parent frame, a reload or the menu |
| 2020699, 2029707 | mozTXTToHTMLConv | complete, no variants found (read the file completely). Not reachable in the browser: only Thunderbird uses the converter |
| 2025888, 2025892 | nsMultiMixedConv: pointer into the tokenizer's buffer, state per part | complete, no variants found (read nsMultiMixedConv.cpp and IncrementalTokenizer.cpp completely, with the fork's 40fecb6b2604) |
| 2025067 | XSLT with 'strict-dynamic' | complete, no variants found (read only the diff; the fifth audit tested 15 other kinds of markup) |
| 2024965 | `Box`/`Rc` confusion in the localization FFI | complete, no variants found (read intl/l10n/rust's FFI with its C++ callers; compared creation and release by type in rsdparsa, neqo_glue, mozurl, urlpattern, uritemplate, http-sfv, signature_cache, speculationrules, mdns, happy_eyeballs, WebRender, wgpu and geckolib from a list of `into_raw`/`from_raw` lines, without reading all of their callers) |
| 2024419 | script changes `mRoots` while `TranslateRoots` iterates it | the original fix (removing sync localization) is backed out, here too: 20c57fce42e4 and 06cfb8749682. But the iteration is fixed otherwise: since upstream's 9d73551ec731 (bug 2099054, in this tree) `TranslateRoots` iterates over a copy with strong references. No variants found (read all of dom/l10n) |
| 2032039 | FreeType: MONO bitmaps in COLRv0 blending | complete, no variants found. The local patch was replaced by FreeType's own fix, which is in the vendored 68db2bb4a471: `tt_face_colr_blend_layer` has a case per pixel mode, and layers are now loaded with `FT_LOAD_NO_BITMAP`. Also read: WebRender's and Skia's copying of FreeType bitmaps by pixel mode |
| 2029458 | brotli: a block count that runs out is taken for missing input, and the 8 byte buffer overflows | complete, no variants found. Later updates (now 717514a67b3f) keep the fix; all three block switches return an error, and the sizes of raw dictionaries are checked. Read ProcessCommandsInternal, the ring buffer, compound dictionary and streaming code and the callers in HTTP, compression streams, WOFF2 and neqo; not the Huffman and context map readers, nor the encoder |
