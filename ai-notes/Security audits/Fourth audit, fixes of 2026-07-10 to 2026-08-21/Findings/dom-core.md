# dom-core: variant analysis

File and line references are for /home/at/tmp/secaudit4-src. Tests are in /home/at/tmp/secaudit4/work/dom-core/.

`../All findings.md` has other IDs: B1 is H1 there, A1 H2, A2 H3, A3 H4, F1 H5, B2 H6, R1 H7, C1 H8.

# Findings

## B1. Saving a page: the JSON viewer exception turns a URL chosen by the content process into a principal, past the check of 2054631

- Rating: CONFIRMED (the parent's logic run in the browser with a forged document object; the IPC part read in code). Severity: the same outcome as the original, which upstream rated sec-moderate (compromised content process; the user must save the page).
- Original: bug 2054631, e5c8c3214195: a forged system principal in `PWebBrowserPersistDocument::Attributes` made "Save Page As" copy local files. The fix validates the principal in `WebBrowserPersistDocumentParent::RecvAttributes`, but not `documentURI`, which stays whatever the child says.
- Variant: `toolkit/content/contentAreaUtils.js`, `saveBrowser` / `onDocumentReady`, l.134-145: `if (document.principal?.spec == "resource://devtools/client/jsonview/") { ... let uri = makeURI(document.documentURI); principal = ssm.createContentPrincipal(uri, document.principal.originAttributes);`
- Path: the child sends `Attributes` with principal `resource://devtools/client/jsonview/`, which `ValidatePrincipalCouldPotentiallyBeLoadedBy` (`dom/ipc/ProcessIsolation.cpp` l.1762) accepts from every process (`if (originScheme == "resource"_ns) return true;`), with `documentURI` `file:///...` (or a URL of any site) and `contentType` `application/json`, so that `GetSaveModeForContentType` gives FILEONLY. `internalSave` -> `internalPersist` -> `persist.saveURI(sourceURI, sourcePrincipal)` -> `SaveURIInternal` -> `NS_NewChannel(aURI, aTriggeringPrincipal, ...)`: the principal is made from the same URL, so CheckLoadURI passes. For another site's URL it is a first-party request with that site's cookies.
- Test: `/home/at/tmp/secaudit4/work/dom-core/t-save.py` in the optimized build: with principal `https://attacker.example/` nothing is saved; with the JSON viewer's principal the contents of `secret.txt` are saved as `secret.txt.json`.
- Refutation tried: the parent doesn't compare `documentURI` with the window's or the browser's URI anywhere on this path. The user chooses the folder, and the child doesn't get the data back by itself, as in the original.
- Upstream: same code in origin/main (e98bc733c15b); the fork's dec2c959d02d and cbc95af3ffb0 only changed the cookie settings there.
- Fix: make the principal only if the URI is http(s) and equal to what the parent knows (`browsingContext.currentWindowGlobal.documentURI`), or do it in `RecvAttributes`: when the principal is `resource:`, require that the principal of `documentURI` is one the process may have (`ValidatePrincipal`).

## A1. A caret event for an accessible that isn't a HyperText leaves its text offsets cached forever: out-of-bounds read in the parent (sibling of 2053637/2053635)

- Rating: CONFIRMED (every link read in code; the forged messages not run; the last link, the unchecked read, was run through `nsIAccessibleTextLeafPoint` with `/home/at/tmp/secaudit4/work/dom-core/t-a11y.py`: offset 900 in a 21-character leaf fails `aIndex <= this->Length()` in the debug build and reads past the string in the optimized one, offset 1500000000 crashes the optimized parent with SIGSEGV). Severity: like the originals (compromised content process -> out-of-bounds heap read in the parent, only while an accessibility client reads text; sec-low to sec-moderate).
- Original: bug 2053637, 406555efb421 (hypertext offsets that survived a cache update of a child text leaf); bug 2053635, b7346983b421 (negative offsets).
- Variant: `accessible/ipc/DocAccessibleParent.cpp`, `RecvCaretMoveEvent` stores any known ID (`mCaretId = aID; mCaretOffset = aOffset;`, l.634) and `accessible/ipc/DocAccessibleParent.h` `GetCaret()` (l.291) returns that accessible without `IsHyperText()`, whereas `SelectionRanges` (l.1404) does check `!startAcc->IsHyperText()`.
- Path: container C is sent without eHyperText, with a text leaf child T of 1000 characters. CaretMoveEvent(C, 900). A client asks for the text at the caret: `HyperTextAccessibleBase::TextAtOffset` -> `TextLeafPoint::GetCaret` (`base/TextLeafRange.cpp` l.1197) -> `ht->ToTextLeafPoint(htOffset)` -> `GetChildAtOffset` -> `RemoteAccessible::GetCachedHyperTextOffsets`, which caches T's length as an offset of C. The child then sends a cache update that makes T 100 characters long. `RemoteAccessible::ApplyCache` (l.313-316) only invalidates `if (parent && parent->IsHyperText())`, and AddChildAt/RemoveChild (`DocAccessibleParent.cpp` l.439) have the same condition, so C keeps [1000]. The next query at the caret gives TextLeafPoint(T, 900); `FindBoundary(BOUNDARY_WORD_START, eDirPrevious)` -> `FindPrevWordStartSameAcc` -> `text.CharAt(lineStart.mOffset)` (l.974), and `nsTString::CharAt` has only a MOZ_ASSERT: a read up to 2^31 char16_t past the string.
- Refutation tried: `IsCaretValid` only looks at EDITABLE; `ToTextLeafPoint` has no length check; `FindLineStartSameRemoteAcc` has one but is reached after the read.
- Upstream: the same code in origin/main (e98bc733c15b).
- Fix: in `RecvCaretMoveEvent`, `IPC_FAIL` or ignore a target that isn't `IsHyperText()`; and drop the `IsHyperText()` conditions around `InvalidateCachedHyperTextOffsets()`.

## A2. Negative offsets are still accepted in text selections (direct sibling of 2053635)

- Rating: CONFIRMED (every link read in code; the forged message not run; the unchecked read as in A1: with offset -5 the next word start is reported as -4, so `CharAt(-4)` was evaluated). Severity: as A1.
- Original: bug 2053635, b7346983b421 added `if (aOffset < -1) return IPC_FAIL(...)` to the caret event only.
- Variant: `accessible/ipc/DocAccessibleParent.cpp`, `RecvTextSelectionChangeEvent` (l.952) stores `aSelection` as it came; `SelectionRanges` (l.1404) only validates `if (data.StartOffset() > 0)` and `if (data.EndOffset() > 0)`, so a negative offset is taken as valid.
- Path (Windows, UIA): `UiaText::GetSelection` -> `TextLeafRange::GetSelection` (`base/TextLeafRange.cpp` l.2530) -> `ToTextLeafPoint(-5)` -> the binary search for the child returns child 0 -> TextLeafPoint(child 0, -5). `UiaTextRange`'s `NormalizePoint` only clamps offsets that are too large. A move by word then goes to `FindNextWordStartSameAcc`, whose loop `for (int32_t i = previousPos + 1; ...)` calls `IsAcceptableWordStart(mAcc, text, -4)` -> `CharAt(-4)`: the sink of the original bug. ATK and IA2 hand the negative offset to the client.
- Upstream: same code in origin/main (e98bc733c15b).
- Fix: `IPC_FAIL` on a negative offset in `RecvTextSelectionChangeEvent`; better also make `ToTextLeafPoint` return an empty point for an offset < 0 (after the magic offsets are converted).

## A3. macOS and Android use a client's old text offset without clamping it to the text's present length; UIA does clamp

- Rating: LIKELY (missing link: that VoiceOver or TalkBack really asks with the old offset after the text has shrunk; the platforms can't be run here. The rest is read in code, and the unchecked read was run, see A1). Severity: out-of-bounds read in the parent by an ordinary page whose text shrinks while a screen reader is in use (no compromised process needed); the value read only decides whether a character is a line feed or a word break, so mostly a crash.
- Original: 2053635/2053637 (offset beyond the text); Windows got its check in bug 1965405 (1276a883d604, `NormalizePoint`).
- Variant 1: `accessible/mac/GeckoTextMarker.mm` constructor (l.33-41): for a text leaf, or an offset larger than CharacterCount, `mPoint = TextLeafPoint(aAcc, aOffset);`. `MarkerFromAXTextMarker` builds it from the AXTextMarker that VoiceOver kept. `LeftWordRange()` -> `FindBoundary(BOUNDARY_WORD_START, eDirPrevious, ...)` -> `FindPrevWordStartSameAcc` -> `text.CharAt(offset or offset - 1)`.
- Variant 2: `accessible/android/AccessibleWrap.cpp` static `ToTextLeafPoint` (l.133-139): `return TextLeafPoint(aAccessible, aOffset);`. `SessionAccessibility.java` keeps `mStartOffset`/`mEndOffset` of the last traversal event until the accessibility focus moves; "previous word" -> `AccessibleWrap::NavigateText` -> `FindBoundary(BOUNDARY_WORD_START, eDirPrevious)` -> the same read.
- Upstream: same code in origin/main (e98bc733c15b).
- Fix: clamp to `[0, nsAccUtils::TextLength(acc)]` in both places, or once in `FindPrevWordStartSameAcc`/`FindParagraphSameAcc`, which are the only unchecked consumers.

## F1. A popup that a Picture-in-Picture document opens doesn't end the fullscreen of its opener (2051146 is incomplete)

- Rating: CONFIRMED (reproduced headless with web content only). Severity: low (sec-low like the original): spoofing.
- Original: bug 2051146, 3565e65886c5: opening a document PiP window now ends fullscreen, as opening a popup does, so that no window of the page covers its own fullscreen content.
- Variant: `toolkit/components/windowwatcher/nsWindowWatcher.cpp`, `OpenWindowInternal`, l.1506-1512: `Document::AsyncExitFullscreen(parentOuterWin->GetDoc());`. It only ends the fullscreen of the browser window that contains the caller. For a caller in a PiP window that is the PiP window, which is never fullscreen.
- Path: click 1 opens the PiP window; click 2 in the page makes the page fullscreen (`moveAllDocumentPiPForFullscreen` moves the PiP window to the lower right, where it stays on top); click 3 in the PiP window runs `pip.open(url, "_blank", "popup,width=700,height=300,left=300,top=0")`. The page chooses size and place of the popup, which `requestWindow()`, `moveTo()` and the move for fullscreen deny to the PiP window itself. The page's window is deactivated at that moment, so its "is now full screen" warning is hidden (`PointerlockFsWarning`, "deactivate") until it is activated again.
- Test: `/home/at/tmp/secaudit4/work/dom-core/t-pip.py`: after click 3 the page still has `fullScreen` and `fullscreenElement`, and the popup is at 300,0 with 700x341. Controls in `t-fs.py`: popups opened by the page, by a same-origin frame and by a cross-site frame all end fullscreen.
- Refutation tried: `full-screen-api.exit-on.windowRaise` doesn't see it (only `focus()` calls). A single click in the PiP window can't do both steps: `IsInFocusedTab` denies fullscreen while the PiP window is active. The popup has an address bar, as in the original.
- Upstream: same code in origin/main (e98bc733c15b).
- Fix: when `parentOuterWin`'s top BrowsingContext has `GetIsDocumentPiP()`, also call `AsyncExitFullscreen` for the document of its opener.

## B2. moveTo() and moveBy() can put a popup outside of the screen: the check overflows (sibling of 2051788)

- Rating: CONFIRMED (reproduced headless on Linux with web content only). Severity: low (sec-low like the original): a page's popup can stay open where the user can't see it. On Linux the window manager or the 16-bit X11 coordinates will usually hide the effect; Windows and macOS accept such positions, which I couldn't try.
- Original: bug 2051788, f9d85c89f016: `resizeBy()` added the page's deltas in 32 bits, and nothing in the parent bounded the size. Its comment 3 says that moveTo/moveBy "are still correctly limited to the screen dimensions".
- Variant: `dom/base/nsGlobalWindowOuter.cpp`, `CheckSecurityLeftAndTop`, l.3799: `if (screenLeft + screenWidth < *aLeft + winRect.width) *aLeft = screenLeft + screenWidth - winRect.width;` (l.3804 the same for the top). For `*aLeft` above INT32_MAX - width the sum is negative, so neither this nor the next condition (`screenLeft > *aLeft`) changes the value. `MoveByOuter` l.5366 (`cssPos.x += aXDif`) is the addition that `ResizeByOuter` had. `BrowserParent::RecvSetDimensions` (`dom/ipc/BrowserParent.cpp` l.1166) clamps only mWidth and mHeight, not mX and mY.
- Test: `/home/at/tmp/secaudit4/work/dom-core/t-move.py`: `w.moveTo(5000,10)` is clamped to 1066; `w.moveTo(2147483647,10)` gives `screenX` -2147483648 in the parent's window. `window.open()` with the same `left` is clamped correctly (`SizeOpenedWindow` compares differently).
- Upstream: same code in origin/main (e98bc733c15b).
- Fix: do the sums in 64 bits (or clamp `*aLeft` to `[screenLeft, max(screenLeft, screenRight - width)]` without adding to it), the same in `MoveByOuter`; and bound mX/mY in `RecvSetDimensions` too, for requests of a content process.

## R1. `devicePixelContentBoxSize` gives the real device pixel ratio in spite of resistFingerprinting (sibling of 2039206)

- Rating: CONFIRMED (reproduced). Severity: low; privacy, only with `privacy.resistFingerprinting` (upstream: sec-low, unsupported configuration).
- Original: bug 2039206, 98f20887ea32: `image-set()` chose by the real resolution.
- Variant: `dom/base/ResizeObserver.cpp`, `CalculateBoxSize`, `Device_pixel_content_box` (l.99 `CSSToDevPixelScale()` for SVG, l.136 `AppUnitsPerDevPixel()` for boxes): no RFP check, whereas `devicePixelRatio`, `resolution`, `srcset` and `image-set()` are spoofed.
- Test: `/home/at/tmp/secaudit4/work/dom-core/rfp/dpr.html` with RFP and a scale of 1.5: `devicePixelRatio` is 2 and `(resolution: 2dppx)` matches, but a 100px box has a device-pixel content box of 150. The computed width of a `1px` border (0.666667px) tells the same; that one comes from layout and is harder to change.
- Upstream: same code in origin/main (no RFP check in the file).
- Fix: with `RFPTarget::WindowDevicePixelRatio`, compute the box from the content-box size times `nsRFPService::GetDevicePixelRatioAtZoom(...)`, rounded.

## C1. Clearing the data of an IPv6 site leaves the cache entries that other sites loaded from it (sibling of 2063618)

- Rating: CONFIRMED (reproduced). Severity: very low; privacy ("Forget About This Site" and clearing a site's data), only IPv6 literals, and only entries whose partition is another site: first-party entries are found by their partition key, which has the brackets.
- Original: bug 2063618, ce94604f1b2a and b9a154f461e8: callers of `HasRootDomain` passed a string in another form than the function compares with.
- Variant: `NetworkCacheCleaner.deleteBySite` (`toolkit/components/cleardata/ClearDataService.sys.mjs` l.476) passes the schemeless site, `[::1]` with brackets, to `Services.cache2.clearBaseDomain`. `CacheFileIOManager::EvictByContextInternal` (`netwerk/cache2/CacheFileIOManager.cpp` l.3623), `CacheStorageService.cpp` l.824 and `CacheFileContextEvictor.cpp` l.246 compare it with `uri->GetHost()`, which has no brackets. `hasSite()` in the same .mjs knows the problem (`maybeFixupIpv6`), the cache doesn't.
- Test: `t-cache6p.py`: after `deleteDataFromSite("[::1]")` the entry of `http://[::1]:8080/a` in its own partition is gone, the entry of `http://[::1]:8080/third` in the partition of `https://other.org` still exists. `t-cache6.py`: the same without partition keys; entries of `127.0.0.1` and `www.example.com` are then found by their host and removed, the one of `[::1]` is not.
- Not checked: whether `SSLTokensCache::RemoveBySiteAndOAPattern` has the same mismatch (TLS tokens of IPv6 literals). The one in `GMPServiceParent.cpp` `ExtractHostName` is already in the notes of the second audit.
- Upstream: the same calls are in origin/main (e98bc733c15b).
- Fix: remove the brackets from the base domain once in `CacheStorageService::ClearBaseDomain`, before it is compared with hosts (keep them for the partition key, which has them).

# Weak leads

- `TextLeafPoint::FindTextOffsetAttributeSameAcc` (`base/TextLeafRange.cpp`, remote part) returns cached, child-supplied start/end offsets without the range check that `FindLineStartSameRemoteAcc` has; no unchecked consumer found.
- A compromised child can crash (not corrupt) the parent through accessibility: `ProcessHideEvent` of a root already detached by AccessiblesWillMove (null `parent`); ColSpan/RowSpan of 0, negative or huge in the `CachedTableAccessible` constructor (endless loop or memory exhaustion, only MOZ_ASSERTs); `ApplyCrossDocOffset` with a short offset array; null `mCachedFields` in `PruneRelationsOnShutdown`.
- Android: `SessionAccessibility::SetSelection/Cut/Copy/Paste` read `mIDToAccessibleMap` on the main thread without the monitor while the UI thread may insert through `GetOrAssignVirtualViewID` (threads not verified).
- `WebBrowserPersistResourcesParent::RecvVisitBrowsingContext` accepts any BrowsingContext, not only frames of the document being saved, so a compromised child can have another tab's document saved into the user's folder; `isPrivate` in the attributes is also the child's word (a private download can be recorded in the history).
- Reporting API: `EndpointRespondedWithRemove` (a 410 response) looks its global up by a raw address that may be stale by then, so it can remove an endpoint of an unrelated global at the same address; harmless.
- Container timing: `PerformanceMainThread::mContainerTimingRecords` is keyed by raw `Element*`, and `DropRecordForContainerRoot` finds the record only through the current inner window of the document. `dom.enable_container_timing` is false by default; look again before it is turned on.
- `StaticRange::IsValid` relies on `mAreStartAndEndInSameTree`, which goes stale when nodes move; the debug build fails the assertion in `StaticRange.cpp` l.106 on the fuzz page `/home/at/tmp/secaudit4/work/dom-core/fuzz/sel2.html#4`. No crash or wrong read seen in the optimized build.
- `Selection::extend` across shadow trees fails the debug assertion "Do we need to deselect the frames in this range??" (`Selection.cpp` l.3525, `fuzz/sel.html#1`); looks benign.

# Bugs of the group

| Bug | Fix | Result |
| --- | --- | --- |
| 2039206 | image-set with RFP | the fix is complete (documents without a BrowsingContext have scale 1); variant: see R1 |
| 2048793 | load URI checks | complete, no variants found (read: load state constructor, all callers of CheckLoadURI in dom and docshell, session history messages, navigation API, prefetch records) |
| 2051146 | fullscreen and document PiP (relanded, now in) | incomplete: see F1 |
| 2051788 | size of popups | variant: see B2 |
| 2053635 | negative caret offset | variants: see A2, A3 |
| 2053636 | table cache across documents | complete, no variants found |
| 2053637 | stale hypertext offsets | variant: see A1 |
| 2054351 | order of ranges in the flat tree | complete, no variants found (callers read; short fuzzing of selection, highlights and shadow DOM) |
| 2054440 | selection change of a recreated TextEditor | not security as far as I can see (a wrong flag in a notification to the IME); read only the diff, no bug text available |
| 2054631 | principal of a saved document | incomplete: see B1 |
| 2054671 | principal of PLockManager | complete, no variants found (messages with nsIPrincipal are checked by type; for PrincipalInfo I relied on the sweep of the earlier audits) |
| 2054740 | size of image transferables | complete, no variants found (all consumers of IPCImage read) |
| 2055125 | accessibility messages without accessibility (relanded) | complete, weak lead only |
| 2055127 | table cell gone | complete, weak lead only |
| 2055696 | source of a scroll timeline | complete, no variants found |
| 2056456 | RefPtr for RemoteAccessible | complete, weak lead only |
| 2057130 | clipboard principal and filter type | complete, no variants found (no bug text available) |
| 2058652 | truncated actor ID | complete, no variants found |
| 2059180 | Reporting API cleanup | complete, weak lead only |
| 2060106 | image transferable, disclosure | complete, no variants found |
| 2060799 | node that already has a parent | hardening only (MOZ_DIAGNOSTIC_ASSERT, off in this fork); read only the diff |
| 2062400 | raw document argument in the focus code | complete, no variants found (all `GetComposedDoc()`/`OwnerDoc()` uses in nsFocusManager.cpp read; elsewhere only a text search) |
| 2063539 | special target names | complete, no variants found (also checked in the third audit) |
| 2063618 | arguments of HasRootDomain | the fix is complete; variant: see C1 (all callers read) |
