# Group dom-core-layout: variants of older DOM, layout, accessibility and device-actor fixes

Paths and lines are for `/home/at/tmp/secaudit6-src`. Reproducers are in `/home/at/tmp/secaudit6/work/dom-core-layout/` (run with `python3 NAME.py`; they use ports 30620 and 30621).

## Findings

### 1. "Save Page As" silently deletes everything else in an existing NAME_files folder

- **Rating:** CONFIRMED (reproduced in the optimized browser with `save_dataloss.py`).
- **Severity:** moderate as data loss, low as a security bug. It recursively removes files of the user without asking; the page only chooses the default name through its title, so an attack needs luck.
- **Original fix:** bug 1885860, 0e69f9cd0103. It gave the saved subresources random names, so that a page can't choose the name of a file in `NAME_files`. The same commit added a clean-up of what an earlier save left there.
- **Variant:** `nsWebBrowserPersist::EndDownloadInternal`, dom/webbrowserpersist/nsWebBrowserPersist.cpp:2403-2468: "Remove any entry in the data directory that was not written in this session." Every entry with `!mFilenameList.Contains(entryPath)` (2441) goes to a background task that calls `file->Remove(isDir)` (2460), which is recursive for folders. Nothing checks that an earlier save made the entry.
- **Path:** the user saves a page as "Web Page, complete" and the file picker returns `NAME.html`. `internalPersist` in toolkit/content/contentAreaUtils.js (513-528) derives the folder `NAME_files` from that, and doesn't look whether it exists. The picker asks only about `NAME.html`. So if `NAME.html` is not there but `NAME_files` is, the user gets no question at all. Examples: the user renamed `Home.html` to `Home (bank).html` (which still refers to `Home_files/`) and now saves another page titled "Home"; or keeps notes or a download in `NAME_files`. Output of the script: before `Home_files/kept.txt, Home_files/mine/deep/letter.txt`; after `Home.html, Home_files/s_uOGC.css`. Before the fix, a save only added or overwrote files.
- **Refutation tried:** a symbolic link in the folder is only unlinked (`nsLocalFile::Remove` checks for that first), so nothing outside of the folder goes. `CleanupLocalFiles`, which runs after a failure, keeps files that it didn't make, so keeping them is the older rule. With subframes, `mCurrentDataPath` is the folder of the last document walked, so that one is cleaned and the top folder isn't: the clean-up also misses what it was made for.
- **Upstream:** the same.
- **Fix:** delete only files whose name has the form that a save gives (`_XXXX` seed before the extension), and only if `NAME.html` itself was replaced; never folders that aren't `*_data`. Or drop the clean-up: the cost is a few stale files.
- **Who:** [WEB] with the user action Save Page As. All desktop platforms.

### 2. Text hidden with `-webkit-text-security` is readable in a PDF made by printing

- **Rating:** CONFIRMED (reproduced with `print_masked.py`, which prints to PDF and extracts the text with `mutool`).
- **Severity:** low. The page knows the text anyway. But the user who prints or saves a page to PDF sees bullets, and the file that they pass on contains the PIN or key in clear.
- **Original fix:** bug 2037803, a1e79e2a61c7: a cloned text node lost `NS_MAYBE_MASKED`, so a password was printed in clear.
- **Variant:** `nsTextFrame::PropertyProvider::GetSourceText`, layout/generic/nsTextFrame.cpp:4551. It gives the characters that belong to the glyphs, and refuses only for `transformedTextRun->mStyles[i]->mMaskPassword`: "The DOM text is never masked, so we must explicitly return false for masked password characters." `-webkit-text-security` masks in another way: `BuildTextRunForFrames` (2703) passes `TextSecurityMaskChar()` to the transforming factory and leaves `mMaskPassword` false. So the original text is returned.
- **Path:** `gfxTextRun::DrawGlyphs` puts that text into the `GlyphBuffer`; `RecordedDrawGlyphs` sends it to the parent; Skia's PDF backend writes it as ToUnicode or ActualText. Output: `discsecret`, `circlesecret` and `inputdisc` (an `<input type=text>` with the property, as many sites use for card numbers and one-time codes) are in the PDF's text; `type=password` stays as bullets. The same text goes to every other print target that takes source text (on Windows `PrintTargetWindows`; not tested).
- **Refutation tried:** accessibility masks it: `TransformChars` (12066) passes the same mask character. So the places disagree, and it isn't meant. Came with bug 2055405 part 5 (4996b81d5070, 2026-10-16).
- **Upstream:** the same.
- **Fix:** in `GetSourceText`, return false at the start if `mTextStyle->TextSecurityMaskChar()` is not 0.
- **Who:** [WEB] with the user action print, or save as PDF. All platforms.

### 3. A page with an open serial port can make the "in use" icon vanish

- **Rating:** CONFIRMED (reproduced with the mock serial ports: `serial_indicator.py`).
- **Severity:** low. The user granted the port, but the icon that says "this tab is connected to a serial device" goes away while the page still reads and writes.
- **Original fix:** bug 2032631 (f98a585e05fe) moved the permission for a port to the parent. Its follow-up, bug 2059230 (808830dead0a, 2026-09-16, which the third audit read and called complete), moved the state of the icon there too, and brought this bug.
- **Variant:** `SerialPortParent::ActorDestroy`, dom/webserial/SerialPortParent.cpp:555. `NotifySharingStateChanged();` is called for every actor that goes away, also if its port was never open. Before 2059230 it was `if (mSharingConnected) { NotifySharingStateChanged(false); }`. The header says "Should only be called when there's a transition from open->closed or closed->open, as otherwise the sharing indicator can get out of sync".
- **Path:** `navigator.serial.getPorts()` in a worker makes a second `SerialPortParent` for the port (`RecvClone`). When the worker ends, `ActorDestroy` sends "serial-device-state-changed" with `connected=false`. `SerialDeviceSharingHelper.observe` (browser/modules/SerialDeviceSharingHelper.sys.mjs) counts per tab, so 1 becomes 0, and the icon in the address bar and on the tab goes away. Output: `connected=true`, icon visible; worker terminated, `connected=false`, icon not visible, and then `port.writable` still takes data and `getSignals()` works. Every other port object that wasn't open does the same: a second granted port that is forgotten, an iframe with a port that is removed.
- **Refutation tried:** the count is clamped at 0 and is only increased in `RecvOpen`, so nothing repairs it until the port is closed and opened again. The permission panel reads the same state.
- **Upstream:** the same.
- **Fix:** move the call into the `if (mIsOpen)` block just above it, after `mIsOpen = false`.
- **Who:** [WEB] after the user has chosen a port for the page. Desktop platforms.

### 4. A style sheet load that joins another one in progress keeps the wrong principal, base URL and referrer

- **Rating:** CONFIRMED (reproduced in the optimized browser: `sheet_ext.py` for the principal, `sheet_coalesce.py` for the base URL and the referrer).
- **Severity:** low. A content script can read the rules of a cross-origin style sheet that it has no permission for. A page can't. The rest is wrong behaviour.
- **Original fix:** bug 2018400, 8b5e58f9df78: `StyleSheetInfo`'s copy constructor didn't copy `mOriginClean`. Both come from bug 1995282 (f7c56c1d096a), which moved the URL data, principal and referrer info from the shared `StyleSheetInfo` to each `StyleSheet`.
- **Variant:** `Loader::CreateSheet`, layout/style/Loader.cpp:1109: `sheet = cacheResult.mLoadingOrPendingValue->ValueForCache();` clones the sheet of a load that is in progress or pending. The clone shares `StyleSheetInfo`, so it gets the contents and `mOriginClean` once the load is done. But `mURLData` is a member of `StyleSheet` now (`mURLData(aCopy.mURLData)`, StyleSheet.cpp:54), and at that time it is what `CreateSheet` put there as a placeholder: `sheet->SetURIs(aURI, aURI, referrerInfo, LoaderPrincipal());` (Loader.cpp:1123). `SheetLoadData::OnStartRequest` calls `SetURIs` with the final URL, referrer info and principal only for the sheet of the first load (Loader.cpp:784). `SharedStyleSheetCache::LoadCompletedInternal` walks the `mNext` chain and doesn't update the others.
- **Path:** a page has two `<link>` elements with the same cross-origin URL (or two documents of one origin in one process do), and the second is added while the first loads. `StyleSheet::AreRulesAvailable` lets an extension in if `aSubjectPrincipal.Subsumes(URLData()->Principal())`, meant for the extension's own sheets. The expanded principal of a content script subsumes the page's principal, which the second sheet wrongly has. Output of `sheet_ext.py`: page: `SecurityError SecurityError`, content script: `SecurityError || .secret-of-other-origin { color: red; }`. With a redirect, a rule that script adds to the second sheet resolves `url(new.png)` against `/first/` instead of `/final/`, with `/first/a.css` as the referrer.
- **Refutation tried:** the page itself is checked with `mOriginClean`, which is shared and right. The entry that goes into the cache is cloned from the first load's sheet, so it's right too. Contents that were parsed keep the right URL data until the sheet is modified.
- **Upstream:** the same.
- **Fix:** in `LoadCompletedInternal`, for each `data` after the first one that isn't `mSheetAlreadyComplete`, copy `mURLData` and `mOriginalSheetURI` from `aData.mSheet` before `SetComplete()`.
- **Who:** an extension with a content script in the page. All platforms.

### 5. Nonces stay readable by CSS selectors for elements that come from a template or another document

- **Rating:** CONFIRMED (reproduced with `nonce_adopt.py`).
- **Severity:** low. The protection that fails is the one against style injection that reads a nonce with selectors such as `script[nonce^=a]`; the attacker then still needs a way to inject a script.
- **Original fix:** bug 2007083, 0e852ba43ace: the hiding was missing for MathML elements.
- **Variant:** `nsGenericHTMLElement::AfterSetAttr`, dom/html/nsGenericHTMLElement.cpp:991, and the same in `SVGElement::AfterSetAttr` (dom/svg/SVGElement.cpp:371) and `MathMLElement::AfterSetAttr` (dom/mathml/MathMLElement.cpp:766): `if (OwnerDoc()->GetHasCSPDeliveredThroughHeader()) { SetFlags(NODE_HAS_NONCE_AND_HEADER_CSP); }`. Only the document at the time when the attribute is set counts. `BindToTree` (nsGenericHTMLElement.cpp:546) empties the attribute only if the flag is set.
- **Path:** the contents of a `<template>` belong to an inert document without a CSP, so the flag isn't set. `template.content.cloneNode(true)` keeps that document; the usual `append()` of the clone adopts it, which doesn't look at the nonce again. Output, in a page with the header `Content-Security-Policy: script-src 'nonce-SECRET'`: for `cloneNode` + `append`, for `DOMParser` and for `append(template.content)`, `getAttribute("nonce")` is `SECRET` and `matches("[nonce^=SEC]")` is true, for HTML and SVG elements alike (MathML has the same code; not tested). With `importNode`, `innerHTML` and the parser the attribute is empty.
- **Refutation tried:** the HTML standard says to empty the attribute when the element becomes connected in a document whose CSP came in a header, whatever document it was made in. Not the same as the known item about `srcdoc` documents (there the document has no header of its own).
- **Upstream:** the same.
- **Fix:** let `AfterSetAttr` set the flag for any non-empty nonce (rename it to `NODE_HAS_NONCE`), and move the check of `GetHasCSPDeliveredThroughHeader()` into the three `BindToTree`s, next to the flag.
- **Who:** [WEB], a page that makes elements with a nonce from a template and has a hole for style injection. All platforms.

## Weak leads

Crash of the own tab only (release checks, no memory unsafety), reproduced:

- `DocumentOrShadowRoot::OnDeleteAdoptedStyleSheets`, dom/base/DocumentOrShadowRoot.cpp:173, `mAdoptedStyleSheets.ElementAt(aIndex)`: a page that keeps the array `shadowRoot.adoptedStyleSheets` and drops the host can write `arr.length = 0` after the cycle collector has unlinked the ShadowRoot (which empties the C++ list) and before the wrapper is finalized (`obsarray_unlink.py`, upstream too). `arr.push()` is fine because the setter checks the index. `SpeechRecognition::OnDeletePhrases` (dom/media/webspeech/recognition/SpeechRecognition.cpp:502) has the same form (not tested). Fix: return if `aIndex >= Length()`.
- `LocalAccessible::UnbindFromParent`, accessible/generic/LocalAccessible.cpp:3064: `CachedTableAccessible` is invalidated only for rows, tables and cells, not for a row group or generic container that `aria-owns` moves out of the table. Later `MOZ_RELEASE_ASSERT(acc == mAcc, "Cell's cached mAcc is dead!")` ends the tab (`a11y_rowgroup.py`, upstream too). RemoteAccessible in the parent is fine. Fix: invalidate the nearest table ancestor whatever the role.

Compromised content process, read only:

- `PdfStructTreeBuilder::BuildStructSubtree`, accessible/pdf/PdfStructTreeBuilder.cpp: `aAcc->TagName()->ToString()` is a null dereference in the parent if the child sends a MathML accessible without a tag; only during a print.
- `RemotePrintJobParent`/`PdfStructTreeBuilder`: RecvPrinting for a document that isn't being printed, or twice, leaks a builder or makes `mPendingOopIframes` wrong, and the print never starts.
- `UDPSocketParent::RecvBind`, dom/network/UDPSocketParent.cpp:73: a second Bind replaces `mSocket` without closing the first one, which keeps its port and its listener.
- `SerialPortParent::RecvClone`, dom/webserial/SerialPortParent.cpp:467: clones of clones can form a chain of any length, which `NotifyConnected`, `NotifyDisconnected` and `ActorDestroy` walk by recursion. Needs a granted port.
- `SerialManagerParent::RecvRequestPort`: the parent checks neither the permissions policy of the frame nor user activation (it says so); the user still gets the prompt.
- `BrowserParent::RecvReplyKeyEvent` doesn't compare `mMessage` with the event that was sent.
- `TCPServerSocketParent::SendCallbackAccept`: after the fix of 2038701, an early return leaves the `AddIPDLReference()` without its release, so the object leaks (the pref is off).

Wrong behaviour that I noticed on the way:

- `MIDIAccess::FireConnectionEvent`, dom/midi/MIDIAccess.cpp: `mOutputMap->Has(id)` lacks the `!` that the input branch has, so an output port that is plugged in again isn't put back into the map. Known: `Upstream bugs to report.md`.
- `HTMLSlotElement::Assign` returns early as "identical" when the only change is to drop a manually assigned node that isn't a child of the host.
- A same-origin style sheet that was first loaded by an `@import` of a sheet that isn't origin-clean is cached as not origin-clean, and a direct `<link>` to it then can't read its rules.
- `text-emphasis`, `word-spacing` and tab handling of masked password text look at the original characters, so spaces and punctuation can be told apart on the screen (not tested).

## Table

| Bug | What | Result |
|---|---|---|
| 1885860 | names of files that Save Page As writes | variant: see 1. Sanitizing of names, `_data` folders, symbolic links read: fine |
| 1967270 | nsContentPolicyType isn't contiguous | complete, no variants found (201 of 268 uses of ContiguousEnumSerializer checked by script, `enums.py`; the other 67 only by name) |
| 1993379, 2040163 | SVG text iterators without a root | complete for its bug; read the diffs, and that each iterator is made after the last `UpdateGlyphPositioning()`; the rest of SVGTextFrame not read |
| 2007083 | nonce hiding for MathML | variant: see 5 |
| 2011842 | invalid message of a widget event | complete, no variants found (all of nsGUIEventIPC.h read) |
| 2014596 | manual slot assignment across shadow trees | complete, no variants found (one functional bug above) |
| 2018400 | origin-clean flag of cloned sheets | complete for the flag; variant for the URL data: see 4 |
| 2021988 | BrowserParent's sFocus | complete, no variants found (other statics, IMEStateManager and capture read; known: 5E3) |
| 2023657 | AccessibleCaretManager | complete, no variants found (the two update functions read, three earlier audits covered the rest) |
| 2023902 parts 1-7 | class and message of events over IPC | complete, no variants found in nsGUIEventIPC.h and its receivers; APZ's side not examined; `Assign*EventData` only skimmed |
| 2024224 | PaymentResponse::Retry | complete, no variants found (the other Payment methods read; pref is off) |
| 2024418 | Console::PopulateConsoleNotification | complete, no variants found |
| 2024431 | detached Float32Array in Pose | complete, no variants found: all users of typed array memory in dom/, netwerk/base and js/xpconnect were listed; those in 2D canvas, ImageData, ImageBitmap, DOMMatrix, Web Audio, WebCodecs (video, audio data, images), OPFS, TCPSocket, encoded RTC frames and byte streams read. WebGL, WebGPU, WebCrypto, the text coders, SourceBuffer and chrome-only code not read |
| 2024914 | test for 2023608, observable arrays through a CCW | complete; safe crash: see weak leads |
| 2025268 | test for 2024416, observable array on the wrong interface | complete, no variants found |
| 2025991 | test for 2024472, adoptedStyleSheets after adoption | complete, no variants found |
| 2027261 | sticky continuations | complete, no variants found (also bug 1437761's new code and PresShell's lists of frames) |
| 2027288 | table caches of accessibility | complete for memory safety; safe crash: see weak leads |
| 2027294 | native anonymous content of HTMLEditor | complete, no variants found (the present HTMLAnonymousNodeEditor.cpp read, the callers only listed) |
| 2027308 | empty text leaves | complete, no variants found |
| 2027309 | bullet updates | complete, superseded by later code |
| 2027428 | form owner of a custom element whose upgrade failed | complete, no variants found |
| 2028537 | missing IB-split sibling | complete, no variants found (all users of the two properties listed and read) |
| 2029511 | MSAA enumerators with raw accessibles | complete, no variants found: EnumVariant compares its raw pointer before use, ATK's hyperlink dies with its object, macOS text markers look up ids. Read only: nothing was run on Windows or macOS; LazyInstantiator and mozTableAccessible not read |
| 2029753 | tagged PDF with out-of-process frames | complete; weak leads |
| 2032631 | permission flow of Web Serial | complete; its follow-up 2059230 has a bug: see 3. Known: 5H2 |
| 2033697 | enums of MIDI over IPC | complete, no variants found (known: no permission check in the parent, `open_count`, panic) |
| 2034352 | URL::SearchParams | the fix is in the tree; upstream wasn't sure that it cured the crash, and I found no other cause |
| 2036905 | UDPSocketParent reads mSocket on the wrong thread | complete, no variants found in dom/network |
| 2037803 | masked text in clones | variant: see 2. Translation and spell checking only skimmed |
| 2038357 | fingerprinting resistance, device pixel ratio | complete; the sibling was fixed after the fourth audit |
| 2038439 | adopted sheets of a dying document | complete; safe crash: see weak leads |
| 2038477 | BindChildDoc across BrowserParents | complete, no variants found (known: 5H3) |
| 2038701 | TCPServerSocketParent lacks a reference | complete; all `[ManualDealloc]` actors that the parent constructs checked: fine |
| 2041087 | NotifySelectionListeners without a document | complete (read the diff) |

Script in the middle of a C++ method, beyond the bugs above: read and found safe: CustomElementRegistry, FontFaceSet, XRSystem, GamepadManager, PictureInPictureService, MIDI, Payment, Navigation trackers, Serial, Navigator's VR part, `getContext` of both canvas kinds, `Animation.rangeStart`/`rangeEnd`, `CSSStyleSheet.replace()` (its promise runs script inside `SharedStyleSheetCache::LoadCompletedInternal`, but nothing raw is used afterwards), `registerProcessor`, `FileSystemWritableFileStream.write()`, datagram writes, `ImageDecoder`'s promises, IndexedDB keys. Not read: DataTransfer, callers of postMessage.
