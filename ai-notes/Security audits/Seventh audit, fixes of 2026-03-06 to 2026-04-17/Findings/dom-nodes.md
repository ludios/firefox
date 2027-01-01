# dom-nodes

All file:line references are for /home/at/tmp/secaudit7-src (b7849d4f0b61).

Two findings, both from the same fix (bug 1940116), low to moderate and low. No memory-safety variant was found in the rest of the group. The adoption bugs (2024433, 2024436, 2024453, 2024472, 2024655, and the adoption trigger of 2024437 and 2025346) can't happen any more in this tree: upstream removed the re-homing of reflectors (bugs 1470017, 2037112, 2037172, 2043804), so adoption fails before any state changes, and there is no rollback. The sixth audit noted the same.

## 1. An extension popup can cover the dialog that asks whether a site may open another application, and a click right after the popup closes accepts it

- **Rating:** CONFIRMED (reproduced; the suggested condition was tried in the same test and stops the click).
- **Severity guess:** low to moderate. Clickjacking like the original (sec-low), but the result is that an external application opens with an address that the attacker chose.
- **Who:** an extension with a toolbar popup; no permission needed. `action.openPopup()` needs no user gesture (`extensions.openPopupWithoutUserGesture.enabled` is true by default, also upstream). The user has to click where the extension tells them to. All desktop platforms.
- **Original fix:** bug 1940116, 711d6de50989. An extension popup could cover a permission prompt, close, and have the user's next click land on "Allow". The fix adds `addPanelHidingHandler` in `browser/components/extensions/ExtensionPopups.sys.mjs:41`: for 500 ms after the popup starts to hide, a capturing click listener of the window drops clicks, but only if `event.target.closest("panel:not(#unified-extensions-panel),#notifications-toolbar")`.
- **Variant:** dialogs in a tab are neither in a panel nor in `#notifications-toolbar`. They are documents of their own in `<browser class="dialogFrame">` (`browser/base/content/browser.xhtml:150`), so the selector never matches. They have their own delay, `EnableDelayHelper` (`toolkit/components/prompts/src/PromptUtils.sys.mjs:103`), which starts again only at a `focus` event of the dialog's window:

        this.focusTarget.addEventListener("blur", this);
        this.focusTarget.addEventListener("focus", this);

- **Path:**
  1. The extension opens its popup (up to 800x600).
  2. It makes the tab load a page that navigates to an external scheme. `ContentDispatchChooser._openDialog` opens `permissionDialog.xhtml` beneath the popup, and the popup stays open.
  3. The dialog takes the focus, and its delay (`security.dialog_enable_delay`, 1 s) runs out while the popup covers it.
  4. The popup closes. The dialog had the focus all the time, so there is no `focus` event and no new delay.
  5. The next click accepts.
- **Evidence:** `/home/at/tmp/secaudit7/work/dom-nodes/t-dialog-click.py`, run with `timeout 115 nice -n 10 python3 t-dialog-click.py` (ports 31050 and 31051, extension in `ext/`). It clicks as soon as the popup is hidden:
  - popup opened first: `"acceptDisabled":false,"dialogFocused":true ... "acceptedByFirstClick":true`, and the handler's address was loaded.
  - dialog opened first: `"acceptDisabled":true,"dialogFocused":false ... "acceptedByFirstClick":false`. In this order the blur protects it.
  - `t-dialog-key.py "popup first"` (popup of 780x560, window of 900x760) shows that the popup covers the whole dialog: popup [62,81,860,659], dialog [178,81,722,263], accept button [594,211,706,243].
- **Refutation tried:** the dialog's own delay (only the other order is covered); the Enter key while the dialog is covered (not accepted, `defaultButton="none"`); the filter seeing the click (the window's listener does get it, with the target in `permissionDialog.xhtml`, but the selector doesn't match). Not tested: a real mouse click that itself closes the popup; the test closed the popup with `hidePopup()` and synthesized the click.
- **Same gap, by reading only:** the other tab dialogs that use `EnableDelayHelper`: the app chooser with `enableButtonDelay`, and `CommonDialog` with `BUTTON_DELAY_ENABLE` (the question before a folder is uploaded, `PromptCollection.confirmFolderUpload`).
- **Upstream:** has it too; the files involved are identical to 249bbe33a9a0. In the bug (comment 27) the author planned to tell `EnableDelayHelper` about open popups, and comment 30 says that the focus event comes too late; the patch that landed doesn't touch it.
- **Minimal fix:** let `handleClick` also drop clicks in tab dialogs. This condition was tried with `t-dialog-filter.py`, as a listener of the window: the first click was dropped, one 2 s later worked.

        event.target.documentGlobal.browsingContext.embedderElement?.classList.contains("dialogFrame")

## 2. The same click filter misses the notification bars of tabs in split view

- **Rating:** CONFIRMED (reproduced).
- **Severity guess:** low (clickjacking, like the original).
- **Who:** an extension with a toolbar popup, plus a page that makes a bar appear (e.g. `registerProtocolHandler`, blocked popups), while the user has the tab in split view. `browser.tabs.splitView.enabled` is true by default (`browser/app/profile/firefox.js:3135`). All desktop platforms.
- **Original fix:** the same, 711d6de50989. It names `#notifications-toolbar` to cover notification bars.
- **Variant:** `browser/components/tabbrowser/Tabbrowser.sys.mjs:1906`, `#insertNotificationBox`, puts the bar elsewhere for a tab in the active split view:

        if (this.#isBrowserInActiveSplitView(browser)) {
          let browserContainer = this.getBrowserContainer(browser);
          ...
          browserContainer.prepend(box);

  The bar is then outside `#notifications-toolbar`. Its own delay (`_initClickJackingProtection`, `toolkit/content/widgets/notificationbox.js:652`) starts again only when the window itself gets the focus (`event.target === window`), not when a popup closes.
- **Path:** the bar shows, its delay runs out while the popup covers it, the popup closes, and the next click presses e.g. "Add HOST as handler" (`WebProtocolHandlerRegistrar.sys.mjs:543`).
- **Evidence:** `/home/at/tmp/secaudit7/work/dom-nodes/t-split-click.py`, run with `timeout 115 nice -n 10 python3 t-split-click.py` (port 31050). It uses a bar of its own with one button:
  - `{'split': False, 'inToolbar': True, 'pressedRightAfterClose': 0, 'pressedLater': 1}`
  - `{'split': True, 'inToolbar': False, 'pressedRightAfterClose': 1, 'pressedLater': 1}`
- **Refutation tried:** the bar's own delay, see above. No fork commit changes the filter, and no earlier audit reported it.
- **Upstream:** has it too (the split view code is upstream's).
- **Minimal fix:** add `.browserContainer > .notificationbox-stack` to the selector. Tried as a listener of the window in the last run of the same script: the early click was dropped, the later one worked.

## Weak leads

- `nsGlobalWindowOuter::EnterModalState` (dom/base/nsGlobalWindowOuter.cpp:6256) keeps a raw `topWin` while `EndDragSession` dispatches `dragend`. The calling frame keeps the top window alive. Hardening: `RefPtr`.
- `nsDocumentViewer::LoadComplete` (layout/base/nsDocumentViewer.cpp:857) keeps a raw `innerWindow` while `load` is dispatched and uses it afterwards. The event's target chain keeps it alive, and no cycle collection can run in between. Hardening: `RefPtr`.
- `AutoSetThrowOnDynamicMarkupInsertionCounter` (dom/base/Document.h:6293) has a raw `Document*`, as `IgnoreOpensDuringUnload` had before 2025363. Its callers hold the document.
- `EventListenerManager::GetTypedEventHandler` returns a pointer into a `JSEventHandler` that it doesn't pin. All callers read it at once.
- `ParticularProcessPriorityManager` (dom/ipc/ProcessPriorityManager.cpp:571): the profiler's state callback reads `mContentParent` off the main thread if the profiler is controlled by signals.
- Known and still open: `Navigation::CleanUp` dereferences an empty `Maybe` after a `then` getter (third audit, finding 3).
- Not security: `image::SourceBuffer::AdoptData` ignores `mStatus`; `HTMLFormElement::RemoveElementFromTableInternal` doesn't change the expando generation when a list shrinks to one element; `HTMLSelectElement::GetListBoxOptionFromEvent` doesn't check that the option belongs to the select (at most a null dereference).

## Not covered

- No ASan run: neither `ffasan.ready` nor `ffdbg-new.ready` existed at the last check.
- The interleavings of popover, dialog, close watcher and fullscreen were examined by reading only, not in the browser.
- The scan for raw pointers over script covered dom/, docshell/, layout/{forms,base,xul,printing,inspector}, editor/ and parts of toolkit/ and extensions/spellcheck, not layout/generic or accessible/.
- Interest invokers aren't implemented in this tree.
- After an extension popup closes, only panels, notification bars and tab dialogs were looked at, and only mouse clicks plus Enter.

## Bugs of the group

"Moot" means that the code of the fix, or the state it repaired, no longer exists.

| Bug | What it was | Result |
| --- | --- | --- |
| 1940116 | clicks land on a prompt that an extension popup had covered | variant: see 1 and 2 |
| 2014136 | test only; `showPopover()` during show left a stale `PopoverData*` in `Document::HidePopover` (fix 32913825c6bb) | complete, no variants found (by reading) |
| 2014549 | test only; `requestClose()` on a dialog (fix d019676b9c39) | complete, no variants found (by reading) |
| 2014551 | test only; the layout flush inside the text directive finder freed it (fix 08a5a0de9477) | complete, no variants found |
| 2014596 | manual slot assignment moved between shadow roots | complete, no variants found |
| 2024417 | `ClientSource::Focus` used the window after focus events | complete, no variants found |
| 2024433 | no attribute notification in `BlastSubtreeToPieces` | complete, no variants found; moot (read the diff and the bug) |
| 2024436 | the adoption rollback moved unregistered observers back | complete, no variants found; moot (read the diff and the bug) |
| 2024437 | `mFirstLegend` stayed changed after a failed insert | complete, no variants found; all overrides of InsertChildBefore and BindToTree checked |
| 2024442 | nursery wrappers leaked if wrapping failed | complete, no variants found |
| 2024453 | `BlastSubtreeToPieces` removed nodes without notification | complete, no variants found; moot (read the diff and the bug) |
| 2024472 | a reserved slot wasn't copied when a reflector was replaced | complete, no variants found; moot (read the diff and the bug) |
| 2024650 | `MaybeSubmit` ran script that could free the document | complete, no variants found |
| 2024653 | `UnloadObject` and setting an unchanged attribute ran script | complete, no variants found |
| 2024654 | `InvalidateStyleAndLayoutOnSubtree` used the wrong shadow root or document | complete, no variants found |
| 2024655 | reflector updating after a failed transplant (two commits) | complete, no variants found; moot (read the diffs and the bug) |
| 2024656 | `TextControlElement::ShowSelection` used a destroyed PresShell | complete, no variants found |
| 2025346 | `RemoteObjectProxy` half-created after a failure | complete, no variants found |
| 2025348 | the constructors of nsScreen and ScreenOrientation exposed the object too early | complete, no variants found; other constructors scanned with a script |
| 2025357 | LCP marker state read off the main thread by the profiler | complete; one weak lead (process priority manager) |
| 2025363 | `IgnoreOpensDuringUnload` had a raw document | complete; one weak lead (the sibling guard) |
| 2025364 | navigation interrupted `ClientNavigateOpChild` during its construction | complete, no variants found |
| 2025370 | `GetTypedEventHandler` didn't pin the handler in the error case | complete; one weak lead (the returned pointer) |
| 2025402 | `HTMLSelectElement` used a stale list frame, `ScriptElement` reacted to changes in other trees | complete, no variants found |
| 2025407 | `HTMLAllCollection::GetSupportedNames` kept names without owning them | complete, no variants found |
| 2025899 | toggle events of popovers ran script over stale state | complete, no variants found (by reading) |
| 2026292 | the colour input's frame was used after the accessibility service started | complete, no variants found |
| 2027268 | `normalize()` removed a node of another type after a mutation | complete, no variants found; the root cause (`nsContentSink::BeginUpdate`) is gone |
| 2028524 | `OnLinkClick` used the document after the navigate event | complete, no variants found |
| 2029450 | `nsFrameLoaderOwner` unblocked onload on the wrong document | complete, no variants found |
| 2029690 | pending fullscreen requests were handled while the list changed | complete, no variants found (by reading) |
| 2030123 | `ClientNavigateOpChild` went on after it lost IPC | complete, no variants found |
| 2030477 | (named in the prompt, not in the group's list) test for 2015179, `SourceBuffer` (fix 7c12570b0e11; f04b41d20eb2 of bug 2017477 came after it) | complete, no variants found |
