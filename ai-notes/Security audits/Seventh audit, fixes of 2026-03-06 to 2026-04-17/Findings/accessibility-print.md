# accessibility-print

Tree: /home/at/tmp/secaudit7-src. The table at the end says how deep each bug was examined.

## Findings

### 1. OTS checks the glyph programs of a CFF font against the wrong subroutines: a second Private DICT, or an FDArray without ROS

- Rating: CONFIRMED (reproduced in the optimized browser on Linux). [WEB], all platforms.
- Severity guess: low to moderate. It is a bypass of the sanitizer, not a memory error by itself: a page's glyph programs reach the rasterizer without OTS having seen them. On Linux, Android and in PDF output FreeType and HarfBuzz interpret them with checks of their own; on Windows and macOS it is DirectWrite and CoreText, which I couldn't test. Bug 2030118, with the same mistake, was sec-high only because cairo trusted the table; cairo is gone.
- Original fixes: bug 2030118, eddd4f8738d6 (two FDSelect operators: OTS checked the last one, the consumer used the first) and bug 2029283, 51d039b23fb1 (number parsing).
- Variant a: `gfx/ots/src/cff.cc`, `ParseDictData`, `case 18` (Private DICT, l.1123) has no check for a repetition, unlike FDSelect, FDArray, CharStrings and charset. For a Font DICT each occurrence makes `ParsePrivateDictData` do `out_cff->local_subrs_per_font.push_back(new ots::CFFIndex);` (and `vsindex_per_font.push_back(vsindex)` for CFF2), but `font_dict_length` is the number of Font DICTs. From then on `local_subrs_per_font.at(fd_index)` in `SelectLocalSubr` (cff_charstring.cc:928) is the entry of another Font DICT. With Private DICTs [A, B] in Font DICT 0 and [C] in Font DICT 1, glyphs of Font DICT 1 are checked with B's subroutines; every consumer uses C's.
- Variant b: nothing requires ROS for FDArray and FDSelect. `SelectLocalSubr` prefers the FDArray's subroutines whenever both are there. A consumer that decides by ROS, as the specification says and FreeType does, takes the Top DICT's Private DICT, whose subroutines OTS has only parsed as an INDEX, never executed.
- Reproducer: `/home/at/tmp/secaudit7/work/accessibility-print/mkcff.py` writes the fonts (needs fontTools, e.g. PYTHONPATH set to the site-packages of a python3.14-fonttools in /nix/store and the python3 of the same version), `t-cff.py` loads them. A font whose subroutine contains `roll`, which OTS always refuses, is refused. The same subroutine is accepted in both variants, and the glyph is drawn with the unchecked subroutine (1250 pixels; the checked one gives 2500).
- Consequence seen: FreeType in the content process draws the unchecked subroutine, and the PDF made by printing the page contains it too (`t-cffprint.py`, debug browser: the glyph is 250 units wide instead of 500; no crash and no failed assertion).
- Refutation tried: `ValidateFDSelect` only compares with `font_dict_length`; `Serialize` writes the original bytes, so duplicates survive.
- Upstream: `origin/main` has the same code.
- Fix: in `ParseDictData` refuse a second operator 18 in one DICT (a `have_private` exists already, but only the CFF2 pre-scan uses it), and for CFF1 refuse FDArray or FDSelect without ROS, and ROS without both.

### 2. Save Page As: the other actors of WebBrowserPersist have the same order of calling out and dropping the reference

- Rating: LIKELY. Unverified link, the same as in the original bug: a progress listener that spins a nested event loop. I found none in the tree (`DownloadListener` in contentAreaUtils.js and `DownloadLegacy.sys.mjs` only use promises).
- [CP] and the user has to choose Save Page As; parent process; desktop.
- Severity guess: as the original, low to moderate: use after free in the parent if such a listener exists.
- Original fix: bug 2028290, 542f58340efc: `WebBrowserPersistSerializeParent::Recv__delete__` called `mFinish->OnFinish` while `mFinish` was the only reference; now it moves it into a local variable first.
- Variant a: `dom/webbrowserpersist/WebBrowserPersistDocumentParent.cpp`, `RecvInitFailure` (l.75-88): `mOnReady->OnError(aFailure); mOnReady = nullptr; ... Send__delete__(this)`. InitFailure isn't a `__delete__`, so the dooming that bug 2028579 added doesn't stop a second one in the nested loop. `mOnReady` is the only reference to `nsWebBrowserPersist::OnRemoteWalk`, which can hold the last one to `OnWalk`. First InitFailure -> `OnRemoteWalk::OnError` -> `OnWalk::EndVisit` -> `mParent->SendErrorStatusChange` -> `mProgressListener->OnStatusChange` (nested loop) -> second InitFailure: `EndVisit` returns early, `mOnReady = nullptr` frees both objects, `Send__delete__`. Back outside, `EndVisit` goes on with `mParent->EndDownload(aStatus)` from the freed object, and `RecvInitFailure` sends `__delete__` again.
- Variant b: `WebBrowserPersistResourcesParent::Recv__delete__` (l.43-48): `mVisitor->EndVisit(mDocument, aStatus); mVisitor = nullptr;`. If the child dies in the nested loop, `ActorDestroy` moves the only reference into a runnable that runs, and is freed, in the same loop.
- The same shape in `WebBrowserPersistDocumentParent::RecvAttributes` and in the other calls through `mVisitor` in `WebBrowserPersistResourcesParent`.
- Upstream: the same code; the fork has no changes in this directory.
- Fix: in all of these, move (or for the visits, copy) the member into a local nsCOMPtr before the call. In `RecvInitFailure` the existing null check then refuses the second message.

### 3. LazyInstantiator: another thread's last Release races with GetRoot (Windows)

- Rating: WEAK to LIKELY. Unverified link: that the Release on another thread is the last one while the main thread handles WM_GETOBJECT. [PA]: needs an accessibility or UI Automation client on the same desktop; a page can't cause it alone.
- Severity guess: moderate (use after free in the parent process, a race, needs a client).
- Original fix: bug 2002899, 73fab42a9b24: UIA used the root provider after shutdown.
- Variant: `accessible/windows/msaa/LazyInstantiator.cpp`, `LazyInstantiator::GetRoot` (l.51-60) takes the raw pointer from `::GetProp(aHwnd, kLazyInstantiatorProp)` and AddRefs it, holding no lock that outlives the object. `LazyInstantiator::Release` (l.464-491) decrements `mRefCnt` under `mTransplantLock`, which is a member of the dying object, drops the lock, and only then does `delete this`, whose destructor calls `ClearProp()`.
- Path: a client's proxy releases the last reference on an RPC thread; between the decrement to 0 and `ClearProp()`, WM_GETOBJECT on the main thread reads the property and AddRefs the object that is being deleted.
- Evidence that Release runs on other threads: upstream's 77ad437e1738 (bug 2081271) turned the thread assertion in Release into a warning because it is hit in the wild.
- Refutation tried: the property is removed only in the destructor; nothing else synchronizes the two.
- Upstream has the same code.
- Fix: a static mutex held around GetProp + AddRef in `GetRoot`, and around the decrement + `ClearProp()` in `Release`.

## Weak leads

Accessibility:
- `RootAccessible::ProcessDOMEvent` has three siblings of bug 2027306 that keep using a raw `accessible` after `nsEventShell::FireEvent` has dropped the event's reference: `HandlePopupShownEvent` for MENUPOPUP (`aAccessible->Document()`), `DOMMenuInactive` (`accessible->Document()->GetAccessible(content)`) and `DOMMenuBarActive` (`accessible->CurrentItem()`). They need an observer of "accessible-event" that removes the document and lets the cycle collector run; the two in the tree (DevTools' walker.js, remote/shared/webdriver/Accessibility.sys.mjs) don't. Fix: a RefPtr in `ProcessDOMEvent`, which covers them all.
- The static checker for MOZ_CAN_RUN_SCRIPT takes a smart pointer member for live if its type is const (`ConstMemberOfThisSmartPtr` in build/clang-plugin/CanRunScriptChecker.cpp). In a const method every member looks const, so a member that `Shutdown()` clears passes: that is how `LocalAccessible::DispatchClickEvent() const` gets by with `mContent` (known null dereference, third audit). I looked at the other const methods in accessible/ and dom/events and found nothing worse. Read only; the checker wasn't run.
- `RemoteAccIterator` keeps a reference to an array inside `mCachedFields`. Every caller that I read finishes before a cache update can come in.
- `PdfStructTreeBuilder::BuildStructSubtree` and SkPDF's structure tree (move, setUsed, emitStructElem, destructors) recurse as deep as the remote accessibility tree: stack exhaustion in the parent [CP, perhaps WEB]. Crash only; not tested.
- MathML text leaves get PDF element ID 0: wrong tagging only.

Printing:
- `nsPrintJob::DestroyPrintingData` resets `mPrintObject` but not `mPrintDocList`, which holds raw `nsPrintObject*`, and comments still say that a strong `nsPrintData` keeps the objects alive. Safe today only because `nsDocumentViewer::Destroy` is held back while printing. No path found.
- `nsPrintJob::MaybeResumePrintAfterResourcesLoaded` passes `!mIsDoingPrinting` to `CleanupOnFailure`, the opposite of what the parameter's name says (ordinary bug).
- GTK: after `AbortDocument`, `nsDeviceContextSpecGTK::EndDocument` still sends the partly written spool file to the printer (ordinary bug).
- Windows: FinalizePrint or AbortPrint can arrive while StartDocW shows its dialog inside `RecvInitializePrint`. Nothing is used after being freed as far as I can read, but the job may stay open. Not run.
- `PrintTranslator`'s constructor dereferences null if the reference context can't be created; `RemotePrintJobParent::PrintPage` returns without EndPage after a failed recording.

Widget events:
- `BrowserParent::RecvReplyKeyEvent` doesn't compare message, key value, code value, location or flags with the event that it sent, so a compromised child can answer a keydown as another event, once for each key that the user presses. No impact found.
- `IMENotification::TextChangeData` from the child may have start > end, so the lengths underflow. TSF, macOS and Android only pass the values on or clamp them.

## Table

| Bug | What it was | Result |
|---|---|---|
| 2002899 | UIA root provider used after shutdown | variant: see 3. Windows code only read |
| 2016661 | accessible attached to a second parent | complete, no variants found |
| 2016664 | accessible attached to itself or a descendant | complete, no variants found |
| 2019372 | edit commands in the reply to a key event | complete; weak lead on the other fields |
| 2022225 | child unbound in RecvBindChildDoc | complete, no variants found |
| 2022338 | accessible that isn't a document under an OuterDoc | complete, no variants found |
| 2022785 | length of WebAuthn's evalByCredential | complete, no variants found (Windows and macOS read, Android and authrs_bridge only searched) |
| 2023128 | InputData of the wrong type from IPC | complete, no variants found |
| 2023645 | RemotePrintJobParent messages before initialization | complete; weak leads |
| 2025292 | TextRange and TextRangeStyle from IPC | complete, no variants found |
| 2025352 | TextEventDispatcher freed in EndInputTransaction | complete, no variants found (one caller, chrome only) |
| 2025953 | WebAuthn's cached JS objects | complete, no variants found (script looked for JS::Heap members that no trace names) |
| 2026295 | frames of images split in vertical writing mode | read only the diff and the bug. The fix avoids the split; the cause in AbsoluteContainingBlock was not analyzed |
| 2027237 | embedder document of another BrowserParent | complete, no variants found |
| 2027288 | table cache after a row moved | complete, no variants found (backed out once, landed again as 72dbc2d828b9, in the tree) |
| 2027291 | AccIterator's raw parent | complete, no variants found |
| 2027293 | `this` used after TakeFocus | complete, no variants found (content side and RootAccessible read; the platform callers in the parent, where only the browser's own scripts run, mostly just searched) |
| 2027306 | popup accessible used after FireEvent | weak lead: three siblings that need an observer |
| 2027361 | endless loop over altitude and azimuth | complete; not security |
| 2027962 | child document bound after shutdown | complete, no variants found |
| 2027971 | accessible with ID 0 | complete, no variants found |
| 2028290 | WebBrowserPersist's mFinish freed in its own call | variant: see 2 |
| 2029283 | OTS: BCD and integer operands | fix still there after later vendoring; variant: see 1 |
| 2029309 | cairo scan converter, setjmp | not applicable: cairo was removed (bug 2101641, 6c9f27c51696) |
| 2029724 | table cache of nested tables | complete. The fix's loop is gone from the tree; the reference counting that replaced it holds |
| 2029728 | cairo CFF: local subroutine offset | not applicable: cairo was removed |
| 2029743 | raw content from ToDOMPoint | complete, no variants found |
| 2029802 | RecvInitializePrint twice | complete; weak lead on the Windows dialog |
| 2029890 | Skia: Type 1 font embedding | complete, the patch is still there |
| 2030118 | two FDSelect operators | variant: see 1. Cairo half not applicable |

## Not examined

- Skia's SkPDFSubsetFont, SkPDFMakeToUnicode, SkPDFShader and SkPDFGradientShader, and HarfBuzz's subsetter. CFF fonts became Type 3 fonts in my prints, so they don't go through the subsetter there.
- nsDeviceContextSpec for Windows, macOS and Android.
- Nothing was run on Windows, macOS or Android. The new ASan and debug builds weren't ready.
