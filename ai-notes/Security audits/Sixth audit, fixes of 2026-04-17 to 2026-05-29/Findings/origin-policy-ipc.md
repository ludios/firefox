# Sixth audit: origin-policy-ipc

All file references are for `/home/at/tmp/secaudit6-src` (prime 726541c48b9e). Reproducers are in `/home/at/tmp/secaudit6/work/origin-policy-ipc/`; each runs with `timeout 55 python3 FILE` and uses ports 30640-30642.

## 1. [CP] amManager checks the remote type of the page that is shown now, not of the process that sent the message: a web process can disable or uninstall any add-on

**CONFIRMED** (reproduced with the optimized browser: `am-target.py bfcache`). Severity: moderate to high for a compromised content process (silent removal of security add-ons, no user action needed); desktop. On Android the check doesn't exist at all (see below).

Original fix: bug 2038678 (c5e04a6dad47), "Don't use remoteType in JSWindowActor": actors read `browsingContext.currentRemoteType` instead of the remote type of the sending WindowGlobalParent, so after a process switch a message of the old process was judged by the new process's type. The fix changed the JSWindowActors only. The same mistake is left in the last user of frame message managers with a privilege check.

Variant: `toolkit/mozapps/extensions/amManager.sys.mjs`, `receiveMessage`, lines 108-118, 145-155 and 160-170:

	lazy.separatePrivilegedMozillaWebContentProcess &&
	aMessage.target &&
	aMessage.target.remoteType != null &&
	aMessage.target.remoteType !== "privilegedmozilla"

`aMessage.target` is the `<browser>`, and its `remoteType` is `this.browsingContext?.currentRemoteType` (`toolkit/content/widgets/browser-custom-element.mjs:633`), so it describes the current page.

Path: page of the compromised process W → W navigates its own tab to https://addons.mozilla.org/ (any page may do that) → `nsFrameLoaderOwner::ChangeRemotenessCommon` puts the old frame loader in the BFCache (`bfcacheEntry->SetFrameLoader(mFrameLoader)`), where its BrowserParent keeps `mFrameElement` and `mOwnerFrameLoader`, and where its message manager stays connected → W sends `PBrowser::AsyncMessage("WebAPIPromiseRequest", …)` → `BrowserParent::ReceiveMessage` → `manager->ReceiveMessage(mFrameElement, frameLoader, …)` → amManager sees `privilegedmozilla` → `AddonManager.webAPI[payload.type](target, ...payload.args)`: `addonUninstall`, `addonSetEnabled` (both silent, any id), `getAddonByID` (finds out which add-ons are installed), `createInstall` + `addonInstallDoInstall` (an install prompt for any add-on of AMO that seems to come from AMO), `sendAbuseReport`.

In the reproducer, `https://moz.test:30642` stands for AMO by way of `browser.tabs.remote.separatedMozillaDomains`; a frame script in the old process stands for the compromised process. Messages before the navigation are refused; the first one after it turns the add-on off.

Tried to refute: does the old BrowserParent still deliver? Yes, as long as the page is in the BFCache (the process decides about its eligibility) and, without the BFCache, from `BrowserParent::Destroy` until the child sends `__delete__` (`GetFrameLoader(true)`); `am-target.py nobfcache` doesn't show that second window, because the well-behaved child tears the frame script down at once. `remoteType` null (a page of the parent process in the tab, for example about:config) passes as well. Does `AddonManager.webAPI` check anything else? No: `addonUninstall` looks only at `PERM_CAN_UNINSTALL`.

Upstream: `amManager.sys.mjs`, `BrowserParent::ReceiveMessage` and `BrowserParent::GetFrameLoader` are the same in `origin/main` 249bbe33a9a0. Android: `browser.tabs.remote.separatePrivilegedMozillaWebContentProcess` is set only in `browser/app/profile/firefox.js`, so on GeckoView all three checks are skipped and every web process can send these messages at any time.

Minimal fix: judge the sender. In `BrowserParent::ReceiveMessage`, or in the message argument, the sender's type is known: for instance give `ReceiveMessageArgument` a `remoteType` (from `Manager()->GetRemoteType()`), and compare that in amManager. Cheaper: refuse when `aMessage.targetFrameLoader !== aMessage.target.frameLoader` (`targetFrameLoader` is already part of the argument) before the existing check. For Android: require `extensions.webapi.enabled` and the site's origin, or don't register the listeners.

## 2. [CP] A process that holds on to an old window gets the generated password of the site that replaced it

**CONFIRMED** (reproduced with the optimized browser: `genpw.py`). Severity: moderate (a compromised content process learns the password that the user will later create on another site); desktop and the GeckoView code alike.

Original fix: bug 2038678 again (judging the sender by the BrowsingContext's current window), and the fork's own fixes that made the password manager go by the sender's principal (7c64ccc6e5df and others).

Variant: `toolkit/components/passwordmgr/LoginManagerParent.sys.mjs`, `getGeneratedPassword`, lines 905-915:

	let framePrincipalOrigin =
	  browsingContext.currentWindowGlobal.documentPrincipal.origin;
	let generatedPW = gGeneratedPasswordsByPrincipalOrigin.get(framePrincipalOrigin);
	if (generatedPW) { return generatedPW.value; }

`doAutocompleteSearch` is called with `this.origin` (the sender's principal), but the password in its answer belongs to whatever document the BrowsingContext shows now.

Path: page A (compromised process) has a frame of its own site, or is the top page and isn't put in the BFCache → the frame navigates to B (accounts page of another site); the BrowsingContext stays the same → A's process doesn't destroy the old WindowGlobal (only the child starts that: `WindowGlobalParent::RecvDestroy`) → A sends "PasswordManager:autoCompleteLogins" with `forcePasswordGeneration: true` through the old window's actor → `doAutocompleteSearch(this.origin, data)` → `getGeneratedPassword()` creates or finds the password for B's origin, and the answer goes to A. The map keeps one password per origin for the session ("Use the same password if we already generated one for this origin"), so the user gets that very password when they later let Firefox generate one on B, in any tab.

Reproducer output: `senderOrigin: http://localhost:30641`, `currentDocument: http://127.0.0.1:30641`, `answerGoesTo: webIsolated=http://localhost`, and the same string comes from `getGeneratedPassword` of the victim's own actor afterwards. (A's process spins to keep the old window alive, as a stand-in for a process that never sends Destroy. Marionette turns `signon.rememberSignons` off; the script sets it to its default.)

Tried to refute: `this.browsingContext` throws only once the actor's manager is cleared; `JSActorManager::ReceiveRawMessage` doesn't look at whether the window is current; `#sendLoginDataToChild` and the saved logins use `this.origin` and are fine. `generatePassword` passes `currentWindowGlobal.documentURI`, same mistake, harmless.

Same pattern, less effect: `_onPasswordEditedOrGenerated` (line 1279: A's message marks or auto-saves with B's `generatedPW` entry: `edited`, `filled`, `storageGUID`), `showDoorhanger` (line 1061: the origin of `BrowsingContext.get(browsingContextId)`, any id), `maybeRecordPasswordGenerationShownTelemetryEvent` (line 968).

Only the case of a frame was run; the top-level case is read only.

Upstream: `getGeneratedPassword` and the other three functions are the same in `origin/main` 249bbe33a9a0. Minimal fix: use `this.manager.documentPrincipal.origin` (and `this.manager.documentURI`) in these four functions; in `showDoorhanger` drop `browsingContextId` and use `this.manager` too. The xpcshell tests `test_LoginManagerParent_*.js` make a `LoginManagerParent` without a manager and set the context with `useBrowsingContext()`, so they need a stand-in for the manager.

## 3. [WEB with an MLS trial token, or CP] Data from a page or a remote MLS peer panics the parent process

**CONFIRMED** (three ways, reproduced: `mls-export.py 8161`, `mls-peer.py epoch`, `mls-peer.py longkey`). Severity: low (crash of the whole browser, `panic = "abort"`; no memory corruption). Needs the "MLS" origin trial or `dom.origin-trials.mls.state` = 1 for a page; a compromised process needs nothing, because `BackgroundParentImpl::RecvCreateMLSTransaction` (`ipc/glue/BackgroundParentImpl.cpp:1250`) checks neither.

Original fix: bug 2020535 (MLS: principal validation in the parent). MLS runs in the parent on input that isn't trusted, and the crates that Firefox uses there treat bad input as impossible:

- `exportSecret(label, context, length)` with length > 255 * 32 = 8160: `mls_derive_exporter` (`security/mls/mls_gk/src/lib.rs:1421`) refuses only 0; `third_party/rust/mls-rs-crypto-nss/src/kdf.rs:81`, `hkdf.expand_data(&prk_symkey, info, len).expect("internal error")`.
- `getGroupEpochFromMessage(m)` where `m` is a key package or a welcome: `third_party/rust/mls-platform-api/src/lib.rs:1191`, `Ok(group_epoch.expect("Group epoch not found"))`.
- `group.add(keyPackage)` (also `proposeAdd`, `groupJoin`, `receive`) with a public key that has more than 32 bytes and no DER prefix: `third_party/rust/mls-rs-crypto-nss/src/ec.rs:206`, `build_spki_from_raw_public_key(bytes, curve).unwrap()`. The key package comes from another person, so a user of a messaging site can crash the browsers of others, through the site's server.

Read only, same file, not run: `private_key_ecdh` `nss_rs::ec::ecdh(private_key, public).unwrap()` (a peer's X25519 key of low order makes the derivation fail), `verify_p256` `parse_ecdsa_p256(signature).unwrap()` and its unchecked indexes (only if a suite with P-256 is used).

Upstream: same code. Minimal fix: in the vendored crates turn these `unwrap`/`expect` into `?` (the functions already return `Result`), and in `mls_derive_exporter` refuse `len > 255 * 32` ; in `RecvCreateMLSTransaction` refuse if the pref `dom.origin-trials.mls.state` is 2 (so that one can turn the whole surface off; today the pref has no effect on a compromised process).

## 4. [WEB with an MLS trial token] A third-party frame uses the first party's MLS clients and keys: the MLS store isn't partitioned

**CONFIRMED** (reproduced with the optimized browser: `mls-partition.py`). Severity: low (gets around State Partitioning; needs the "MLS" origin trial or `dom.origin-trials.mls.state=1`).

Original fix: bug 2020535 (principal validation of MLS). The principal is now one that the process may have, but it is the wrong one for a frame.

Variant: `dom/mls/MLS.cpp`, `MLS::Constructor`, line 54: `nsIPrincipal* principal = global->PrincipalOrNull();`. The parent names the database after `GetStorageOriginKey` + `GetOriginSuffix` of that principal (`MLSTransactionParent::ConstructDatabaseFullPath`), so without `partitionKey`. `BroadcastChannel::Constructor`, for comparison, takes the effective storage principal and checks whether storage is allowed; MLS does neither.

Path: `tracker` as first party calls `generateIdentity()` and stores the ids on its server → a page of another site has a frame of `tracker` → `new MLS()` opens the same database → `generateKeyPackage(id, credential)` succeeds only in the browser that made `id`. Reproducer output (cookieBehavior 5): `frame in localhost: done localStorage.x=undefined; client found, key package of 281 bytes`; an unknown id gives "client not found".

Tried to refute: ids are random and can't be listed, so as a cookie it only works by trying candidate ids (for instance those seen from the same IP address). Clearing site data does remove the files (`MessagingLayerSecurityStateCleaner`; tested with CLEAR_COOKIES_AND_SITE_DATA), private windows are refused (in the child only).

Upstream: same code (`dom/mls` doesn't differ). Minimal fix: in `MLS::Constructor` use the effective storage principal and refuse when storage access is denied, as `BroadcastChannel::Constructor` does for windows and workers; check `GetIsInPrivateBrowsing` in `RecvCreateMLSTransaction` too.

## Weak leads

- [CP] `toolkit/actors/AutoCompleteParent.sys.mjs` lines 120-181: the process messages `AutoComplete:GetSelectedIndex`, `SelectBy`, `NavigateSecondaryAction`, `MaybeActivateSecondaryAction` compare only `message.data.browsingContext` with the current actor's context or its top, not the sending process, so the process of a frame can steer the popup of the page around it. Filling in takes more than that; effect not worked out.
- [CP, Android] `mobile/shared/actors/GeckoViewPromptParent.sys.mjs` `unblockRedirect`: navigates the top with `browsingContext.currentWindowGlobal.documentPrincipal` at any web process's request, without checking that a redirect was blocked.
- [CP] `dom/locks/LockRequestParent.cpp` `Recv__delete__(aAborted = false)` for a request that is still queued leaves the dead actor in the queue, and later in `mHeldLocks`. Managers are strong references, so nothing dangles; the origin's own lock stays held until its LockManager goes away.
- [CP] `dom/ipc/ContentParent.cpp` `RecvTestCookiePermissionDecided` takes any context and any principal (NoTaint, bug 2014105): a process can ask whether another site has a cookie permission.
- [CP] The top window's content blocking log: `BrowserParent::RecvNotifyContentBlockingEvent` writes to the top's current window, so an old page's process can write into the next page's log (protections panel only).
- [CP] `mPartitionedPrincipalToInherit` of a load state isn't validated (`docshell/base/nsDocShellLoadState.cpp`), unlike the principals next to it; no effect found.
- [CP] `BackgroundParentImpl::RecvCreateMLSTransaction` doesn't check the pref or trial, so finding 3 works for a compromised process with MLS off.
- [WEB, off by default] `ModelContextService::InvokeTool`: `output->Read` without a null check if the child answers success with null.
- [WEB, user action] OpenSearch: after bug 1704114 the XML is parsed in a hidden content browser, but the engine's icon is still handled in the parent (`SearchUtils.decodeSize`/`rescaleIcon`; an SVG icon goes through `DOMParser`, `SearchUtils.sys.mjs:643`). The raster part is known (secvar-2026-12-25, frontend-extensions).
- Not security: `AsyncPrefsParent` says "Unknown remote type" for `webCOOP+COEP` processes; `ConstructDatabaseFullPath` uses plain Base64 as a file name, which fails for origins whose encoding contains `/` or is longer than 255 bytes.

## Bugs of the group

| Bug | Phrase | Result |
|---|---|---|
| 1704114 | OpenSearch XML parsed in the parent | complete for the XML (null principal, hidden browser, container and first-party domain passed on); icons: weak lead |
| 2020535 | MLS transaction takes any principal | principal check complete; variants: see 3 and 4 |
| 2027207 | principal validation (parts 1-3) | complete, no variants found. Read line by line: `ValidatePrincipalCouldPotentiallyBeLoadedBy`, `LoadedOriginSet`, callers in PContent, PBackground, PWindowGlobal, PBrowser, PNecko; every principal field in IPDL was matched with a check, a `NoTaint` that is known (bugs 1167039, 2014105, 2089478, 2089486, 2090045), or a parent-to-child direction |
| 2028579 | dooming of actor subtrees | complete, no variants found. Read: `DoomSubtree`, `ActorDisconnected`, generated code, parent-side `Recv__delete__` handlers; not read: child-side ones, WebBrowserPersist |
| 2030610 | EnumSerializer checker | complete, no variants found. All inclusive bounds and all `MOZ_ENUM_SERIALIZER_ALLOW_*` exceptions read; the one cast left (`CamerasParent.cpp:1484`, `videoType`) is only compared or switched on, as far as a search of its users shows |
| 2032174 | AsyncPrefs | complete, no variants found (allowlists go by `manager.remoteType`) |
| 2032190 | screenshots actors | complete, no variants found |
| 2032787 | enum over IPC | complete, no variants found (read the diff and the bounds of its siblings) |
| 2033718 | StorageAccess enum | complete, no variants found (read the diff and the bounds of its siblings) |
| 2034451 | signature schemes of certificates | complete, no variants found (read the final version after two reverts) |
| 2038678 | `remoteType` misuse in actors | variant: see 1 and 2 |
| 2038679 | BackupUI and MigrationWizard | complete, no variants found |
| 2038695 | `IsKnownForChildID` in PWebIdentity | complete, no variants found (the fork checks ownership almost everywhere) |
| 2039017 | `remoteTypes` for MozNewTabRemoteRendererProtocol | complete, no variants found |
| 2039460 | uninitialized fields over IPC | complete, no variants found; done with a static scan (`uninit.py`) and by reading the constructors of five candidates, not every struct |
| 2039747 | `remoteTypes` for MozCachedOHTTP | complete, no variants found (read only the diff and its callers) |
| 2039888 | ProcessConduits actor | complete, no variants found (read only the diff and its callers) |
