# layout-editor-style

22 commits, 17 bugs (landed 2026-01-23 to 2026-03-06). No security finding. All 17 fixes are in the tree and none was backed out. Nothing was run on macOS. Line numbers are for `/home/at/tmp/secaudit8-src`; "upstream" is `origin/main` 266a68711712.

## Findings

None.

## Weak leads

Not reproduced; each needs something that I couldn't show a page can do. All are upstream too.

- `PointerEventHandler::DispatchPointerFromMouseOrTouch` (dom/events/PointerEventHandler.cpp), loop over the touches: passes the raw `aEventTargetFrame` to `PresShell::HandleEvent` for the second and later touches, after script ran for the first. The frame is the root frame of the process's root PresShell, so this needs a nested event loop that destroys the window, plus a second touch whose target was adopted into another live document. The frame is poisoned then, so a crash. I ran two simpler variants (`touch.py`: first touch removes the iframe; second touch inside it, and outside it), and neither crashes: `TouchManager::EvictTouches` or the living root frame prevents it. Fix: `AutoWeakFrame`, stop when it is dead.
- macOS, `IMEInputHandler::ShowTextSubstitutionPanel` (widget/cocoa/TextInputHandler.mm): the completion block captures the raw C++ `this`, and `OnDestroyWidget` doesn't dismiss the panel. Needs a window that is destroyed without an IME blur before. Fix: capture `RefPtr{this}`, or dismiss the panel in `OnDestroyWidget`.
- `nsFrameLoader::Show` (dom/base/nsFrameLoader.cpp:974): uses the raw `aFrame` in `EnsureEmbeddingPresShell` after `MaybeCreateDocShell()`, which can run script, as bug 2007774 says. The `mDestroyCalled` check there covers a removed iframe, not one that only lost its frame (`display: none`, then a flush), for example an iframe with `loading=lazy`, whose docshell is first created here. But the only script that I found at that point is browser code (`content-document-global-created`, `webnavigation-create`: DevTools, WebDriver), not pages or content scripts. Fix: `AutoWeakFrame` in `Show`.
- Linux, `NativeMessagingPortal::OnProxyReady` (toolkit/components/extensions/NativeMessagingPortal.cpp): the destructor cancels the request, but the callback still writes to `self->mProxy` when it was cancelled. Only if the browser shuts down before D-Bus has answered and GLib's loop still runs. `GeoclueLocationProvider` and `nsAppShell` check for the cancellation first; do the same.
- Linux, `nsColorPicker` (widget/gtk/nsColorPicker.cpp) `OpenNative` uses `mParentWidget` without a null check. Not traced to a page.

## Ordinary bugs

All upstream too.

- Reproduced, sibling of 2019341: `nsDateTimeControlFrame` (layout/forms/nsDateTimeControlFrame.cpp, `Reflow` and `IntrinsicISize`) takes `mFrames.FirstChild()` for the input area. In the top layer the first child is the placeholder of `::backdrop`, so `<input type=date popover>` is an empty box 13 pixels wide (`date.html`, `shot.py`), and a debug build asserts "There should be no more than 1 frames". The same with fullscreen (the assertion). No memory problem. Fix: skip placeholder frames when looking for the input area.
- Reproduced, sibling of 2017512, also found by dom-core: after `document.adoptedStyleSheets[0] = <sheet that isn't constructed>` throws, the C++ list has lost an entry that the JS list still has, and the next `pop()` crashes the page's own tab, because `OnDeleteAdoptedStyleSheets` (dom/base/DocumentOrShadowRoot.cpp:173) calls `ElementAt` out of range (checked, so a safe crash; `adopted.html`, `page.py`). The cause is `SetIndexedValue` in dom/bindings/Codegen.py, which calls `OnDeleteItem` before the new value is known to be good. Adopters and style sets follow the C++ list, so they stay right. In other orders the lists can end up with different contents, and then `ClearAdoptedStyleSheets` could loop forever (not run). Fix: on failure, set the old value again; and return if `aIndex >= Length()`, which the sixth audit already suggested for another path.
- Not run: `nsHTMLFramesetFrame::MouseDrag` (layout/generic/nsFrameSetFrame.cpp): if the page changes the number of columns or rows while the user drags a border, `GenerateRowCol` uses the new specs with the old sizes. Checked index, so a safe crash of the tab.
- Not run: `nsWindow::ExportHandle` (widget/gtk/nsWindow.cpp) rejects when `gdk_wayland_window_export_handle` or the toplevel is missing, but doesn't return, and calls through null.
- Not run: `DBusMenuBar` (widget/gtk/NativeMenuGtk.cpp) never disconnects `NameOwnerChangedCallback`, which has the raw `this`; harmless as long as nobody else holds the proxy.

## Bugs of the group

| Bug | What | Result |
|---|---|---|
| 1517945 | crashtest for endless reflow of an SVG image in a marquee | not security; only the test and the bug text read |
| 2012791 | overflow in `AudioData::CopyTo` | complete, no variants found: read `CopyTo`; a script listed the `CheckedInt::value()` calls without `isValid()` in dom, gfx, image, layout, widget, js, netwerk and others. `value()` has a release assertion in this tree, so what is left could only crash safely |
| 2013351 | empty `@scope` and `:has()`: index into an empty list | complete, no variants found: all `slice()[0]` in the invalidation code read, and how dependencies are built; only a dependency of kind Scope can have an empty list, and none of these reads one |
| 2014804 | assertion in PointerEventHandler | complete; see weak lead 1 |
| 2014916 | null worker in `FontFaceSetWorkerImpl::GetFontVisibilityProvider` | complete, no variants found |
| 2015203 | offset of a line break in the editor | complete, no variants found: no other user of the deprecated offset |
| 2015210 | nested declarations parsed in the wrong environment | complete, callers read; only a safe crash (`MOZ_CRASH`) |
| 2015212 | caret after a node that isn't editable | no variants looked for; read only the diff, a logic error behind a debug assertion |
| 2015216 | `EditorDOMPointBase`: child set although it must not be | no variants looked for; read only the diff |
| 2015219 | transform of an SVG view | complete, no variants found: the crash was near null, and the view's objects aren't exposed to script, so replacing the view frees nothing that is in use |
| 2016614 | frame loader without a working docshell | complete; callers of `MaybeCreateDocShell` read; see weak lead 3 |
| 2017002 | macOS: `SharingServiceDelegate` freed too early | complete, no variants found in the Cocoa files listed below; see weak lead 2 |
| 2017512 | adopted style sheets out of step | complete for memory safety; ordinary bug 2 |
| 2017666 | macOS: native windows get the wrong private browsing flag | complete, both callers read |
| 2018253 | GTK: `nsWindow` from a widget after it was destroyed (4 commits) | complete, no variants found in the files listed below |
| 2018400 | clone of a style sheet loses origin-clean | complete, no variants found: every path that copies, shares, caches, coalesces or adopts a sheet read, with the fork's 86bb230212d1 and 966d9c6e6e43 |
| 2019341 | frameset borders and the placeholder of `::backdrop` | complete; ordinary bug 1 |

## What was read or run beyond that

- GTK callbacks: nsWindow, nsFilePicker, nsColorPicker, nsApplicationChooser, NativeMenuGtk, drag source, IM context proxy, nsLookAndFeel, nsAppShell, activation tokens in WidgetUtilsGtk, AsyncDBus, file transfer and native messaging portals, portal location provider, WaylandSurface timers, MPRIS, alerts; GeoclueLocationProvider by a search of its callbacks.
- Cocoa: nsMacSharingService, nsFilePicker, nsColorPicker, fullscreen transition, gesture recognizers, substitution panel.
- `backdrop.html`: 1,178 combinations of element, input type and `display` in the top layer with random changes, in the optimized build and in the debug build of the seventh audit; `fs.html`: fullscreen of special elements (34 runs). No crash; of the assertions, only the one about the date input belongs to this.
- Fork commits, diffs read, nothing wrong found: 7556149f08e3, bedca5078848, e4524ed670ca, db3904396abf, 44c0b5eeed51, 2f2acf8349d9, 49b769190525, 0fa4b30bb697, 3c654880d685, 01357579d916, bc8a4d6ef5b6, 49649695db6c, ffaeadb8fa61, 450217b692fd, b89d49e818f0, 527a5f9d99c4, 69c7caffd4ec, e6f300a8ab16, 424005a0a3e1, 7e18027ede99, 3796e7c72221, e5fc1f096cfc, e183dbe0274c, a83f622425f3, da85d35b8a69, 706dd89553fc, 7d416bf50a47.

## Not done

- Fork commits on tables, grid, `:has()` and the incremental cascade data (c87cfab412cc, ae071657634d, 9f7f9bfb1687, cba788c218e8, c2751c05d7b7, 2a242356e50e, 1fbbdf6920a1, b7066f40c667) not read; 662288ee2d5f only searched for unsafe code.
- nsCocoaWindow beyond the parts above, nsPrintDialogGTK, the bodies of IMContextWrapper.
- The builds of this audit with ASan and assertions weren't there, so the debug runs used the older tree, and nothing relevant ran with ASan.

## Scripts

In `/home/at/tmp/secaudit8/work/layout-editor-style/`: `python3 page.py BINARY FILE.html [SECONDS]` loads a page and prints its title once it starts with "done", or the crash, and the assertions; `python3 shot.py BINARY FILE.html OUT.png`; `python3 touch.py BINARY [touchmove|touchcancel|touchend]`; `python3 ci.py DIR...` lists unchecked `CheckedInt::value()` calls.
