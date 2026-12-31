# frontend-extensions-devtools (third audit)

Lines are for `/home/at/tmp/secvar2-src`. Tags: [CP] needs a compromised content process, [EXT] an extension, [WEB] a plain page. Scripts of my tests are in `/home/at/tmp/secaudit3/work/frontend-extensions-devtools/` (t1.py to t5.py).

Three findings, all low to moderate. No fix in the group turned out to be wrong for the case that it was written for.

## Findings

### 1. [EXT, enterprise policy] A trailing dot in the host gets an extension past `runtime_blocked_hosts`, quarantined domains and restricted domains

- **Rating:** CONFIRMED (reproduced, t1.py).
- **Severity guess:** low to moderate. An extension that the policy keeps off `intranet.test` can run content scripts in, and fetch from, `https://intranet.test./`, which DNS resolves to the same server. Limits: cookies of `intranet.test` aren't sent to `intranet.test.`, the server or proxy has to accept the dotted name, and a certificate has to match. So it matters for sites that are protected by network position rather than by cookies.
- **Original fix:** bug 2044525 (6460ae189872: policy site lists must cover both forms of a host) and bug 2070547 (ded1ba42e21c: guard sets also apply to activeTab). The first covers permissions only.
- **Variant:** the policy hands the patterns over unchanged (`PoliciesHelpers.sys.mjs`, `applyExtensionGuards`), and all three checks compare the raw host:
  - `toolkit/components/extensions/WebExtensionPolicy.cpp:416` `CheckGuarded`: `if (guard->Denies(aURI))`, which ends in `MatchPattern.cpp:417` `MatchesDomain`: `if (DomainIsWildcard() || mDomain == aDomain)`, then a suffix comparison
  - `WebExtensionPolicy.cpp:780` `IsRestrictedURI`: `restrictedDomains->Contains(aURI.HostAtom())`
  - `WebExtensionPolicy.cpp:801` `IsQuarantinedURI`: `quarantinedDomains->Contains(aURI.HostAtom())`
- **Path:** extension with `<all_urls>` opens or fetches `https://intranet.test./` -> `CanAccessURI` -> `CheckGuarded` finds no guard -> access.
- **Result of the test:** policy `"*": {"runtime_blocked_hosts": ["*://intranet.test"]}`. For `https://intranet.test/`: `checkGuarded` = `enterprise-global`, `canAccessURI` = false. For `https://intranet.test./`: null and true. `isQuarantinedURI` and `isRestrictedURI` go from true to false in the same way (`quar.test.`, `addons.mozilla.org.`).
- **Refutation tried:** looked for a normalization in the policy code, in `URLInfo` and in `MatchPattern`: there is none. Elsewhere it is done on purpose (`SitePolicyUtils.stripTrailingDots`, `WebsiteFilter.normalizeURL`, `addPolicyPermission`). For restricted domains the effect is small, because `mozAddonManager` isn't exposed on `addons.mozilla.org.`.
- **Upstream:** has it too (same `MatchesDomain`).
- **Fix:** in these three checks, compare the host without its trailing dot. Don't change `MatchesDomain` for grants, only for denials: an allow list should keep failing closed.

### 2. [CP] The process of a site can send extension messages whose `sender.url` is a page of the extension

- **Rating:** CONFIRMED (every link read, not run: I found no way to send that message from a test without changing the content process).
- **Severity guess:** low to moderate, depending on the extension. Many extensions tell their own pages from content scripts by `sender.url.startsWith(browser.runtime.getURL(""))` and give their own pages more rights. `sender.origin` stays correct.
- **Original fix:** bug 2057988 (1711435eb646) and bug 2060235 (0a819607c3b8): values that the child chooses identify an extension context.
- **Variant:**
  - `dom/ipc/WindowGlobalParent.cpp:495` `RecvUpdateDocumentURI` refuses a URI only through `IsHttpOrHttpsAndCrossOrigin(principalURI, aURI)`, which is false as soon as one of the two isn't http(s). Then `mDocumentURI = std::move(aURI);`
  - `toolkit/components/extensions/ConduitsParent.sys.mjs:239` `fillInAddress`: `address.url = actor.manager.documentURI?.spec;`
  - `toolkit/components/extensions/ExtensionParent.sys.mjs`, `getSender`: `url: source.url`
- **Path:** a compromised process shows a page where extension X has a content script -> `UpdateDocumentURI("moz-extension://UUID-of-X/options.html")`, accepted -> opens a conduit (`mayRunInWindow` looks at the principal, which is right for a content script) -> `runtime.sendMessage` or `connect` -> `onMessage` in the extension gets the forged `sender.url`. The process knows the UUID, because the content script's own resources use it.
- **Refutation tried:** `verifyEnv`, `mayRunInWindow` and `recvConduitOpened` don't compare the URL with the principal; `getSender` computes `origin` from the principal but not `url`.
- **Already known:** the weakness of `documentURI` itself, for NetErrorParent, AITabParent and pdf.js. This use of it is new.
- **Upstream:** has it too.
- **Fix:** best in `RecvUpdateDocumentURI`: refuse a URI of a privileged or extension scheme that isn't same-origin with the document's principal, which also covers the known uses. Smaller: in `fillInAddress`, use the principal's URI when `documentURI` isn't same-origin with `documentPrincipal` (mind about:blank, about:srcdoc, blob: and null principals).

### 3. [CP and one drag by the user] Dropping a link on the bookmarks toolbar skips the `javascript:` dialog if the data claims to be `text/x-moz-place`

- **Rating:** CONFIRMED (both ends run, t2.py and t3.py; the middle link, unpacking in the parent, only read, because a headless browser has no drag service).
- **Severity guess:** low. The result is a bookmarklet that the user didn't confirm; the user still has to click it on another site.
- **Original fix:** bug 2066019 (5bef4181fda7): the dialog and the refusal of several URLs if one of them is `javascript:`.
- **Variant:**
  - `browser/components/places/content/controller.js`, `onDrop`: `if (i == 0 && !flavor.startsWith("text/x-moz-place")) externalDrag = true;`. Both protections need `externalDrag`.
  - `dom/events/DataTransfer.cpp:~1886` `FillInExternalCustomTypes` ends in `SetDataWithPrincipal(format, variant, aIndex, aPrincipal);` without asking `PrincipalMaySetData`, the function that stops pages from setting `*/x-moz-*` types. That function is only called in the setters, which run in the content process.
- **Path:** `BrowserParent::RecvInvokeDragSession` -> `RemoteDragStartData::AddInitialDnDDataTo` (`application/x-moz-custom-clipdata` is a known flavor) -> `DataTransfer::SetDataWithPrincipalFromOtherProcess` -> `FillInExternalCustomTypes` -> drop on the toolbar -> `onDrop`.
- **Result of the tests:** the content process did pack the forged type into `application/x-moz-custom-clipdata` and send it. `onDrop` with `text/x-moz-url` opened the dialog and stored nothing; with `text/x-moz-place` it stored `["news", "javascript:void 2"]` without a dialog.
- **Refutation tried:** a plain page can't do it (`PrincipalMaySetData`). A forged `itemGuid` doesn't move existing bookmarks, because `instanceId` has to match.
- **Upstream:** has it too.
- **Fix:** in `SetDataWithPrincipalFromOtherProcess`, drop custom types for which `PrincipalMaySetData(format, variant, aPrincipal)` is false. That covers every parent-side user of internal types, not only bookmarks.

## Already in your notes, but not in known.md

- **[CP, Android only]** `mobile/shared/actors/GeckoViewPermissionParent.sys.mjs:38` `addCameraPermission`. `fixes/fe.md:78` says that it "still trusts the child". The effect is larger than that sounds: any web process can send `GeckoView:AddCameraPermission`, the parent then sets `MediaManagerVideo` for the top page, and that is the only thing that `HasCameraPermission` (`CamerasParent.cpp:1240`) looks for. So a compromised process gets the camera without any prompt, if the app already has Android's camera permission. Read, not run. Fix: let the parent set it itself after its own `GeckoView:MediaPermission` request was granted with a camera, and remove the message.

## Weak leads

- `browser/components/customizableui/ToolbarDropHandler.sys.mjs`, `onDropHomeButtonObserver`: after splitting at `|` it calls `validateURIsForDrop(aEvent, urls)` without `aDisallowInherit`, so a link `https://a.test/|javascript:...` gets into the home page (reproduced, t5.py; refused with `true` as third argument). No effect today, because `loadTabs` doesn't run `javascript:` (t4.py). One-word fix.
- `devtools/shared/heapsnapshot/HeapSnapshotTempFileHelperParent.cpp:25` (2062551): the check is global, so any process passes while DevTools is open anywhere. `NeckoParent::IsWatchedByDevTools` is a check per process.
- `WebChannel.send`: replies go to whatever document is current, and the principal is compared only in the child; `fxa_status` replies contain the session token. A page can't time it (COOP and `X-Frame-Options` on accounts.firefox.com). Compare `documentPrincipal` in the parent.
- `installTemporaryAddon` is disallowed by policy only through the `disabled` attribute of the button in about:debugging; the DevTools addons actor and Marionette don't check it. Add-ons blocked by ID are still refused. Little value, as DevTools gives full access anyway.
- Images still decoded in the parent (2065402): `UrlbarProviderTopSites.sys.mjs` for sponsored tiles (`browser.urlbar.sponsoredTopSites`, off by default), `browser-sync.js` `updateAvatarURL`, `IdentityCredentialPromptService.sys.mjs` `loadIconFromManifest` (FedCM, off by default).
- `ProtocolParser.cpp`, the three Rice decoders (2061257): a count of -1 from the update server indexes an empty array: a safe crash.
- ContentMeta (2054767) uses `documentURI`, so the child can write metadata for non-http history entries.
- `GeckoViewPromptParent.unblockRedirect` [CP, Android]: loads a URL from the child in the top page without checking that a redirect had been blocked. Uses the frame's principal, so only a way around the framebusting protection.
- Extension pages may set `text/x-moz-place` by design, so they skip the dialog of finding 3 too.
- `Autoscroll:MaybeStartInParent` forwards arbitrary data of the child to the embedder's process; a conduit without a `recv` array makes filters throw for that tab; a child can reserve a future port id (all denial of service at most).
- `#localModeMappings[channel.URI.host]` is a plain object, so `http://constructor/` gets a 404 while DevTools is open.
- AutoplayParent uses `this.documentURI`, which doesn't exist (functional).

## Refuted, so that nobody repeats it

- WebsiteFilter and reader view redirects: AboutReader navigates to `about:reader?url=<new URL>`, which goes through `shouldLoad`.
- `view-source:view-source:` for WebsiteFilter: blocked in the test.
- Extension IDs like `constructor` with `id in ExtensionSettings`: `gIDTest` requires `@` or a GUID.
- `FormAutofillSync` passes whole records to `trace(...)`: `WBORecord.toJSON` copies only `data`, not the cleartext. FxA tokens are logged only if `identity.fxaccounts.log.sensitive` is set.
- `AgentMonitorItemParent` checks `documentURI`: the actor is limited to `privilegedabout`. `PromptParent` also requires the system principal.
- RemoteSettings `_mergeChanges` and `importChanges` could disagree about the verified data: same semantics.

## All bugs in the group

"Diff" means that I read only the diff. Otherwise I also read the current code around it.

| Bug | What it was | Result |
|---|---|---|
| 1709529 | child could turn on `watchedByDevTools` | complete, no variants found |
| 1968068 | slow scripts in the pdf.js sandbox not reported | not security (hang); diff |
| 2032343 | no prompt when an application connects for remote control | complete, no variants found |
| 2035996 | Marionette commands reach privileged contexts | complete, no variants found; not every `skipPrivilegeCheck` use checked |
| 2044525 | policy permissions miss the trailing-dot host | variant: see 1 |
| 2049342 | prefix sets used from two threads | complete, no variants found |
| 2054128 | no banner for a server that starts later | complete, no variants found (UI only) |
| 2054767 | ContentMeta trusted the child's URL | complete; weak lead |
| 2054896 | `--remote-allow-system-access` argument | complete, no variants found |
| 2057988 | duplicate conduit id | complete; variant: see 2 |
| 2058790 | reader mode URL handling on desktop | complete, no variants found; diff; the C++ `GetAboutReaderURL` and GeckoView not compared |
| 2058800 | unchecked mlGuess message | complete, no variants found |
| 2059367 | Nightly popup to start and stop the servers | complete, no variants found (UI only) |
| 2060235 | proxy context looked up by id only | complete; variant: see 2 |
| 2061257 | unexpected chunk length | complete; weak lead |
| 2061461 | login removal reachable from autocomplete | complete, no variants found |
| 2061470 | `__proto__` key lost from webRequest bodies | complete, no variants found (only caller) |
| 2062429 | port file for firefox-devtools-mcp | complete, no variants found (directory is 0700) |
| 2062551 | heap snapshot files for any child | complete for its case; weak lead |
| 2062600 | license text | not security |
| 2063463 | custom browser toolbox path | complete, no variants found |
| 2063467 | DevTools port opened without the pref | complete, no variants found (check is in the listener's constructor) |
| 2063539 | popup blocker and `_parent` with noopener | complete, no variants found (`WindowExists` does the lookup; the listed commit is only the test) |
| 2063572 | cleartext in sync logs | complete, no variants found (surveyed the other sync and FxA logs, not Rust's) |
| 2063652 | HTML in Local Mode listings | complete, no variants found |
| 2063658 | CORS headers for Local Mode | complete, no variants found |
| 2064034 | percent encoding in Local Mode | complete; weak lead |
| 2065402 | address bar icons decoded in the parent | complete for its case; weak lead |
| 2065556 | remote control UI refactoring | not security |
| 2065636 | error branches in `_importChanges` | complete, no variants found (Rust client not read) |
| 2065646 | WebsiteFilter and about:reader | complete, no variants found |
| 2066019 | `javascript:` bookmarks by drop | variant: see 3 |
| 2066063 | Local Mode with ports and invalid paths | complete, no variants found |
| 2066432 | `watchedByDevTools` on too long | complete, no variants found |
| 2066552 | flag lost on process swap | complete, no variants found |
| 2067188 | order of mirrored prefs | not security; diff |
| 2067531 | two DLLs missing from the packager | not examined beyond the diff, because it needs Windows |
| 2067618 | SmartFormFill calls without guards | complete, no variants found; diff (off by default) |
| 2067647 | wrong origin in the pointer lock warning | not examined, because it was seen in an earlier audit |
| 2068747 | `perUserDir` pref replaces the policy file | complete, no variants found (`alternatePath` also works on Nightly, as documented) |
| 2068952 | verification failures in `_importChanges` | complete, no variants found |
| 2069284 | wait time per list | complete, no variants found |
| 2070159 | Rust login store compares too few fields | complete, no variants found |
| 2070547 | guard sets not applied to activeTab | complete for its case; variant: see 1 |
| 2071356 | `Extensions.Uninstall` only once | complete, no variants found (the other `runOncePerModification` users are add-on installs, locales, toolbars and search engines, so a user can add back a removed search engine) |
| 2071645 | unescaped title in the identity icon's drag HTML | complete, no variants found |
| 2073382 | WebsiteFilter checked the wrong channel on redirects | complete, no variants found |
| 2073596 | DisableDeveloperTools left remote control on | complete, no variants found |
| 2074159 | null value discards all policies | complete, no variants found |
| 2074406 | about:reader unwrapping changed case | complete, no variants found |
| 2074620 | strings of a widget | not security |
| 2074654 | WebsiteFilter and object/embed | complete, no variants found |
| 2075147 | reveal password despite policy | complete, no variants found (all `passwordReveal` users listed) |

## Not covered

- RemoteSettings: the Rust client and attachments.
- Unread parent actors: MigrationWizardParent, ProfilesParent, AboutTabCrashedParent (all for `privilegedabout` or about: pages). Of the GeckoView actors, the delegate and selection ones.
- Bookmark HTML and JSON import: only skimmed. They import `javascript:` bookmarks without asking.
- HTML from strings: I listed the sinks in browser/ and toolkit/ and read the ones that looked reachable; Fluent arguments weren't surveyed.
- The end-to-end drag of finding 3 (needs a browser with a display), Windows and macOS code.
