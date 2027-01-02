# platform-os-mobile

Line numbers are for `/home/at/tmp/secaudit4-src`. Upstream base = e98bc733c15b.

## 1. Linux: a web content process can read the Firefox profile when `~/.config` is a symlink, or when the profile isn't in `~/.config/mozilla`

- Rating: CONFIRMED (reproduced in the opt browser on Linux).
- Severity guess: moderate. [CP], Linux only, and only for some setups; but there it gives cookies, logins.json + key4.db and history to any compromised web process.
- Original fixes: bug 2040177 (6bd940d2c486: FORCE_DENY was dropped for one of two paths) and bug 2040477 (6ae73931343c: permissions accumulated along `/lib/../../home/...`).
- Variant: `security/sandbox/linux/broker/SandboxBroker.cpp` `SandboxBroker::SymlinkPermissions` (630-655), called from `ThreadMain` (797); and `SandboxBrokerPolicyFactory.cpp` `InitContentPolicy` (~626-660).

      nsCString path = ReverseSymlinks(aPath);
      ...
      int perms = 0;
      char* result = SandboxBroker::SymlinkPath(mPolicy.get(), path.get(), nullptr, &perms);
      ...
        return perms;

  and in the policy factory:

      policy->AddTree(rdonly, "~/.config");              // paraphrased
      policy->AddFutureDir(deny, "~/.config/mozilla");   // paraphrased: spelled by the unresolved path

- Path (symlink case, e.g. `~/.config -> /data/config`):
  1. The child does `readlink("~/.config")`: allowed, `~/.config` has a read-only rule. The broker records `mSymlinkMap["/data/config"] = "~/.config"`.
  2. The child opens `/data/config/mozilla/firefox/<profile>/cookies.sqlite`. `mPolicy->Lookup` of that path gives 0 (no rule names it), so `ThreadMain` calls `SymlinkPermissions`.
  3. `ReverseSymlinks` gives `~/.config/mozilla/firefox/<profile>/cookies.sqlite`, which has FORCE_DENY; but nothing looks that path up. `SymlinkPath` looks up only each component that *is* a symlink (`~/.config`: read) and the final resolved path (0) and ORs them: read.
  4. The file is opened and its descriptor is sent to the child.
- Second part, same root: the deny rule names only `~/.config/mozilla` (or `$XDG_CONFIG_HOME/mozilla`), not the profile that is in use. A profile in another tree that content may read (`~/.local/share/...`, another directory of `~/.config`) is readable without any symlink. Web-app managers keep Firefox profiles there (Linux Mint's webapp-manager uses `~/.local/share/ice/firefox/`: this path is from memory, not verified). The default, `~/.config/mozilla/firefox`, is the only place that is covered.
- Reproducer: `timeout 60 python3 /home/at/tmp/secaudit5/work/platform-os-mobile/broker/d1.py` (makes a scratch home, port 30420; a script in the web process stands for a compromised one). Result: through the link: denied; canonical path before reading the link: denied; after reading the link's target: "SECRET COOKIES"; `~/.local/share/ice/prof/key4.db`: "SECRET KEY4" at once.
- Refutation tried: `SandboxInfo`/headless/`security.sandbox.content.level` are at their defaults; the `/data/config` directory isn't otherwise allowed (denied before the readlink); bug 2040477's fix resets the accumulated permissions only on "..", which this path doesn't have.
- Upstream: the three broker files are identical at e98bc733c15b, so upstream has it too.
- Minimal fix: in `SymlinkPermissions`, look up the reversed `path` too and return 0/deny when it has FORCE_DENY. In `InitContentPolicy`, also add a deny rule for `NS_APP_USER_PROFILE_50_DIR` and for the `realpath()` of each denied directory, before the read-only rules for the profile's `chrome` and `extensions`, which are more specific and stay.

## 2. Android: reader view's sanitizer allows everything, so an article can take the reader page to another site's address

- Rating: CONFIRMED (the extension's own code reproduced in desktop Firefox; the Kotlin half, which sets the address bar, by reading).
- Severity guess: moderate to low. [WEB], but the user has to open reader view on the attacker's page, and the attacker needs an open redirect on the site to imitate; [CP] doesn't need the redirect. Then the address bar shows `https://bank.example/...` over the attacker's text.
- Original fix: bug 1903144 (375eba02d841, sec-moderate): `document.body.outerHTML = ...` became `setHTML()` with an allow list of attributes.
- The fix doesn't do what it says, `mobile/android/android-components/components/feature/readerview/src/main/assets/extensions/readerview/readerview.js`, `ReaderView.show` (65-94):

      const sanitizer = new Sanitizer({
        allowAttributes: {
          class: ["*"],
          ...
      document.body.setHTML(this.createHtmlBody(article), { sanitizer });

  `allowAttributes` was a member of an old draft. Today's `SanitizerConfig` (`dom/webidl/Sanitizer.webidl`) has `attributes`, and WebIDL ignores unknown members, so this is `new Sanitizer({})`. Its `.get()` returned `{"comments":true,"javascriptURLs":true,"removeAttributes":[],"removeElements":[]}`: no element and no attribute is removed. `setHTML` then still removes scripts, frames and event handlers, but `<meta http-equiv=refresh>`, `<style>`, `<area href>`, `crossorigin` and the rest stay. That is less than the default of `setHTML(html)` without options would remove.
- Path:
  1. An article contains `<meta http-equiv="refresh" content="1;url=readerview.html?url=<address>&id=z&colorScheme=light">`. Readability doesn't remove `meta`, and makes only the URLs of links and media absolute. So that the page itself isn't refreshed, the attacker makes the element with `createElementNS(<SVG namespace>, "meta")`: it does nothing there, but `XMLSerializer` -> `JSDOMParser` -> `setHTML` make a real `meta` of it.
  2. In the reader page the relative URL resolves against `moz-extension://<uuid>/`, so the attacker doesn't need the UUID. The page's principal may load it, which a web page may not.
  3. The new reader page reports `activeUrl: articleUrl` to the app. `ActiveReaderViewContentMessageHandler` accepts it, since it does come from a reader page (so the fork's 482740bb0dfb doesn't help), and `ReaderViewMiddleware` makes it the tab's address: the first load cleared `activeUrl` (`ClearReaderActiveUrlAction`) but kept `baseUrl`, so the second goes the same way as the first.
  4. `fetchDocument(articleUrl)` follows redirects and never looks at `xhr.responseURL`. With `https://bank.example/redirect?to=https://evil.example/a`, the attacker's article is shown under bank.example's address. A compromised process can instead plant the text with the content script's message "addSerializedDoc" and an id of its choice.
- Reproducer: `timeout 115 python3 /home/at/tmp/secaudit5/work/platform-os-mobile/reader/r1.py` (ports 30420, 30421; `ext/` is a copy of the extension in which only the native port is replaced by a stub). In both cases, "refresh" and "prepared" (the way over `XMLSerializer` and `JSDOMParser` that the app uses), the tab ends at `readerview.html?url=http://127.0.0.1:30421/redir?...` with the text of `localhost`'s `evil2.html`.
- Refutation tried: the extension's CSP (`script-src 'self'`) stops scripts, so this isn't code execution in the extension; and without a redirect or a compromised process the second page shows the real article of the other site.
- Upstream: the sanitizer and `fetchDocument` are the same at e98bc733c15b.
- Minimal fix: write the list with the current names (`elements` with per-element `attributes`, plus global `attributes`), or start with `setHTML(html)`'s default and allow `img`, `audio`, `video` and `source`. Reject in `fetchDocument` when `new URL(xhr.responseURL).origin` isn't the origin of `url`. A test should compare `sanitizer.get()` with what is meant.

## 3. Android: the address bar shows the user's search terms instead of the address after a page has replaced the search results

- Rating: CONFIRMED (the Gecko half reproduced in desktop Firefox; the Kotlin half by reading; not run on Android).
- Severity guess: low to moderate. [WEB]: a fake results page (or any page) with no address in the toolbar, only the words that the user has just typed.
- Original fix: bug 2046858 (13da61f67953): the toolbar hid the part of the address that matters.
- Variant: `mobile/android/fenix/app/src/main/java/org/mozilla/fenix/components/toolbar/BrowserToolbarMiddleware.kt`, `updateCurrentPageOrigin` (1121-1160):

      } else if (searchTerms.isNotBlank()) {
          searchTerms
      } else {
          UrlStringUtils.toDisplayUrl(originalUrl)

  Nothing checks that the tab still shows the search engine's results. The terms are cleared only by `EngineObserver` (back, forward, history, `loadData`, a `loadUrl` that isn't a search, and `onLoadRequest` when `triggeredByWebContent`, which is `request.hasUserGesture` in `GeckoEngineSession`) and by `ContentStateReducer` for `UpdateUrlAction` when `action.hasUserGesture`. A navigation that no gesture started keeps them, also to another site.
- Path a, opener (no race): evil.example opens a tab with `window.open`. The user types a search in that tab; `FenixBrowserUseCases` -> `SearchUseCases.DefaultSearchUseCase` loads it in the same tab and dispatches `UpdateSearchTermsAction`. A load from the address bar keeps the opener unless the results page sends a COOP header that cuts it. Later the opener runs `w.location = "https://evil.example/results"` without a gesture -> `onLocationChange(url, hasUserGesture = false)` -> the toolbar keeps the search terms.
- Path b, no opener: the user searches from a tab that shows evil.example. Its `beforeunload` handler sets a timer that navigates to its own `/results`; this cancels the search, and the terms stay.
- Path c, no attack on the search itself: an HTTP or script redirect from the results page to another site keeps the terms too.
- Reproducer (Gecko half): `timeout 60 python3 /home/at/tmp/secaudit5/work/platform-os-mobile/terms/t1.py` (path b) and `t2.py` (path a); ports 30420, 30422. In both the tab ends on the attacker's page and every location change comes with `hasValidTransientUserGestureActivation == false`, the value that `GeckoViewNavigation.sys.mjs` passes on as `hasUserGesture`.
- Refutation tried: looked for a setting or a comparison with the search engine's URL in `updateCurrentPageOrigin` and in the reducer: none. The site information panel does show the true host, and a tap within the last seconds in the page clears the terms.
- Upstream: `BrowserToolbarMiddleware.kt`, `ContentStateReducer.kt`, `EngineObserver.kt` and `GeckoViewNavigation.sys.mjs` are identical at e98bc733c15b.
- Minimal fix: in `ContentStateReducer`, on `UpdateUrlAction`, keep `searchTerms` only when the new URL is a results page of the search engine for these terms (at least: the host of the search URL that was loaded); clear them otherwise.

## 4. Windows: an image dragged to the desktop, and responses saved from DevTools, don't get a Zone.Identifier

- Rating: CONFIRMED (every link read; not run, Windows).
- Severity guess: low. [WEB] + a drag or a DevTools action gives an unmarked file; [CP] + a drag gives an unmarked `.exe`.
- Original fix: bug 1880253 (b568b2774bc7, 42a00f79727b, 6c90a9d9c1f2): `WinUtils::MaybeWriteFileZoneIdSync` is now also called for "Save Page As" (`nsWebBrowserPersist::MakeOutputStreamFromFile`).
- Variant a, `widget/windows/nsDataObj.cpp`: `nsDataObj::DropTempFile` (CF_HDROP: writes the image to a temporary file that Explorer then moves) and `GetFileDescriptor_IStreamA/W` + `GetFileContents_IStream` (virtual file) never write or announce a zone. The same file already announces a second `:Zone.Identifier` file for dragged `.url` shortcuts, so the omission is only for contents from the network. GTK and macOS go through `nsWebBrowserPersist` and are covered.
  - [WEB]: `DragDataProducer::GetImageData` forces the extension to fit the image type, so an SVG is the worst case.
  - [CP]: the child supplies `kFilePromiseDestFilename`, `kFilePromiseURLMime` and the contents' URL. The parent's `GetDownloadDetails` calls `ValidateFilename` with `VALIDATE_SANITIZE_ONLY`, so `invoice.exe` or `invoice.hta` passes, and it lands without the mark that would make SmartScreen ask.
- Variant b, `devtools/shared/DevToolsUtils.js` `exports.saveAs`: `IOUtils.write` with no zone. Netmonitor's `RequestListContextMenu.saveResponseAs` uses it for a response of any type with the name taken from the URL; the debugger's "Download file" uses it too.
- Refutation tried: looked for a later mark (`nsClipboard`, `nsDragService`, `nsTransferable`; no caller of `MaybeWriteFileZoneId*` or `maybeWriteDownloadOriginInformation` reaches either path).
- Upstream: both files are identical at e98bc733c15b.
- Minimal fix: call `MaybeWriteFileZoneIdSync` on the temporary file in `DropTempFile` (a move inside NTFS keeps the stream) and announce the second `:Zone.Identifier` descriptor for the IStream file promise as for shortcuts; call `gDownloadPlatform.maybeWriteDownloadOriginInformation` when `saveAs` stores response data.

## 5. Android: web prompts aren't dismissed when the tab navigates to another site or another tab is selected (inverted condition)

- Rating: CONFIRMED (every link read; not run, Android).
- Severity guess: low (spoof). [WEB]: an attacker's "Sign in" or other prompt can stay over another site's page.
- Original fix: bug 1842361 (e90ea19c49fc: the download dialog stayed over other origins; sec-low).
- Variant: `mobile/android/android-components/components/feature/prompts/src/main/java/mozilla/components/feature/prompts/PromptFeature.kt`, `PromptFeature.start()` (546-582), and the same test in the choice dialog code (~517) and `maybeDismissPreviousDialog` (~1372):

      consume = {
          if (prompt?.isStateSaved == true) {
              prompt.dismiss()
          }
      },
      ...
      // Let's make sure we do not leave anything behind.
      activePromptsToDismiss.forEach { fragment ->
          if (fragment.isStateSaved) {
              fragment.dismiss()
          }
      }

  AndroidX `Fragment.isStateSaved()` is true only after the host has saved its state (app in the background). In the foreground it is false, so `dismiss()` never runs; when it is true, `dismiss()` would throw, because it commits without allowing state loss. `AppLinksFeature` and `SitePermissionsFeature.cannotShowPrompt()` use the same property in the right sense. Upstream's 4a273cd5cefd (bug 1759003, 2025-02-19, "Speculative fix for CFR crash") replaced an unconditional `dismiss()` and `isAdded`. The unit tests mock `isStateSaved` = true for "attached", so they pass.
- Path: a page opens a prompt that doesn't block its navigation (HTTP authentication from a subresource, select, date or colour picker), or its window is navigated by an opener, and the tab goes to another host (or another tab gets selected) -> `ifAnyChanged(selectedTabId, host)` -> `consumeAllSessionPrompts` removes the request from the store -> `consume` doesn't dismiss -> the dialog stays. `handlePromptScope` later dismisses only the login, credit card, address and choice kinds. A dismissal by Gecko (`PromptInstanceDismissDelegate` -> `ConsumePromptRequestAction`) changes only the store too.
- Refutation tried: a tap on the stale dialog does nothing (`consumePromptFrom` finds no request), so what the user types isn't sent; and Gecko's texts usually name the origin. That leaves a spoof.
- Upstream: `PromptFeature.kt` is identical at e98bc733c15b.
- Minimal fix: test `isAdded` and call `dismissAllowingStateLoss()` in the four places; let the tests mock `isAdded`.

## 6. Android: web prompts of a private tab stay above the private browsing lock screen

- Rating: CONFIRMED (every link read; not run, Android).
- Severity guess: low. Somebody who holds the phone sees the origin and text of a private page without unlocking.
- Original fix: bug 2039255 (d00f9a5aa98f, 9728d702111d, e1ff590dd8fa): `ContextMenuFeature` and `SitePermissionsFeature` got `shouldHide` and remove their dialog in `stop()` when `isPrivateScreenLocked && mode.isPrivate`.
- Variant: `PromptFeature`, which `fenix/app/src/main/java/org/mozilla/fenix/browser/BaseBrowserFragment.kt` (~1085) creates with the same `fragmentManager = parentFragmentManager` but without such a check. `PromptFeature.stop()` (592-599) only cancels its scopes and calls `dismissSelectPrompts()`.
- Path: private tab shows alert/confirm/prompt/authentication/select dialog -> the user leaves the app -> `PrivateBrowsingLockFeature.onStop` locks -> on return `observePrivateModeLock` navigates to `UnlockPrivateTabsFragment`; that replaces the browser fragment inside the same fragment manager, and the dialog fragment, which was added beside it, stays on top.
- Refutation tried: `start()` would look for the old dialog, but only re-attaches it; its dismissal code has the bug of finding 5. Dialogs that are navigation destinations (share, menu, trust panel) are popped by the navigation controller; the download dialogs go with the browser fragment's view; `AppLinksFeature.start()` removes its old dialog.
- Upstream: identical at e98bc733c15b.
- Minimal fix: give `PromptFeature` the same `shouldHide` parameter and, in `stop()`, remove the active dialog when it returns true.

## 7. Android: buttons beside the ones that got a delay still act at once

- Rating: CONFIRMED (every link read; not run, Android).
- Severity guess: low. [WEB] + a double tap that the page provokes (a game, "tap twice").
- Original fixes: bug 2049034 (5bf9b39dde43: `PromptAbuserDetector`, 500 ms, in the download dialog), bug 1978587, bug 2040834, bug 2047608 (obscured touches).
- Variant a, `fenix/app/src/main/java/org/mozilla/fenix/browser/applinks/AppLinksPromptFragment.kt` (156-158):

      onConfirm = { isChecked ->
          onConfirmRedirect(isChecked)

  "Open in another app" has no delay. The dialog that it replaced, `SimpleRedirectDialogFragment`, ignores the positive button for 500 ms (`MAX_SUCCESSIVE_DIALOG_MILLIS_LIMIT`); the new one came with 1817ab5370d2 (bug 2019664, 2026-03-18) without it, although `AppLinksFeature` still has the constant. So this is a regression of an existing protection. A page can navigate to an `intent:` or custom scheme URL between two taps, and the second tap opens an external app with the page's data. It also extends `BottomSheetDialogFragment`, not `NoObscuredTouchesDialogFragment`.
- Variant b, the "already downloaded" dialog in `fenix/.../browser/BaseBrowserFragment.kt` (~840-880):

      .setPositiveButton(
          downloadsR.string.mozac_feature_downloads_open_existing_file
      ) { dialog, _ ->
          openFileAction.value.invoke()

  It is shown in place of the fixed dialog when the file exists, so a page that offers the same download twice gets to choose which dialog comes up. "Open existing file" hands the file to another app (an APK goes to the package installer, which asks again) and "Download again" downloads, both at once. The same code is in `fenix/.../addons/AddonPopupBaseFragment.kt` (~199, ~435).
- Smaller: `RenameAndChangeLocationDialogFragment` got the delay but not the filter for obscured touches; `SimpleDownloadDialogFragment` (Focus uses it) and the folder upload confirmation in `PromptFeature` have no delay.
- Refutation tried: looked for a delay in the callers (`AppLinksFeature.handleRedirect...`, `DownloadsFeature`): none. Already have a delay: site permissions, notification permission dialog, add-on permissions dialog (1 s).
- Upstream: identical at e98bc733c15b.
- Minimal fix: use `PromptAbuserDetector` for the confirm button in `AppLinksPromptFragment` and for both buttons of the "already downloaded" dialog, restarted when the dialog becomes visible as `RenameAndChangeLocationDialogFragment` does.

## 8. Android: the real domain of a long host is cut off in custom tabs (blob: pages) and in the site information panel (pages without a title)

- Rating: CONFIRMED (every link read; not run, Android).
- Severity guess: low, like the original (sec-low). [WEB].
- Original fix: bug 2046858 (13da61f67953): the toolbar sometimes showed the start of a long host instead of its registrable domain.
- Variant a, `fenix/app/src/main/java/org/mozilla/fenix/components/toolbar/CustomTabBrowserToolbarMiddleware.kt`, `getHostFromUrl` (543-548):

      val url = customTab?.content?.url
      val host = url?.toUri()?.host
      return when {
          host.isNullOrEmpty() -> url

  For `blob:https://www.bank.com-login-....evil.example/<uuid>`, Android's `Uri.host` is null, so the plain string is returned, without `applyRegistrableDomainSpan`. `getRegistrableDomainIndexRange()` is then null, `HighlightedDomainUrl` scrolls to 0, and the user sees `blob:https://www.bank.com-login-...`. The normal toolbar calls `applyRegistrableDomainSpan` on the whole URL, which handles `blob:` (bug 1969937). A page can navigate its own tab to a blob: URL that it made.
- Variant b, `fenix/app/src/main/java/org/mozilla/fenix/settings/trustpanel/ui/ProtectionPanelHeader.kt`, `ProtectionPanelHeader` (99-107), and the same code in `fenix/.../components/menu/compose/header/SubmenuHeader.kt` (70-74), which heads the certificate details:

      text = websiteInfoState.websiteTitle.ifEmpty { websiteInfoState.websiteUrl.tryGetHostFromUrl() },
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,

  When the page has no title, the host takes the title's place: one line, cut at the end. The second line, which wraps and so shows the whole host, exists only if there is a title. So a page without `<title>` hides its registrable domain in the panel that people open to check the site.
- Refutation tried: `ContentStateReducer` clears the title when the URL changes and `onTitleChange` maps null to "", so an untitled page does give an empty title. In the app link prompt, the permission prompts and the PWA toolbar the host wraps or is handled.
- Upstream: all three files are identical at e98bc733c15b.
- Minimal fix: a) apply the span to `url` before returning it when the host is empty; b) `TextOverflow.StartEllipsis`, or no `maxLines`, when the text is the host.

## Weak leads

- Linux broker: a dead child's broker descriptor, passed on to another process, could read `/proc/<recycled pid>/{maps,stat,smaps,status,statm}`. [CP]
- Windows `NamedPipeService::RemoveRetiredObjects` closes the handle and frees the OVERLAPPED and buffers without `CancelIoEx` and a wait (only for SOCKS over a named pipe); the names of its events are fixed and global.
- Windows `WinRegistry::Key::GetValueAsString(Span)`: a 1-byte REG_SZ wraps `size / 2 - 1` (ends in a release assert); `GfxInfo.cpp` `GetKeyValue`, REG_MULTI_SZ: `wCharValue[strLen - 1]` with `strLen` 0. Both need write access to the registry.
- Windows `nsDataObj::DropTempFile`, `GetFileDescriptor_IStreamA`: `NS_CopyUnicodeToNative` does a best-fit conversion on names that were already validated (bug 2051895 changed other places).
- Windows: the zone is computed from the first URL, not from the last one after redirects.
- macOS crash helper: `AllImagesInfo` in process_reader has two `bool` fields that are read from the crashed process with `assume_init`; `process-backend/src/remote/backend.rs` `buf[0..bytes.len()].copy_from_slice(bytes)` can panic, and reads have no timeout.
- PDF: the check of the sandbox flags is only in the child (`PdfJsParent._saveURL` doesn't look at them). [CP]
- `XPIDatabase.verifySignatures`: an exception other than the one now handled still ends the loop and skips `saveChanges()`. Local file.
- Backup: `EnableEncryption`, `DisableEncryption` and `EnableScheduledBackups` act without a question in the parent. [PA]
- Android: site permission prompts and the app link prompt aren't dismissed on navigation or tab switch either; both name the site that asked, and a tap on a stale permission prompt finds no request. The dismissal for the app link prompt (bug 1979576) landed and was reverted (8688a5602fde).
- Android `NativeNotificationBridge.kt` (78): a web notification's origin is `setSubText(host)`, which the system cuts at the end for a long host.
- Android `SitePermissionsDialogFragment` doesn't restart its delay in `onResume` as the download dialog does; only `ExternalAppBrowserActivity` forwards `onEnterAnimationComplete`, not `HomeActivity`.
- Android: the MediaDrm `setOriginID` value comes from the content process unchecked; the counter of `IMediaManager.endRequest` is shared by all clients. [CP]
- Android `NotificationDismissedReceiver` is registered as RECEIVER_EXPORTED: another app can trigger the recording reminder's logic.
- Focus `BrowserFragment.kt` (782): "Open" in the download snackbar acts at once.

## Every bug in the group

"Diff + siblings" = read the diff, the changed functions in the tree and the places that do the same thing. Nothing was run on Windows, macOS or Android.

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 1842361 | Android download dialog stays over another origin | variant: see 5 | diff + siblings |
| 1874712 | search keyword for Ecosia | not security | subject only |
| 1880253 | Windows: "Save Page As" gives no Zone.Identifier | variant: see 4 | diff + siblings |
| 1903144 | Android reader view inserts article HTML unsanitized | fix has no effect on elements and attributes: see 2 | reproduced on desktop |
| 1978587 | Android: permission dialog's delay runs during the opening animation | variant: see 7 | diff + siblings |
| 2021757 | updater: log file made as a temporary file and renamed; logs to the macOS system log | complete, no variants found | diff and the changed functions |
| 2028663 | `WinRegistry` error checks | complete; weak leads; several other registry readers not read | diff + some siblings |
| 2029761 | huge `strnlen` results in mozglue printf | complete; NSPR's `prprf.c` not compared | diff + siblings in the tree |
| 2037770 | pdf.js downloads ignore iframe sandbox flags | complete; weak lead | diff + siblings |
| 2039255 | Android private content shown over the lock screen | variant: see 6 | diff + siblings |
| 2040177 | Linux broker: FORCE_DENY dropped for one of two paths | variant: see 1 | reproduced |
| 2040477 | Linux broker: permissions accumulate in realpath | variant: see 1 | reproduced |
| 2040515 | Linux broker created symlinks for the child (removed) | complete, no variants found | diff + siblings |
| 2040834 | Android add-on permission dialog has no delay | variant: see 7 | diff + siblings |
| 2041741 | Windows sandbox: broker-alive mutex created late | complete, no variants found | diff and the changed functions |
| 2045676 | broken files in `verifyBundleSignedState` | complete; weak lead | diff + callers |
| 2045869 | Android: extension options page navigation | complete, no variants found | diff + siblings (popups, page actions) |
| 2046814 | async platform pipes: last reference dropped while the lock is held | complete; weak lead in `NamedPipeService` | diff + siblings |
| 2046858 | Android toolbar scrolls to the wrong part of a host | variant: see 3, 8 | diff + siblings |
| 2047522 | backup path supplied by the page's actor | complete; the migration wizard's path is known (A6, bug 2058085) | diff + siblings |
| 2047608 | Android dialogs accept obscured touches | variant: see 7 | diff + siblings |
| 2048345 | Android `RemoteSurfaceAllocator` doesn't check the owner | complete; the sibling in `SurfaceTextureDescriptor` is a known hole | diff + the other shared services |
| 2048800 | profiler reads JS source files outside the application directory (`..`, aliased URLs) | complete, no variants found | diff + other substituting protocol handlers |
| 2049034 | Android download dialog has no delay | variant: see 7 | diff + siblings |
| 2050534 | crash annotations: types that differ between C and Rust | complete; weak lead (macOS) | diff + siblings |
| 2051146 | document picture-in-picture opened in fullscreen | variant is known (H5 of the 4th audit) | diff + siblings |
| 2051887 | Windows FILEGROUPDESCRIPTOR A/W mix-up | complete, no variants found | diff + siblings |
| 2051895 | Windows `nsDataObj` best-fit characters | complete; weak lead | diff + siblings |
| 2052060 | Windows clipboard: `bytesRead` of an IStream not checked against the buffer | complete, no variants found | diff + siblings |
| 2052134 | COSE: null key in the verification callback | complete, no variants found | diff + siblings |

Also read without a finding: the intent processors of Fenix (deep links, custom tabs, web apps, trusted web activities, FxA, speech, search widget), `AppLinksUseCases`, the exported components of all manifests and the broadcast receivers.
