# dom-markup

Paths and lines are for /home/at/tmp/secvar2-src. Test files: /tmp/secvar2/work/dom-markup/ (www/main.html, www/ext.svg, www/main2.html, www/ext2.svg, www/main3.html, srv.py, t1.py, t2.py).

## Findings

### 1. `<svg:use>` clones the forbidden nodes of another document into the page first and removes them afterwards, so their loads start and their inline event handlers run in the page

**CONFIRMED** (reproduced in the browser of 2026-12-26, headless, default prefs). Severity guess: moderate at most. A site must keep an SVG that an attacker controls on its own origin and reference it with `<use href>` (or accept markup with `<use href="/uploads/x.svg#g">`), and the page must not have a CSP against inline handlers. No click is needed, and the SVG's own response headers (`Content-Security-Policy: default-src 'none'; sandbox`) don't help.

- Original fixes: 23030960cbda (bug 1754522, only graphics elements in cross-document clones), 34184ccdb968 (2080652, forbid foreignObject), 8fc3285e0495 (2082327, no inline handlers in use shadow trees), d3d64436e967 (2082311, iframes inert in use shadow trees). All of them look at what is *in* the shadow tree.
- Variant: `SVGUseElement::UpdateShadowTree`, dom/svg/SVGUseElement.cpp:480-493:

        nsNodeInfoManager* nodeInfoManager = isCrossDocument ? NodeInfoManager() : nullptr;
        nsCOMPtr<nsINode> newNode = targetElement->Clone(true, nodeInfoManager, IgnoreErrors());
        ...
        if (RemoveForbiddenNodes(*newElement, isCrossDocument) == RootRemoved::Yes) {

- Path: `<use href="x.svg#g">`, x.svg has `<g id=g><foreignObject><h:img src=bad onerror=...>`. The deep clone creates the `img` with the page's NodeInfoManager. Creation has side effects: `HTMLImageElement::CopyInnerTo` calls `UpdateSourceSyncAndQueueImageTask`; `HTMLMediaElement` starts its load; `<input type=image>` starts its load; `HTMLDetailsElement::AfterSetAttr` posts a `toggle` event. `RemoveForbiddenNodes` then detaches the `foreignObject`. The event later reaches the detached node, whose document is the page: `EventListenerManager::CompileEventHandlerInternal` (dom/events/EventListenerManager.cpp:1184) refuses only when `element->IsInSVGUseShadowTree()`, and a removed node is not in it. So the handler is compiled in the page's global.
- Reproduced: `ontoggle` of `h:details open`, `onerror` of `h:audio`, `h:img` and `h:input type=image` in the external SVG each ran with `document.URL` = the page, `isConnected` = false, root = the detached `foreignObject`. Also with `svg.use-element.graphics-element-restrictions` = 2.
- Tried to refute: handlers of nodes that stay in the shadow tree (`<image onerror>`) are blocked as intended, so the pref was active; custom element constructors do not run for the removed nodes; a CSP of the page (`script-src 'nonce-a'`) does block the handlers (main3.html); cross-origin SVGs are not loaded at all (`SEC_REQUIRE_SAME_ORIGIN_INHERITS_SEC_CONTEXT`). 2072527 (external resource documents may only load data: URLs) doesn't apply, because the clones load as the page.
- Upstream: origin/main has the same code. On release builds `svg.use-element.block-inline-event-handlers` is false, so there a plain `<image onerror>` in the external SVG runs too (reproduced with the pref off), and this finding matters less. This fork is built as Nightly, where the pref is meant to stop exactly this.
- Fix: don't create the forbidden nodes in the page's document. Pass a filter to the deep clone (`nsINode::CloneAndAdopt`) that skips an element and its subtree when `CollectForbiddenNodes` would forbid it, with the same mode, and drop the removal afterwards. Cloning twice (first in the source document) doesn't work, since `SVGUseElement::mOriginal` is recorded from the direct source. For the same document the filter also avoids loading images twice for nodes that are thrown away. A smaller fix: a node flag "clone for use" that `CompileEventHandlerInternal` and `nsImageLoadingContent`/media look at; it leaves more places to forget.

## Weak leads

- Links in clones of another document: `<a href="javascript:...">` around a shape in an external SVG runs in the page when the user clicks it (reproduced, main2.html, default prefs). `block-inline-event-handlers` doesn't cover it. Needs a click; SVG 2 wants links in use trees to work, so blocking only `javascript:` in `SVGAElement` when `IsInSVGUseShadowTree()` would do.
- StaticPrefList.yaml, comment of `svg.use-element.block-inline-event-handlers`: "(other than onload and onerror, which are always blocked)" is wrong: with the pref off, `<image onerror>` in a use tree runs.
- nsHtml5TreeBuilder::appendProcessingInstructionToDocument (nsHtml5TreeBuilderCppSupplement.h:1721) asks the sanitizer `CommentsAllowed()` instead of `ShouldAllowProcessingInstruction()`, so with `comments: true` a disallowed processing instruction outside of `<html>` stays (parse of whole documents only; no script effect).
- nsTreeSanitizer::SanitizeChildren (nsTreeSanitizer.cpp, last branch) drops comments without `SanitizerAllowComments`, but keeps processing instructions, which the HTML parser makes now (no script effect: their data can't hold `>`).
- nsXMLContentSerializer::SerializeAttr: `<` and `>` in event handler attributes and `javascript:` URLs are not escaped, unlike the fast HTML path (XMLSerializer, innerHTML in XML, copy).
- nsGenericHTMLElement::GetInnerText (nsGenericHTMLElement.cpp:3300): raw `Document* doc` over a flush.
- txMozillaXMLOutput::endElement (~238): raw `element` after endHTMLElement dropped mCurrentNode; only the deferred deletion of nodes protects it. `mNotifier` may be null at AddScriptElement (believed unreachable).
- nsHtml5TreeOperation::AppendAtLocation: a failed insertion doesn't call AbortNodeInsertion (harmless now that mForm is strong).
- txXPathNodeUtils with a stale attribute index: safe crash in GetSafeAttrNameAt if script removes source attributes during a transform.
- DocGroup::AutoActiveConstructorRegistry (dom/base/DocGroup.h:106): raw `DocGroup*` over a custom element constructor; make it a RefPtr.
- CustomElementReactionsStack::InvokeReactions: the global isn't checked again between two reactions of one element (null dereference at most).
- nsGenericHTMLElement::ShowPopoverInternal: script in FocusPopover can adopt the popover and remove the attribute; the popover data is then cleared and QueuePopoverEventTask dereferences null (not tested).
- DOMSVG*List::InternalListLengthWillChange, out of memory: `mItems.Clear()` without RemovingFromList leaves items with stale indexes; bounds-checked, safe crash.
- Document::mOpenDialogs (Document.h:5950) holds raw `HTMLDialogElement*`; every path that I followed (attribute, unbind, adopt, moveBefore, parser) removes the entry, but an unbind that skips `CleanupSteps` would leave it dangling. A strong or weak array would be cheap.
- ImageDocument::HandleEvent / SetModeClass: mImageContent can be null after Destroy (null dereference only).

## Bugs of the group

Depth: "read" = the diff and the surrounding code and callers; "diff" = only the diff and the function it is in.

| Bug | What | Result |
|---|---|---|
| 2042058 | nsTreeSanitizer: strip `is` data | complete, no variants found (read; Sanitizer.cpp and the sanitizer in the HTML tree builder drop it too) |
| 2075930 (other group) | nsTreeSanitizer: `is` on `<style>` | complete, no variants found (read; serializers escape the value) |
| 2056792 | SVG list items after a list change | complete, no variants found (read all DOMSVG*List and the tear-off table) |
| 2058611, 2063871 (tests: 2086097) | form owner left behind when an insertion is aborted | complete, no variants found (read) |
| 2068340 | timing of custom element construction in XML | complete, no variants found (read) |
| 2068351 | form controls set after the parse | complete, no variants found (read) |
| 2068417, 2072432 (tests: 2092211) | reparenting during XSLT | complete, no variants found (read; no commit with the number 2068417 other than the tests) |
| 2075985 | document over SubmitSubmission | complete, no variants found (read) |
| 2075996 | XML pretty printing: root element check | complete, no variants found (read) |
| 2076705 | node document in the XML sink | complete, no variants found (diff and the sink) |
| 2076793 | canvas printToPDF for pdf.js | complete, no variants found (read; ChromeOnly, chrome callback, detached canvas; the viewer's data is checked type by type and only drawn as text; the fork's pdf.js uses the same path) |
| 2077385 | table cell index | complete, no variants found (read) |
| 2079032 | submit elements held strongly | complete, no variants found (read) |
| 2079253 | SMIL sample | complete, no variants found (read) |
| 2079257 | prefix atom in txXPathNodeUtils | complete, no variants found (read) |
| 2079677 | fieldset legend notifications | complete, no variants found (read) |
| 2079678 | registry for the parser's definition lookup | complete, no variants found (read) |
| 2079688 | listbox scroll position | complete, no variants found (read) |
| 2079783 | observer in txStylesheetCompiler | complete, no variants found (read) |
| 2081549 | ImageDocument token list | complete, no variants found (read) |
| 2082001 | ElementInternals::mForm | complete, no variants found (read) |
| 2082030 | definitions held in the XML sink | complete, no variants found (read) |
| 2082061 | document in media/image stream listeners | complete, no variants found (read) |
| 2082112 | update batches in SVGSwitchElement | complete, no variants found (read) |
| 2082118 | owner of TextInputListener | complete, no variants found (read) |
| 2082311 | iframes inert in use trees | variant: see 1 (with 2080652 and 2082327 of other groups) |
| 2082560 | selectedcontent | complete, no variants found (read; pref off) |
| 2083228 | radio group container and unlink | complete, no variants found (read) |
| 2083990 | xmlns values in fragment contexts | complete, no variants found (read; prefixes can't hold a space, `/`, `=` or `>`) |
| 2086295 | insertion after a constructor ran | complete, no variants found (read) |
| 2088645 | popover opened again during an attribute change | complete, no variants found (read) |
| 2088866 | innerText of scripts and Trusted Types | complete, no variants found (read; clones, moves, normalize, editor and Range changes drop the trust or keep the text) |
| 2089775 | txMozillaXMLOutput | complete, no variants found (read) |
| 2090126 | alt text of the image document | complete, no variants found (read) |
| 2090289 | XML sink and txMozillaTextOutput | complete, no variants found (read) |
| 2090902 | XML sink | complete, no variants found (read) |

## Not examined, or only partly

- HTMLInputElement.cpp: only radio groups, activation and submit clicks; not the file, colour and date pickers, nor the date/time widget.
- HTMLFormSubmission.cpp: only GetFromForm and the constructors, not the encoders.
- Scripted fuzzing or assertion builds: none. The only browser was the optimized one without assertions, and only finding 1 and the `javascript:` link were reproduced in it.
- `HTMLSelectedContentElement` and `<template for>` are off by default and were only read.
