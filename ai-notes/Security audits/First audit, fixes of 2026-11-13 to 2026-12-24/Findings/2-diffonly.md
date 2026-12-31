# Second pass: fixes that the first pass read only as diffs

HEAD at the time: prime 8c8fbd5f298c on origin/main 878c1c96d855. Scripts and pages: /tmp/secvar/work/2-diffonly/ (also on aclank, where the debug and optimized builds of the first pass are).

## Findings

Most serious first.

### 1. The check of font descriptors from content (bug 2086014) does nothing on Windows and macOS

**LIKELY** (read only). Severity: moderate at most; it needs a content process that is already compromised.

Original fix: bug 2086014 makes the parent or GPU process validate font descriptors that arrive over IPC, because they contain a path that the receiver opens.

The variant: gfx/2d/Factory.cpp, `Factory::ValidateUnscaledFontDescriptor`:

    case FontType::DWRITE:
      return true;
    case FontType::MAC:
      return true;

Linux accepts only files that fontconfig knows. Android rejects what isn't a regular file, and files on tmpfs, proc and sysfs.

Path on Windows: `OpAddFontDescriptor`, `WebRenderBridgeParent::UpdateResources`, `ValidateFontDescriptor`, `AddFontDescriptor`, WebRender's `add_native_font` (platform/windows/font.rs), `dwrote::FontFile::new_from_path(path)`. The canvas path is the same: `RecordedFontDescriptor::PlayEvent`, `UnscaledFontDWrite::CreateFromFontDescriptor`, `CreateFontFileReference`. macOS uses the path as a font URL (ScaledFontMac.cpp, macos/font.rs).

Effect: content chooses which file the more privileged process opens and parses as a font. On Windows that might include a UNC path, so a connection to a remote server. Not verified: that DirectWrite opens UNC paths in the sandboxed GPU process. The link is missing until someone tries it on Windows.

Fix: accept only paths in the system collection or in the font directories; at least reject UNC and device paths.

### 2. A failed WebCodecs flush still acts on a decoder that was reset and configured again (sibling of bug 2087196)

**CONFIRMED** (debug: assertion; optimized: content process crash). Severity: low. The crash is always a read at address 0: the state is already `Closed`, so nothing can set `mProcessingMessage` again.

Original fix: bug 2087196, e85dfda37649 (and 2082890, 24986aed251b, 034a7ecd0ab2). Output tasks queued before `reset()` ran against the codec's new configuration; they now carry `mResetGeneration` and are dropped. The error tasks were not changed.

The variant: `DecoderTemplate::ProcessFlushMessage`, dom/media/webcodecs/DecoderTemplate.cpp:858-869. When the drain or flush is rejected, it queues

    [self = RefPtr{this}]() MOZ_CAN_RUN_SCRIPT_BOUNDARY {
      ...
      self->mProcessingMessage.reset();
      self->CloseInternal(NS_ERROR_DOM_ENCODING_NOT_SUPPORTED_ERR);
    }

If the page calls `reset()` and `configure()` before that task runs, `mProcessingMessage` is the new `ConfigureMessage`, whose promise request is being tracked. `reset()` destroys it without `Cancel()`, so the request is never disconnected. `CloseInternal` then shuts the agent down, which rejects the configure promise, and its callback (`ConfigureDecoderAgent`, line 633) calls `self->mProcessingMessage->AsConfigureMessage()` on null. A `DecodeMessage` in progress would go the same way (line 730 on).

Path: `VideoDecoder.decode()` of a key chunk and a corrupt delta chunk; ffmpeg's frame threads report the corrupt packet only when draining; `flush()` -> `DecoderAgent::DrainAndFlush` -> `FFmpegDataDecoder::ProcessDrain` rejects; script that is already in the event queue runs between the rejection and the queued task.

Reproducers: /tmp/secvar/work/2-diffonly/wc1.html (debug: `Assertion failure: !mRequest`, MozPromise.h:1696) and wc2.html (optimized: SIGSEGV at address 0, DecoderTemplate.cpp:633, stack read from the core). They sweep the number of tasks before `reset()`, because the window is one task wide.

The encoder has the same task (`EncoderTemplate::ProcessFlushMessage`, EncoderTemplate.cpp:1116-1126). There the message is reference-counted and the callbacks of configure and flush hold their own reference, but the callback of encode dereferences `self->mProcessingMessage` (line 1005). Read only: I didn't look for a way to make an encoder's drain fail.

Tried to refute it: whether the callback could find a stale message instead of null (no: `CloseInternal` sets `Closed`, and `configure()` then throws); whether the request holder's destruction leaves a dangling pointer (no: the callback owns a reference to the decoder, and the holder only drops its reference to the request).

Milder effect of the same omission: the other error tasks ("Error during decode runnable", "Error during configure" and so on, in both files) also ignore the generation, so an error from before `reset()` closes the codec that was configured after it. Read only.

Fix: capture `gen = self->mResetGeneration` in every error task and return if it has changed. That is enough for the crash too: with an unchanged generation, `mProcessingMessage` is still the completed flush message.

### 3. Two insertions in the HTML parser still miss cycles through shadow roots and template contents (bugs 2091646, 2055869)

**CONFIRMED** (content process crashes in the debug and the optimized build). Severity: low. Both core dumps that I looked at show stack exhaustion (the fault is at the edge of the stack, in endless recursion), a safe crash.

Original fixes: 2055869 (d37f7da4d11d) added a cycle check to `AppendChildrenToNewParent`, because a reaction of a customized built-in element can move the new parent below one of the children. 2091646 (36bede531421) and 2098809 (2c292ec5e030) then changed the checks in `CanInsert`, `FosterParent` and the XML sink to `ContentIsHostIncludingDescendantOf`, which also looks through shadow roots and template contents. Two places in parser/html/nsHtml5TreeOperation.cpp were left behind.

**3a.** `nsHtml5TreeOperation::AppendChildrenToNewParent`:

    if (MOZ_UNLIKELY(aParent->IsInclusiveDescendantOf(child))) {
      continue;
    }

Path: `<a is="x-a"><div><span id="host"></span>text</a>`. At `</a>` the adoption agency creates a clone of the `<a>`; the constructor of the customized built-in puts that clone into a new shadow root of `#host`. `#host` is a child of the `<div>`, so it's then appended to the clone, which is inside its shadow root. `Element::BindToTree` and `ShadowRoot::Bind` call each other until the stack ends. Reproducer: /tmp/secvar/work/2-diffonly/aa1.html. The same with template contents (aa2.html) is harmless, because the next operation moves the clone out again.

**3b.** The fallback of `opGetShadowRootFromHost`, when the declarative shadow root can't be attached:

    if (MOZ_UNLIKELY(node->HasChildren()) &&
        host->IsInclusiveDescendantOf(node)) {
      return NS_OK;
    }
    nsHtml5TreeOperation::Append(node, host, mBuilder);

`node` is the `<template>`. Path: `<div id="host"><template is="x-t" shadowrootmode="open">`, where the constructor of the customized template attaches a shadow root to `#host` (so that the declarative one fails) and moves `#host` into its own `content`. The template is then appended to `#host`. This cycle stays: `t.content.contains(h)` and `h.contains(t)` are both true afterwards. `h.cloneNode(true)` crashes, `h.outerHTML` doesn't end. Reproducers: ds1.html (cycle), ds2.html (serialize), ds3.html (clone).

Tried to refute it: the adoption agency tests of upstream (`adoption-agency-reparenting-shadow-cycle.html`, `custom-element-reparenting-shadow-cycle.html`) cover other insertions, and are disabled in the tree because they crashed (bug 2070682). They might pass now, after 2091646; I didn't run them.

Fix: use `CanInsert(child, aParent)` in 3a and `CanInsert(node, host)` in 3b.

### 4. `nsFirstLetterFrame::Reflow` reflows a null child: a small page crashes the content process

**CONFIRMED** (reproduced in the debug and the optimized build). Severity: low. All six crashes in the optimized build were null dereferences at the same address, 0x6c. Not caused by the fork (its layout commits don't touch this code).

Found by a random test for siblings of 2100226, 2100192 and 2100489 (first-letter and first-line frames).

Where: layout/generic/nsFirstLetterFrame.cpp, `nsFirstLetterFrame::Reflow`:

    // Grab overflow list
    DrainOverflowFrames(aPresContext);

    nsIFrame* kid = mFrames.FirstChild();

`kid` is then used without a check: `WritingModeForLine(wm, kid)`, or `ll->ReflowFrame(kid, ...)`, which crashes in `nsLineLayout::NewPerFrameData`.

Path: web content. A ruby box, `::first-letter`, text that goes from left-to-right to right-to-left, and a change of width. Probable cause (read, not traced in a debugger): `RemoveEmptyInFlows` (nsTextFrame.cpp, called from `SetLength`) removes the text child of a letter-frame continuation, and the letter frame stays, empty.

Reproducer: /tmp/secvar/work/2-diffonly/o1.html

    <style>.c{font:16px/18px monospace;width:51px} .c::first-letter{color:blue}</style>
    <div class=c><ruby>xyyy zz&#x5d0;&#x5d1; &#x5d2;lorem</ruby></div>
    then: flush layout, set the width of .c to 207px

Tried to refute it: without the ruby box, without the Hebrew text, with shorter text or without the change of width, there's no crash. A second random test without `::first-letter` ran about 27,000 pages in the optimized build with no crash, so this looks like one bug.

Fix: remove the empty letter-frame continuation together with its last text child; or, simpler, return a zero size and a complete status from `Reflow` when `mFrames` is empty.

### 5. `ApplyLineClamp` stores float edges in a block line

**CONFIRMED** (debug assertion reproduced). Severity: low, wrong margins; I found no access out of bounds (sizes from reading the classes, not measured).

Original change: bug 2104729, 3dc9235e5584 (2026-12-17), which keeps the ellipsis of a clamped line clear of floats.

Where: layout/generic/nsBlockFrame.cpp, `nsBlockFrame::ApplyLineClamp`:

    if (r.HasFloats()) {
      ...
      targetLine->SetFloatEdges(r.mRect.IStart(wm) - frameIStart,
                                r.mRect.IEnd(wm) - frameIStart);
    }

The target line can be a block line. `nsLineBox::SetFloatEdges` only asserts `IsInline()` and then writes through `mInlineData`, which shares a union with `mBlockData`. If the line already has `ExtraBlockData`, the write lands on `mCarriedOutBEndMargin`; if not, an `ExtraInlineData` is allocated and later deleted as `ExtraBlockData`.

Path: web content, `line-clamp: auto` with a `max-height`, a float next to the clamped line, and an empty block as the last line that fits. Same pref as in 1.

Reproducer: /tmp/secvar/work/2-diffonly/fe4.html. Debug build: "Assertion failure: IsInline() (block line can't have float edges), at layout/generic/nsLineBox.cpp:510". Three simpler pages (fe1 to fe3) don't assert.

Fix: call `SetFloatEdges` only if `targetLine->IsInline()`.

### 6. The fix of bug 2093675 is incomplete: `text-wrap: balance` with `line-clamp: auto` still steps an exhausted iterator

**CONFIRMED** (debug assertion reproduced). Severity: low. In an optimized build, at most a null dereference; I found no path to memory unsafety, and the test page renders correctly there.

Original fix: bug 2093675, 69760cde9d53, layout/generic/nsBlockFrame.cpp. `getClampPosition` looked at the line after the one with the ellipsis without handling "there is no next line".

The variant: `nsBlockFrame::Reflow`, lambda `getClampPosition` (about line 2023):

    iter.Next();
    line = iter.GetCurrentLine();
    if (!line) {
      line = prevLine;
    }
    nsIFrame* firstChild = line->mFirstChild;
    if (firstChild && firstChild->IsTextFrame()) {
      ...
      return BalanceTarget{...};
    }

When the iterator is exhausted and the previous line doesn't start with a text frame (a `<span>`, say), nothing returns, so the `for` loop runs its own `iter.Next()` on the iterator that is already at the end. `LineClampLineIterator::Next()` only asserts that; it then does `line->BEnd()` with a null `line` and increments the line iterator past the end sentinel, where it wraps to the first line.

Path: web content; `line-clamp: auto` (pref `layout.css.line-clamp.enabled`, on in Nightly and in both builds of this fork) with `max-height` and `text-wrap: balance`, two or more inline lines whose last one starts with a non-text frame, then a fixed-height empty block that doesn't fit (`HandleBlock` sets `mHasNonFittingBlock`).

Reproducer: /tmp/secvar/work/2-diffonly/clampauto-span.html

    <div style="width:120px;font:16px/18px monospace;text-wrap:balance;max-height:60px;line-clamp:auto">
    <span>aaa bbb ccc ddd eee fff</span><div style="height:200px"></div></div>

Debug build: "Assertion failure: mCurrentFrameOffset.mCurrentLine != mEnd && mCurrentFrameOffset.mFrame (Don't call Next() when the iterator is at the end), at layout/generic/nsBlockFrame.cpp:1345".

Tried to refute it: the same page with bare text instead of the span (the case that the fix covers) doesn't assert; numbered `line-clamp` can't reach the state (it needs a line after the clamp); the optimized build is fine, because the null read is dead code there and, after wrapping, the iteration stops at the first inline line of the root with a null frame, so the sentinel is never used as a line.

Fix: once the ellipsis line is found, always leave the loop: `return BalanceTarget{};` when the target line doesn't start with a text frame.

## Weak leads

- `AnonymousDecoderImpl::OnMetadata` (image/ImageUtils.cpp): ImageDecoder with desiredWidth/desiredHeight on a GIF whose first frame has delay 0 turns downscaling on before the decoder knows that the image is animated; nsGIFDecoder2.cpp:814 then asserts "Downscaling an animated image?" in debug; memory-safe in release, later frames just aren't composed (read, not run).
- `ImageDecoder::CheckOutstandingDecodes`: the last `else` has no `++i` (already in the first pass; still true).
- `::first-line` isn't rebuilt when a block between two inline runs is removed (`aaa<div id=x></div>bbb`, then `x.remove()`): the first line holds the line frame plus unwrapped siblings. Debug assertion `!startFrame->mNext` in nsLineLayout.cpp (from 2023, bug 1805603), reproduced with m1.html, m2.html and m4.html; no crash in the optimized build; wrong styling only. Fix: reframe on removal in nsCSSFrameConstructor.
- The first-line bug behind 2100489 is most likely 2100192 (0351c5d7eacf, a6a94a79a18f). Its message says "There's another bug for this but this is needed too", so one more may still be open upstream. I found no other stale parent in nsInlineFrame or nsFirstLineFrame.
- 2101065 forbids foreignObject in the parent process, but an SVG image whose root is XHTML probably still gets frames for its HTML there, before `OnSVGDocumentParsed` rejects it (read, not verified).
- Android's font path check accepts any regular file on a normal filesystem, and checks before it opens.
- `MFTEncoder::CreateInputSample(size_t)` passes the size to a `DWORD` parameter: a frame of 4 GB or more would get a truncated buffer. Unreachable as long as no encoder accepts such a size. Fix: `CheckedInt<DWORD>`.
- `D3D11DXVA2Manager::SupportsConfig` doesn't check the result of `QueryInterface` for `ID3D11VideoDevice` before it uses the pointer (null dereference on a device without video support).
- `nsLineIterator::GetLineAt` asserts `mIndex >= 0` for an empty block (`Selection.modify("move", "forward", "line")`); debug only, release returns null correctly.
- Debug assertions seen in the random test, not investigated: "Any line break inside ruby box should have been suppressed" (nsRubyBaseContainerFrame.cpp:643, page fo-2001945.html) and "Explicit float list is out of sync with float cache" (nsBlockFrame.cpp:9670).
- desiredWidth or desiredHeight of 0 is accepted by ImageDecoder and fails safely later.
- `Document::AdoptNode` refuses to adopt a node into its own descendant document, but uses `IsInclusiveDescendantOf`, so an iframe inside a shadow root gets past the check. Tested in the debug build (ad1.html, ad2.html): no assertion, no crash.
- `Localization::FormatValues` still resolves an array with `MaybeResolve`, unlike `FormatMessages` after 2099451. Unreachable from a content global today; fix for consistency.

## Table

| Bug | What | Result |
|---|---|---|
| 2093675 | null line in balance + line-clamp | variant: see 6 |
| 2090661 | WebCodecs: failed transfers ignored, wrong compartment, only the first transferable adopted | complete, no variants found (AudioData, EncodedAudioChunk, ImageDecoder, CloneBuffer, JS steal/detach read in depth) |
| (ImageDecoder classes) | lifetime, size limits, off-thread decoder | no variants found, one weak lead |
| 2090667 | stale servo data after moveBefore() under an unstyled parent | complete, no variants found |
| 2090136 | frames left behind after a missed invalidation | complete, no variants found (HTMLInputElement.cpp:4643 not read closely) |
| 2090165 | wrong abs-pos containing block for block ruby | complete, no variants found |
| 2090135 | content-visibility change without reflow | complete, no variants found |
| 2108020 | missing grid containing block property dereferenced; abspos font inflation roots | complete, no variants found |
| 2078993 | script could destroy the accessible carets between the two caret updates (real fix 955b3b5b7fc1) | complete, no variants found (UpdateCarets checks IsTerminated after each mode; callers in AccessibleCaretManager skimmed) |
| 2086014 | unvalidated font descriptors from content | variant: see 1 |
| 2100447 | NaN or huge font size in FreeType | complete, no variants found |
| 2095616 | color glyph bounds drew into a target | complete, no variants found |
| 2104786 | static_cast to MultipartImage without a check | complete, no variants found |
| 2101065 | foreignObject in the parent process | complete for foreignObject; weak lead above |
| 2100489 | gfxSVGGlyphs and first-line frames | complete, no variants found; weak leads above |
| 2100192 | stale parents of first-line frames | complete, no variants found (read closely) |
| 2100226 | first-letter frames | found 2 while testing the area |
| 2104729 | ellipsis over floats | variant: see 5 |
| 2071748 | Ion pass that reordered instructions | removed upstream, no remnants |
| 2104456 | ARM32 move cycles used the wrong slot | complete; arm64, riscv64 and loong64 read, mips not |
| 2099086 | ARM32 scratch register | complete as far as the diff shows (not run) |
| 2101333 | ARM32 scratch register | complete as far as the diff shows (not run) |
| 2106848 | Win64 TIB | complete as far as the diff shows (not run) |
| 2100622 | assertions about interrupt handlers | not security (hardening); diffs read |
| 2105444 | shell only | not security; diff read |
| 2097369 | collator compared identical prefixes wrongly | not memory safety, wrong results only; diff read |
| 2068323 | two uninitialized bools in SpeechSynthesisVoice | complete; siblings in dom/media/webspeech not searched |
| 2071063 | race when creating the parakeet backend | complete as far as the diff shows; shutdown_backend not checked |
| 2083621 | MediaPipelineTransmit principal | complete, no variants found (all setters read) |
| 2088644 | decoder shut down by its owner during a callback | complete, no variants found (all decoders' callbacks read) |
| 2079061 | content script runs inside TimeMarchesOn (real fix 9f8119a9bf91) | complete, no variants found (all callers read) |
| 2080941 | same area, 077c88313bd9 | complete, no variants found |
| 2089358 | limits on AudioInfo | complete for decoders; audio encoders not checked |
| (MFTEncoder) | event source, samples, ProcessOutput | no variants found, one weak lead |
| (DXVA2Manager) | configuration, copies, sample wrappers | no variants found, one weak lead |
| 2079227 | autofill dropdown opened by focus from script | complete: focus from script, label.click() and select() are covered by the test; the callers of FLAG_BYACCESSIBILITY not searched |
| 2102171 | crash test only; the fix is probably 2102418 (41b831b69c89): a microtask checkpoint ran while an SVG image's document was torn down, introduced by 2093906 | complete, no variants found (external resource documents of an image inherit the image flag; EnumerateResources holds strong references; the other OnPageHide callers re-check their state) |
| 2083098 | OnChannelConnected replaced by the process-handle promise (6a90e98ea914, 1bf6c7da1f5d) | complete, no variants found (GPU, RDD, VR, Utility and GMP hosts read) |
| 2091646 | host-including cycles in the HTML and XML parsers | variant: see 3 |
| 2098809 | the same in FosterParent | variant: see 3 |
| 2102066 | custom elements that failed to upgrade | complete, diff read |
| 2093674 | aria-owned children weren't marked before their insertion | complete, diff read (MoveChild and the creation path both set the flag first) |
| 2095755 | WorkerPrivate used as font visibility provider on other threads | complete, no variants found (the new object is immutable apart from one atomic; CookieJarSettings has thread-safe refcounts) |
| 2096558 | input's shadow tree created while its children had frames | complete, no variants found (only `<input>` creates its tree lazily) |
| 2094857 | script cache encoded off-thread during shutdown | complete, no variants found (all users of sEncodeMutex read) |
| 2094159 | locked fetch body stream closed the native stream that its consumer reads on another thread | complete, no variants found (all users of the native stream read) |
| 2099451 | promise resolution ran a content getter inside a Rust callback | complete; weak lead above |
| 2101062 | SMIL serial numbers overflowed | complete, diff read |
| 2095735 | exception left pending after a failed module load | complete, no variants found (all callers go through the new wrappers) |
| 2095001 | wrong document unblocked after a transform | complete, diff read |
| 2090133 | WebVTT cue elements created in the content scope | complete, diff read; the new chrome-only createElementAndAppendChildAt is safe |
| 2106839 | editing state was checked at every EndUpdate | complete, diff read |
| 2090289 | layout state of the source document applied to the XSLT result (real fix eb7130b13dc7) | complete, diff read |
| 2082119 | import map error reported while scripts are blocked (real fix b8c5c062de71) | complete, diff read |
| 2082053 | libaom: freed encoder pointers, ignored control errors | complete as far as the diff shows; libvpx not examined |
| 2088673 | selection ranges exposed native anonymous nodes | complete, no variants found (rangeParent, caretPositionFromPoint and anchor/focus filter too) |
| 2046233 | encoding of an encoding-switch reload could cross origins | complete, diff read (every redirect entry must have the document's principal; values from IPC are checked) |
| 2055701 | CSP report leaked a service worker response's final URL | complete, diff read (both copies of the check changed) |
| 2074773 | Cache API lost a response's credentials mode | complete, diff read |
| 2083913 | worklet modules fetched through DOM Fetch objects | complete, diff read |
| 2100066 | the navigate event or structured clone replaced the document | complete, no variants found (all places that fire navigate events read; removing or replacing the frame from its handler tested in the debug build, nv1.html) |
| 2102005 | baseline CSP for system about:blank | complete, diff read |
| 2103045 | referrer sent when switching container | complete, diff read |
| 2088546 | length of the randomization key from IPC | complete, diff read |
| 2054633 | worker debugger registration from content | complete, diff read |
| 2090122 | ServiceWorker objects kept their global after unlink | complete, diff read |
| 2090797 | about: error pages could load in any process | complete, diff read |
| 2091455 | flag to bypass the classifier on reload | not security; diff read |
| 2093663 | parser-inserted script run when unsafe | complete, diff read |
| 2094861 | import maps after the module map was used | complete, diff read |
| 2095494 | thread assertion in IndexedDB | complete, diff read |
| 2102602 | trailing dot defeated fingerprinting overrides | complete, diff read |
| 2105253 | pending exception on AutoJSAPI init | hardening; diff read |
| 2084457 | permissions policy of `<object>` not refreshed | diff read; the first pass has a variant (origin-policy-ipc) |
| 2085708 | script and style caches kept URLs that Safe Browsing now blocks | diff read; the first pass has a weak lead on images |
| 2078005 | invalid characters in chrome: URLs | complete, diff read (now an allowlist) |
| 2081952 | history accepted internal URLs that map to files | complete, diff read |
| 2088338 | pages could move or resize mini windows | complete, diff read |
| 2042803 | macOS: inherited TCC rights of GPU and GMP processes | complete, diff read |
| 2089022 | unchecked D-Bus reply of ModemManager | complete, diff read |
| 2096117 | SVG image preloads ignored the referrer policy | complete, no variants found (all speculative loads checked) |
| 2098762 | text directive scrolled to without permission | complete, diff read |
| 2087196 | WebCodecs outputs queued before reset() were still delivered | variant: see 2 |
| 2082890 | frames still held when a decoder is reconfigured | complete for outputs (they carry the reset generation); error tasks: see 2 |
| 2089166 | active config kept when CreateDecoderAgent fails | complete, no variants found (the encoder does the same) |
| 2089536, 2068332 | VideoFrame from a buffer: size of the buffer against the coded size, odd sizes | complete, no variants found (read; planes that don't overlap always need at least the packed layout) |
| 2089555, 2089535 | VideoFrame.copyTo: size of the destination checked before the conversion, alignment check removed | complete, no variants found (CopyPlaneRegion checks source and destination again) |
| 1969762 | VideoFrame of a remote texture: planes read back over IPC | complete, no variants found (RemoteImageHolder::DeserializeImage checks the planes against the shared memory and the picture against the Y plane, then copies) |
| (VideoFrame, encoder and decoder templates) | no bug of their own; read at HEAD because the task named the WebCodecs classes | see 2; VideoEncoder.cpp, VideoDecoder.cpp and the audio codecs' files not examined, because out of time |
