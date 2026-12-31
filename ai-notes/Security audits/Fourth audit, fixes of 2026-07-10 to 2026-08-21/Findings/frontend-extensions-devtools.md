# frontend-extensions-devtools (fourth audit)

Lines are for `/home/at/tmp/secaudit4-src`. Tags: [WEB] an ordinary page, [CP] a compromised web content process, [PA] a compromised privilegedabout process, [EXT] an extension. Test scripts are in `/home/at/tmp/secaudit4/work/frontend-extensions-devtools/`.

## Findings

### 1. [WEB with two or three key presses; CP without any] A byte-order mark in a field's name gives a page the browser's own search history

- **Rating:** CONFIRMED (reproduced, t1.py for the content process, t2.py for an ordinary page).
- **Severity guess:** moderate. The address bar stores its searches in this list too (`UrlbarUtils.addToFormHistory`, `DEFAULT_FORM_HISTORY_PARAM`). A page gets one past search for each time that it gets the user to press Down and Enter in a field, e.g. in a game; a compromised web process gets the whole list, and can add and delete entries, without the user.
- **Original fix:** bug 2054776 (c4147681c178), and the older check in the child: a field called `searchbar-history` must not reach the browser's list.
- **Variant:** `toolkit/components/satchel/FormHistory.sys.mjs`, `isAllowedFieldname`: `return !["searchbar-history"].includes(fieldname);`, and `FormHistoryChild.sys.mjs:189`: `if (inputName == "searchbar-history")`. Both compare the JS string. The query then binds it with `sqlite3_bind_text16` (`storage/mozStorageBindingParams.cpp:49`), and SQLite removes a leading U+FEFF from UTF-16 text (`sqlite3VdbeMemHandleBom`, called at `third_party/sqlite3/src/sqlite3.c:88040`). So `"\uFEFFsearchbar-history"` passes the check and is `searchbar-history` in the database.
- **Path:** `<input name="&#xFEFF;searchbar-history">` -> Down -> `AutoCompleteParent` -> `FormHistoryParent.searchAutoCompleteEntries` -> `isAllowedFieldname` is true -> `getAutoCompleteResults` -> the popup shows the browser's searches; Enter puts one in the field. Process: the message `FormHistory:AutoCompleteSearchAsync` returns them all.
- **Result of the tests:** t2.py: with the keys Down, Down, Enter, the page's `input` event had the value "another search", which was only in `searchbar-history`. t1.py: `searchbar-history` returned nothing, `\uFEFFsearchbar-history` both entries; `FormSubmitEntries` stored "planted" in `searchbar-history`, `RemoveEntry` deleted an entry there.
- **Upstream:** has it too.
- **Fix:** in `isAllowedFieldname`, compare `fieldname.replace(/^\uFEFF/, "")`, refuse anything that isn't a string, and use it in the child too. Better, also close the class: in `sqlite3_T_text16` for bindings, bind text that starts with U+FEFF as UTF-8 (`NS_ConvertUTF16toUTF8` and `sqlite3_bind_text`), which keeps the mark.

### 2. [WEB from a sandboxed document; CP for any site] Android: the page's process tells the password manager which site a form belongs to

- **Rating:** CONFIRMED by reading every link up to the Android API; the origin that the child reports was reproduced on desktop (t3.py). Not run on Android. How far a password manager trusts the domain from the browser is up to that app.
- **Severity guess:** moderate. A compromised process gets the login of a site of its choice once the user taps the suggestion that the password manager shows over the page. An ordinary page needs a site that serves strangers' HTML from its own host with `Content-Security-Policy: sandbox allow-scripts`, or in `<iframe sandbox="allow-scripts">`; it is then offered the logins of that host.
- **Original fixes:** bug 2054687 (7a2abdbf0917) and bug 2054776: the parents of the desktop autofill actors believed what the child said about its frame or field. The Android actor wasn't looked at.
- **Variant, parent:** `mobile/shared/actors/GeckoViewAutoFillParent.sys.mjs`, `receiveMessage`: `case "Add": { return this.rootActor.add(aMessage.data.node); }`. The node, with its `origin`, goes on unchecked.
- **Variant, child:** `mobile/shared/actors/GeckoViewAutoFillChild.sys.mjs:250`, `_getInfo`: `origin: aElement.ownerDocument.location.origin`. For a sandboxed document that is the origin of its URL, not `null`. On desktop, `LoginManagerChild.shouldIgnoreLoginManagerEvent` skips null principals because of this: "prevent any more password manager code from running and incorrectly using the document `location`".
- **Path:** `DOMFormHasPassword` or `pageshow` -> `addElement` (no check of the principal; `getUserNameAndPasswordFields` only returns no user name field) -> message "Add" -> `Autofill.add` in `GeckoViewAutofill.sys.mjs` -> event `GeckoView:AddAutofill` -> `Autofill.Node`: `mDomain = bundle.getString("origin", "")` (`Autofill.java:939`) -> `fillViewStructure`: `structure.setWebDomain(node.getDomain())` (508) -> the user picks a login -> `Session.autofill` -> `callback.sendSuccess` -> the reply to "Add" -> `element.setUserInput(value)`, or straight to the script in a compromised process.
- **Result of the test:** for a page with `CSP: sandbox allow-scripts`, `ownerDocument.location.origin` is `http://127.0.0.1:30315`, while `nodePrincipal.isNullPrincipal` is true and `self.origin` is `null`.
- **Refutation tried:** no code between the actor and Android compares the domain with the session's page. The actor has `allFrames: true` and `safeForUntrustedWebProcess: true`. A structure only has the nodes of the frame with the focus, so frames don't get each other's values.
- **Upstream:** has it too; the fork hasn't changed these files.
- **Fix:** in the parent, for "Add" and "Update", set `origin` of the node and its `children` from `this.manager.documentPrincipal.originNoSuffix`, and drop the message if that isn't a content principal. In the child, return early from `addElement` if `nodePrincipal.isNullPrincipal`.

### 3. [CP] Android: a page's process can open any of the app's dialogs, e.g. the login dialog of another site, and gets the answer

- **Rating:** CONFIRMED by reading every link; not run (no Android build here).
- **Severity guess:** low to moderate. It is the Android side of what the fork's own 4eaf80f76cc4 ("Prompts: let only the parent process say whose prompt it is") fixed on desktop: the app's own dialog names another site, and the password that the user types goes to the compromised process.
- **Variant:** `mobile/shared/actors/GeckoViewPrompterParent.sys.mjs`, `receiveMessage`: `case "GeckoView:Prompt": { return this.eventDispatcher.sendRequestForResult("GeckoView:Prompt", data); }`. Neither the type nor the texts are checked.
- **Path:** message "GeckoView:Prompt" with `{prompt: {type: "auth", title, msg, options: {uri, flags, level}}}` -> `GeckoSession` -> `PromptController.handleEvent`, which picks the handler by `type` alone -> `AuthHandler` -> `GeckoPromptDelegate.onAuthPrompt` -> `AuthenticationDialogFragment` with the `title`, `message` and `uri` of the message -> user name and password return as the reply to the child. The same goes for the types that only the parent uses, such as `certificate`, `file`, `share`, `Autocomplete:Save:*`, `Autocomplete:Select:*` and `IdentityCredential:*`.
- **Refutation tried:** real prompts for HTTP authentication are made in the parent: `GeckoViewPrompter` then uses the actor of the chrome window, so they come from an in-process actor and can be told apart. `Autocomplete:Save:Login` stores nothing by itself, since the parent does that after its own prompt.
- **Upstream:** has it too; the fork hasn't changed the file.
- **Fix:** if `!this.manager.isInProcess`, only accept the types that content uses (`alert`, `button`, `text`, `choice`, `datetime`, `popup`, `redirect`, `repost`; check who calls `folderUpload`), also in "GeckoView:Prompt:Update". For `alert`, `button` and `text`, the title comes from the child as well; the parent could make it from `documentPrincipal`, as `PromptParent` does now.

### 4. [EXT, Android] An extension that may not run in private browsing can navigate, reload and step through the user's private tab

- **Rating:** CONFIRMED by reading every link; not run (no Android build here).
- **Severity guess:** low to moderate. Without private browsing access, `browser.tabs.update({url: "https://site.example/?u=ID"})` loads the extension's URL in the private tab that the user looks at. This links the private session with the normal one, and replaces the page that the user had open. No tab data is returned.
- **Original fix:** bug 1699444 (156251d663b4, 07ee9c98e872): `tabs.create()` ignored private browsing access; now `GeckoWebExtension.onNewTab` refuses. The other methods of the same API weren't looked at.
- **Variant:** `mobile/shared/components/extensions/ext-tabs.js`, `getTabOrActive`: `if (tabId !== null) { return tabTracker.getTab(tabId); } return tabTracker.activeTab;`. Desktop's function of the same name (`browser/components/extensions/parent/ext-tabs.js:548`) throws if `!tabManager.canAccessTab(tab)`.
- **Path:** `tabs.update(null, {url})` -> `getTabOrActive(null)` -> `tabTracker.activeTab` (`ext-android.js:295`, `windowTracker.topWindow`, also a private one) -> `GeckoViewTabBridge.updateTab` -> `WebExtensionController.updateTab` -> `SessionTabHandler.onUpdateTab` in `WebExtensionSupport.kt`, which `registerSessionHandlers` registers for each session and extension without a look at `isAllowedInPrivateBrowsing`; it calls `engineSession.loadUrl(url)` and returns true -> `loadURIInTab`. Only then `tabManager.convert` throws. `reload`, `goBack` and `goForward` act on `getTabOrActive(tabId).browser` directly.
- **Refutation tried:** `captureTab` also uses `getTabOrActive`, but the constructor of `TabBase` throws for a private tab. `tabs.remove` passes the context to `getWindow`, which checks. `executeScript` etc. use `tabManager.get`, which checks.
- **Upstream:** has it too (same function at `origin/main`).
- **Fix:** the check of desktop in Android's `getTabOrActive` (`tabTracker.activeTab` can be null there). As a second line, skip private sessions in `registerSessionHandlers` when the extension isn't allowed there.

### 5. [WebDriver BiDi client without system access] Preload scripts run in about:home, about:newtab and other pages of the privilegedabout process

- **Rating:** CONFIRMED (reproduced: `bidi.sh bidi5.mjs`).
- **Severity guess:** low. The client must already be connected to a browser that was started with `--remote-debugging-port`. But the last fixes are there to keep such a client out of these pages unless `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` is set.
- **Original fixes:** bug 2055034 (495456eadfce, `isPrivilegedContext` instead of `isParentProcess`) and bug 2044280 (941d886f2645, checked again for each retry in `RootTransport`).
- **Variant:** `remote/shared/BrowsingContextUtils.sys.mjs`, `isBrowsingContextCompatible`: `return !isExtensionContext(browsingContext) && !isParentProcess(browsingContext);`. In a content process, `isParentProcess` is always false, so `MessageHandlerFrameChild.handleEvent` makes message handlers in the privilegedabout process too, and `_ConfigurationModule.observe` (`windowglobal/_configuration.sys.mjs`) runs the preload scripts there with a local `handleCommand`, which never passes the check in `RootTransport`.
- **Path in the test:** first tab about:home; `script.evaluate` there is refused ("System access is required"); `script.addPreloadScript`; `browsingContext.navigate` to a local page; `browsingContext.traverseHistory` back to about:home is refused, but `script.evaluate("history.back()")` in the page goes there; the preload script then reports `href: "about:home"` through its channel, and `window.ASRouterMessage`, `ASRouterAddParentListener` and `RPMSendAsyncMessage` are functions for it. A tab that the user opens works as well (unless it was preloaded).
- **Upstream:** has it too.
- **Fix:** in `_ConfigurationModule.observe` (or in `isBrowsingContextCompatible`), skip a document whose process is privileged when system access isn't allowed: for a context that isn't canonical, `isPrivilegedContext` can compare `Services.appinfo.remoteType` with the web and file types. The child has to learn whether system access is allowed, e.g. from `sharedData`.
- **Also, not a security bug:** `script.getRealms` without a context fails with "realm is null" while any tab shows such a page, because `_broadcastCommand` returns null for it and `#getWindowRealmInfos` doesn't filter that.

### 6. [PA] The migration wizard's parent imports logins from any path that the child names

- **Rating:** CONFIRMED by reading every link; not run.
- **Severity guess:** low (needs a compromised privilegedabout process). It plants logins from a CSV file that a page made the browser download, and on Windows a UNC path makes the browser contact that server, with the user's NTLM login.
- **Original fixes:** bug 2058085 and bug 2054614: about: pages handed a file path to the parent, which used it; now the parent keeps the path that its own picker returned.
- **Variant:** `browser/components/migration/MigrationWizardParent.sys.mjs`, `#doBrowserMigration`: `await lazy.LoginCSVImport.importFromCSV(migrationDetails.manualPasswordFilePath)`, where `migrationDetails` is the data of the message "Migrate". `#selectManualPasswordFile` returns the picked path to the child, which sends it back.
- **Path:** message "Migrate" with `{type: "browser", key: <an available migrator>, resourceTypes: [], manualPasswordFilePath}` -> `receiveMessage` (checks only the process type) -> `#doBrowserMigration` -> `importFromCSV` -> `IOUtils.readUTF8(filePath)` -> the logins are added. No parent-side prompt.
- **Refutation tried:** the contents of the file don't go back to the child, only a count, so it isn't a way to read files.
- **Upstream:** has it too.
- **Fix:** keep the picked path in a private field of the actor, send only its leaf name (or true) to the child, and use the field in `#doBrowserMigration`.

## Weak leads

- [PA, Windows] `BackupUIParent.#showFilepicker` (`browser/components/backup/actors/BackupUIParent.sys.mjs`): `existingBackupPath` still comes from the child and goes to `IOUtils.exists(PathUtils.parent(...))` and `fp.displayDirectory`, so a UNC path contacts a server. The parent has the path itself (`#bs.state.backupFileToRestore`). Leftover of bug 2058093.
- [PA] `ASRouterParentProcessMessageHandler`, `AboutWelcomeParent` and `ASRouterNewTabMessageParent` run any special message action that the child names, without a click that the parent can see: `SET_PREF` (only prefs of the list in the tree), `INSTALL_ADDON_FROM_URL`, `SET_SIDEBAR_CHAT_PROVIDER`, `SET_DEFAULT_PROTOCOL_HANDLER`. The messages of the ASRouter admin page don't depend on its pref in the parent.
- [PA] `MigrationWizardParent`: "Migrate" starts an import from another browser without a parent-side question.
- [CP] `InteractionsParent`: `referrer` still comes from the child (only falsifies the metadata of history).
- [CP] `nsContextMenu.addSearchFieldAsEngine`: the engine's URL comes from the child, and the parent doesn't check its scheme. Needs the user to add the engine.
- [CP, Android] `GeckoViewPrompterParent` "RegisterPrompt"/"UnregisterPrompt": a frame can register prompts for any `owningBrowsingContext`, or remove those of other frames by id. Only WebDriver reads the list.
- Backups: an unencrypted archive still brings `prefs.js`, `user.js`, `chrome/`, `handlers.json` and extensions; the bug text says that archives from strangers are out of scope. Paths can't leave the folder: `nsLocalFile::Append` refuses `..` and separators.
- `prefFlips` in Nimbus can set any pref and isn't covered by `DISALLOWED_PREFS` of bug 2059785. By design, and its collection is signed.
- `secondary_tiles.rs` and `CreateShellLinkObject` in `nsWindowsShellService.cpp` still put quotes around arguments without escaping. No caller passes text from a page: `getShortcutArgs` in `TaskbarTabsPin.sys.mjs` only lets through URLs of harmless characters.

## Not security, but broken

- Copying a profile loses its logins and cookies since d42b5220fa3d (bug 2044882). `SelectableProfile.copyProfile` calls `recoverFromSnapshotFolderIntoSelectableProfile(stagingPath, true, this)`; the new argument `wasEncrypted` defaults to false, so `#recoverResources` skips `credentials_and_security` and the cookies, although the comment there says "We want to copy everything". Found by reading, not run; upstream has it too. Fix: pass true there.

## All bugs of the group

"Diff" means that I read only the diff.

| Bug | What | Result |
|---|---|---|
| 1699444 | Android `tabs.create()` ignores private browsing access | variant: see 4 |
| 1974213 | `loadSubScript` with untrusted schemes | complete, no variants found (of the callers, those that build the URL were read) |
| 2037819 | geckodriver passes configuration through the environment | not security (diff's file list and message only) |
| 2044280 | retried BiDi command lands in a privileged page | complete; variant: see 5 |
| 2044740 | test for "save as" in the style editor | not security (test only) |
| 2044882 | unencrypted backup restores credentials | complete for backups; breaks copying a profile, see above |
| 2048762 | about:studies through AboutRedirector | complete, no variants found (diff) |
| 2049148 | extension ports hijacked by id | complete, no variants found |
| 2052677 | Normandy runs only legacyHeartbeat | complete, no variants found |
| 2053455 | arguments of jump list items | complete, no variants found (weak lead on quoting) |
| 2053781 | Nimbus verifies the signatures of records | complete, no variants found |
| 2054126 | start remote agent and Marionette at runtime | complete, no variants found (skimmed) |
| 2054614 | about: page sets the backup file's path | complete; variant: see 6 |
| 2054687 | form autofill with a foreign browsing context id | complete on desktop; variant: see 2 |
| 2054761 | cached OHTTP parent | complete, no variants found |
| 2054763 | interactions for any URL | complete, no variants found (weak lead) |
| 2054775 | context menu's canvas URL | complete, no variants found |
| 2054776 | form history of the search bar | incomplete: see 1; variant: see 2 |
| 2054887 | privileged contexts in Marionette | complete, no variants found |
| 2055034 | process scope detection for privileged contexts | variant: see 5 |
| 2056076 | drop `freezeBuiltins` from the DevTools loader | complete, no variants found (diff) |
| 2056134 | script cache ignores the charset hint | complete, no variants found (diff) |
| 2056571 | Remote Settings signature bypass | complete, no variants found; the fork verifies before it stores |
| 2056936 | telemetry of quick suggest | not security |
| 2057352 | prototype keys in nested resource updates | complete, no variants found |
| 2057356 | browser toolbox restricted | complete, no variants found |
| 2057366 | DevTools targets matched with their process | complete, no variants found; the fork goes further |
| 2058085 | about:pdf files | complete; variant: see 6 |
| 2058093 | backup UI probes directories | complete for that message (weak lead) |
| 2058841 | block lists for messaging allowlists | complete, no variants found |
| 2059027 | DLL blocklist section with an empty DACL | complete, no variants found (looked for `CreateFileMapping` in browser/, toolkit/xre, ipc/glue, widget/windows only) |
| 2059138 | markup in feature callouts | complete, no variants found |
| 2059369 | `isBrowserAutomation` for `startAtRuntime` | not security (message only) |
| 2059543 | container icons in browser/content | complete, no variants found |
| 2059785 | sandbox level through `setPref` | complete, no variants found (weak lead) |
| 2059825 | test overrides of enterprise policies | complete, no variants found (diff) |
| 2060538 | CSP of browser.xhtml | complete, no variants found (diff) |
| 2060837 | frozen builtins in chrome windows | complete, no variants found (diff) |
| 2062527 | extensions forced by policy | complete, no variants found |
