# dom-core: variant analysis

23 bugs (24 commits). No security findings. All paths and lines are for `/home/at/tmp/secaudit8-src` (`prime` 3f28fee8843e).

## Findings

None. Every fix in the group is complete in this tree, and no sibling code with the same mistake has a path from untrusted input to a memory error or a wrong security decision.

## Weak leads

- `LabelsNodeList` (dom/base/ContentList.cpp) with `dom.shadowdom.referenceTarget.enabled` (off by default): in a disconnected tree with nested shadow hosts, where the inner host isn't the outer root's reference target, removing the inner host notifies nobody; `mRoots` keeps a raw shadow root and `mData` can dangle until that root's `NodeWillBeDestroyed`.
- `nsINode::MoveBefore` (EnsureValidMoveRequest, step 3) lacks the `IsRootOfNativeAnonymousSubtree()` check that fork commit ab3115a269b5 added to `EnsureAllowedAsChild`; only internal callers could have such a reference child.
- `CustomElementRegistry::Upgrade` keeps a raw `DocGroup*` (in `AutoActiveConstructorRegistry`) over the constructor, which can adopt the element into another document; no path to a dead DocGroup found.
- `Navigation::InnerFireNavigateEvent` step 28.2 calls `AbortOngoingNavigation()`, which dereferences `mOngoingNavigateEvent`; null only if `ClearOngoingNavigationForHistoryStep()` ran during the dispatch of a canceled event; no synchronous path traced.

## Ordinary bugs

The code of all of these is the same upstream. The first four are reproduced in the optimized build; each only affects the page's own tab. To run: `python3 /home/at/tmp/secaudit8/work/dom-core/t1.py [binary] [case ...]` (ports 30860 and 30861); it prints the page's title and whether the tab crashed. The cases are named below.

- REPRODUCED (`adopted-crash`), `DocumentOrShadowRoot::OnDeleteAdoptedStyleSheets` (dom/base/DocumentOrShadowRoot.cpp:170): after `document.adoptedStyleSheets[0] = <a sheet that isn't constructed>` throws, the next change of the array crashes the tab (`ElementAt` out of range, a release check). The generated `SetIndexedValue` (`CGObservableArrayProxyHandler_SetIndexedValue` in dom/bindings/Codegen.py) removes the old item from the C++ list before `OnSetAdoptedStyleSheets` throws, and the JS list keeps it. The sixth audit has this crash line for another path (an array used after its ShadowRoot was unlinked). Fix: return if `aIndex >= Length()`, and check the new sheet before the old one is removed.
- REPRODUCED (`adopted-hang`; `adopted-control` is the same page without the failed assignment and survives), `DocumentOrShadowRoot::ClearAdoptedStyleSheets` (:201): the same cause can make the C++ list longer than the JS list; then `adoptNode(host)` loops forever, because `RemoveLastElement` fails each time, nothing leaves the C++ list, and the `MOZ_DIAGNOSTIC_ASSERT` after it is off in this fork. Fix: break out of the loop (or clear the C++ list directly) if it fails.
- REPRODUCED (`tmpl-innerHTML`), `SerializeNodeToMarkupInternal` (dom/base/nsContentUtils.cpp): null dereference for `T.innerHTML`, where T is a customized built-in `<template is=x-t shadowrootmode=open>` that its constructor kept. `nsHtml5TreeOperation::SetDocumentFragmentForTemplate` makes the shadow root its content, and the serializer goes back up only from a fragment whose host is a template.
- REPRODUCED (`tmpl-clone`), `CloneAndAdopt` (dom/base/nsINode.cpp): with the same T, `host.shadowRoot.append(T); T.cloneNode(true)` recurses until the stack ends, because T contains its own content.
- `WindowGlobalChild::RecvProcessCloseRequest` (dom/ipc/WindowGlobalChild.cpp:1064) ignores its argument and always uses the focused window, while `WindowContext::ProcessCloseRequest` sends the message once for each window of the tab: if the page has frames in the same process, one close request (the back button on Android) closes several dialogs or popovers. By reading only.
- `HTMLDialogElement::RequestClose`: null `mCloseWatcher` (only a MOZ_ASSERT) if an open dialog was inserted while its document wasn't fully active and the document becomes active later. Not verified.
- `Navigation::AbortNavigateEvent`: a `navigateerror` listener that starts a new navigation gets the new `mTransition` rejected and cleared by the old abort (the spec has the same order).
- `nsHtml5TreeOperation::AppendChildrenToNewParent` notifies only for the last child; its error path calls `AbortNodeInsertion` with the old parent instead of the child.
- `Sanitizer::SetDefaultConfig` lacks `ClearOnShutdown(&sDefaultSVGElements)` (a leak at shutdown only).
- Simplification: `nsSubDocumentFrame::GetDocShell()` has no callers (searchfox shows only its declaration and definition). It creates the docshell lazily, which is what bug 2016511 was about, so removing it is better than keeping it.

## Bugs of the group

For each, I read the bug file, the diff, and the code around it in the frozen tree, unless the row says otherwise. `history.txt` shows no backout for any of them; later commits are mostly tests.

| Bug | What it was | Verdict |
| --- | --- | --- |
| 2005101 | test only, for an already fixed assertion in `Range::CutContents` (a container iterated out of range) | not security (release builds skip the node); `CompareChildOffsetAndChildNode` and the assertion read, no variants found |
| 2012977 | Sanitizer: `removeAttribute` returned early if the attribute wasn't in the global list, and left it in the per-element lists | complete, no variants found |
| 2013573 | `ErrorReportBuilder::init` with a nuked wrapper | complete, no variants found |
| 2013707 | `nsLabelsNodeList` wasn't shut down when one of its roots was destroyed | complete, no variants found (weak lead 1 is behind a pref) |
| 2014136 | `PopoverData` fetched before script ran and used after it | complete, no variants found |
| 2014549 | `Optional<nsAString>` in the dialog code pointed to a string that was gone | complete, no variants found |
| 2014551 | text directives: layout not flushed before the search | complete, no variants found |
| 2014580 | streams: called into JSAPI with an exception pending | complete, no variants found |
| 2014583 | text fragments: no text node after the match of the prefix | complete, no variants found |
| 2014584 | min/max of `<input>` localized (NaN assertion) | not security |
| 2014585 | construction depth of custom elements out of sync | complete, no variants found |
| 2014586 | Navigation: ongoing navigate event cleared only after the abort handlers | complete, no variants found |
| 2014588 | link preload evaluated the old media query (assertion) | not security |
| 2014592 | traversal went on after its tracker was no longer the ongoing one | complete, no variants found |
| 2014593 | `SimpleHTMLCollection::GetElementAt` called `AsElement()` on null for an index after the end | complete, no variants found |
| 2014598 | `dir=auto` reset for a slot that isn't in a shadow tree | complete, no variants found |
| 2014599 | details: assertion about a pref in the command steps | complete, no variants found |
| 2014600 | assertion when form data can't be parsed, now a warning | not security |
| 2014790 | cross shadow boundary range not reset after a DOM mutation | complete, no variants found (the file was later rewritten by 2045402, which the third, fifth and seventh audits cover) |
| 2014866 | navigate events that can't be canceled weren't canceled on abort | complete, no variants found |
| 2015199 | parser tree operations inserted a node that had got a parent | complete, no variants found (also read: the fast path for innerHTML and DOMParser, with the fork's copied attributes) |
| 2016511 | `LoadInfo` created a docshell while script wasn't allowed | complete, but only with the follow-up 2019517 (0ba91154b878), which is in the tree; the other lazy callers (`GetBrowsingContext`) check for an existing docshell first or are called from script; the one in `LogWarningFullscreenWindowRaise` runs only in the parent process |
| 2017942 | the prototype of an ObservableArray's backing list could leak the list to the page | complete, no variants found (maplike and setlike backing objects read too) |

## Also checked

- Raw back pointers: option to select, form control to fieldset, `RadioNodeList`, `HTMLFormControlsCollection`, slot assignment.
- Close watchers, light dismiss in `EventStateManager::PreHandleEvent`, command handling of button, dialog, details and popover. There are no interest invokers in this tree.
- Fork commits in this area, read and found right: f08a89b5f2d4, c33fd026a370, 53f19087f75a, e68486834848, d4de86e90c30, dbf48455f06d, 357fbf9283a8, 1b5e7122b60e, d6ad7d93174f, 1f8f9ca69682, c2188fd77c5d, 0ace11bb491d, fa4d134d476f, 15fdc8b80afd, e0ac78892a77, a9ad33498d44, 413d06c72684, e8f376fda116, 2539491ff294, c6d67d001503, c662cf10f220, 389e8fbb405c, 8f4f41bb924b, e4524ed670ca. Of 9c9f0c149bb6 only the DOM side and the proxy interface, not the JIT code.
- Not done: no run in the ASan or debug builds, as no memory error was suspected anywhere; no fuzzing.
