# devtools-settings: variant analysis at HEAD (d126de8347ce, base 878c1c96d855)

None of the fork's own commits touches or weakens these fixes: `git log origin/main..HEAD` over devtools/, services/settings/, ext-devtools-network.js, WorkerDebugger.cpp and ContentParent.cpp lists only c06b1e091de0, 536bdb3a09e2, 932906e15e2f, 647edcfc9a0f, 78b56e4802f3 and dde322c812c3 (scroll metrics and an inspector shortcut).

"Reproduced" means a script in /tmp/secvar/work/devtools-settings/. xpcshell scripts: `./run.sh -f X.js`. Headless Firefox scripts: `cd e2e && python3 -I run.py X.js`. Both use the build in ~/tmp/ffperf/bin/b9; its copies of the files under test are byte-identical to HEAD where I compared them (RemoteSettings, protocol/Front.js, types.js, resource-command.js, socket.js, commands-from-url.js, DevToolsProcessParent.sys.mjs, fronts/object.js).

Attacker for the DevTools findings, unless stated otherwise: a compromised content process while a toolbox is open. Impact there is spoofing of what the toolbox shows, and requests with the user's data going to the attacker's process. I found no path from any of them to code execution in the parent process.

## 1. RemoteSettings startup bundle: the signature is checked over a different list than the one stored, so unsigned records are accepted

- **Rating:** CONFIRMED, reproduced (`bundle.js`).
- **Severity guess:** high-ish. It defeats content signatures, the only protection of RemoteSettings against a bad server or CDN, on fresh profiles, with no interaction. It needs a malicious server or CDN, or TLS interception.
- **Original fixes:** 2059124 (bb93538315dd: records were stored before their signature was verified), 2083345 (1eff6cb919dd: record IDs of odd types).
- **Variant:** `remoteSettings.pullStartupBundle`, services/settings/remote-settings.sys.mjs:316-332:

      await client.validateCollectionSignature(records, timestamp, metadata);
      ...
      await client.db.importChanges(metadata, timestamp, records, { clear: true });

  `canonicalStringify` (RemoteSettings.worker.mjs:32) drops the first of two records with one id, and then drops tombstones:

      if ((next && rec.id === next.id) || rec.deleted) {
        allRecords.splice(i, 1);

  `Database.importChanges` (Database.sys.mjs:169-170) deletes the tombstones first and then puts every record that isn't one.
- **Path:** the bundle carries the genuine signed records and metadata plus `{id:"evil", ...}, {id:"evil", deleted:true}`. The pair vanishes from the text that is verified; `evil` is stored. Output: `signature check: true over {... only "a" ...}`, then `get(): [a, {"id":"evil","v":"UNSIGNED"}]`. The bundle is pulled by `get()` with an empty DB and no packaged dump (RemoteSettingsClient.sys.mjs:603). The server chooses which collections are in it.
- **Refutation tried:** `_importChanges` isn't affected, as it verifies the output of `_mergeChanges`, which has the semantics of `importChanges`. `get()` doesn't verify again unless called with `verifySignature: true`. The next successful sync of the collection repairs it.
- **Fix:** `const merged = client._mergeChanges([], records);`, then verify and import `merged`. Or refuse duplicate ids in `canonicalStringify`.

## 2. An object grip from any target overwrites the form of any existing front

- **Rating:** CONFIRMED, reproduced in a headless Firefox (`e2e/res2.js`, `e2e/res3.js`).
- **Severity guess:** moderate. It undoes most of the actor ID series with one console message.
- **Original fix:** 2099278 (9b15416f99e7: fronts created or updated with actor IDs of another target). The check for existing fronts went only into `types.addActorType().read` (devtools/shared/protocol/types.js).
- **Variant:** `getAdHocFrontOrPrimitiveGrip`, devtools/client/fronts/object.js:389-401, a hand-written copy of that code, without the check and without a check of the front's type:

      const existingFront = conn.getFrontByID(packet.actor);
      if (existingFront) {
        existingFront.form(packet);

- **Path:** the compromised process sends `resources-available-array` from its own target with a console message whose `arguments` contain `{type:"object", actor:X, ...}`. `transformers/console-messages.js` calls the function for each argument. Results in the test, with the attacker in a cross-site iframe:
  - X = the page's target: `targetFront.url` became `https://bank.example/`, and `targetForm.consoleActor`/`inspectorActor` became IDs in the attacker's process.
  - X = `root` with `from: <attacker's target>`: `RootFront.form` does `this.actorID = form.from`, so `listTabs` and every later root request went to the attacker's process.
- **Refutation tried:** `getFront()` awaits `target.manage()`, so a forged `inspectorActor` with another process's prefix is rejected there. The forged URL, title and traits, and the redirected root front, aren't caught anywhere.
- **Fix:** in the `existingFront` branch, require `existingFront instanceof ObjectFront || LongStringFront`, and apply the same prefix check as types.js. Better: one shared `assertChildActorID(parentFront, actorID)` for both places and `Front.manage`.

## 3. Any content process can become the top-level target of any open toolbox

- **Rating:** CONFIRMED, reproduced in a headless Firefox (`e2e/inject.js`).
- **Severity guess:** moderate. The toolbox of tab A shows and talks to a document of tab B, under a URL that B chooses; what the user types in the console goes to B's process.
- **Original fixes:** 2096509 (44bb5fd76ab1: false top-level targets), 2102832 (f44f82a53b8a: window global of the form must belong to the sending process).
- **Variant:** `DevToolsProcessParent.#onTargetAvailable`, devtools/server/connectors/js-process-actor/DevToolsProcessParent.sys.mjs:125-185. It checks that the window global belongs to the sending process and is the top of *its* tab, but never that this tab is the one the watcher debugs. `isWindowGlobalPartOfContext` is only called in the content process (target-watchers/window-global.sys.mjs). The actor is registered with `safeForUntrustedWebProcess: true`, so every content process has it. `watcherActorID` and the prefix are in `sharedData`.
- **Path:** `targetAvailable` → `watcher.notifyTargetAvailable` → `WatcherFront._onTargetAvailable` → `TargetCommand._onTargetAvailable`, which destroys all existing targets and switches. Output:

      inspected tab: process 6, attacker tab: process 7
      before: top-level target: .../inspected (…watcher2.process6//windowGlobalTarget2)
      after:  top-level target: .../inspected?faked (…watcher2.process7//windowGlobalTarget1)
      the inspected page's own target destroyed: true

- **Refutation tried:** looked for `browserId`/`sessionContext` in the file: only the bfcache messages use `browserId`. The two backed-out patches (finding 10) don't add the check. Worker, process and content-script targets can be injected into a foreign toolbox the same way.
- **Fix:** after the process check: `if (!isWindowGlobalPartOfContext(windowGlobal, watcher.sessionContext, {acceptUncommitedInitialDocument: true})) throw`. Take `url` and `title` from the window global. Navigations and popups need a test, as the reverted patches failed in a target-switching test.

## 4. The actor ID check of 2099278 rejects a promise that nobody awaits, so new fronts with foreign actor IDs still work

- **Rating:** CONFIRMED, reproduced (`manage.js`, and in a headless Firefox `e2e/res2.js`).
- **Severity guess:** low to moderate (requests are sent to actors of the parent process or of other processes; the replies are lost).
- **Original fix:** 2099278, 9b15416f99e7.
- **Variant:** `Front.manage` (devtools/shared/protocol/Front.js:135) is `async`, so its `throw` at line 161 only rejects the returned promise. These callers ignore the promise and go on with the front: types.js:352 (then `return front` at :370), object.js:47 (constructor of `ObjectFront`), object.js:409 (long strings), thread.js:246 (sources), watcher.js:74 (targets).
- **Path:** a console message with an object whose actor is `server0.conn0.someParentActor7`; the user expands it. The error is logged ("can't manage … because of prefix mismatch"), and the client sends `{"type":"prototypeAndProperties","to":"server0.conn0.someParentActor7"}` and `release`. The `domwalker` and `cookies` types behaved the same.
- **Refutation tried:** the front isn't registered in the pool, so replies aren't delivered to it. Only `getFront()` (types.js:579-581) awaits, so target-scoped fronts are covered. The method name is fixed by the front's type, which limits what can be asked of a foreign actor.
- **Fix:** do the check in a synchronous function that `manage`'s callers can't ignore: make `manage` non-async up to `super.manage(front)`, or call a synchronous `assertActorIDPrefix` in types.js, object.js, thread.js and watcher.js before creating the front.

## 5. A target can update, redirect and destroy the resources of other targets

- **Rating:** CONFIRMED, reproduced in a headless Firefox (`e2e/res.js`; unit version `update.js`).
- **Severity guess:** moderate. The value of a cookie the user edits, HttpOnly ones included, goes to a cross-site process.
- **Original fixes:** 2096509, 2099278, 2102338 (packets and forms of one target impersonating another).
- **Variant:** `ResourceCommand._onResourceUpdated`, devtools/shared/commands/resource/resource-command.js:881-889, looks the resource up by type and id only:

      const existingResource = this._cache.get(cacheKey(resourceType, resourceId));
      ...
      Object.assign(existingResource, resourceUpdates);

  `_onResourceDestroyed` (:925) is the same, and `_onResourceAvailableArray` (:695-697) keeps a `targetFront` that the packet itself brings.
- **Path:** an evil iframe sends, from its own actor, an update for `cookies-<browsingContextID of the page>` with `resourceUpdates: {actorID: <its own target>}`. The cached resource is the live front of the page's cookie store, so its `actorID` changes from `server0.conn0.cookies4` to the attacker's, and `editItem({host, oldValue, newValue, items})` goes to the attacker's process.
- **Refutation tried:** the packet's `from` is honest, so the transport check passes. The id is predictable: a content process knows the browsing context IDs of its tree. `nested-update-processors/stylesheet.js` validates its paths.
- **Fix:** when the event comes from a target (not from the watcher), ignore it unless `existingResource.targetFront === targetFront`; always overwrite `resource.targetFront`; drop `actor`, `actorID`, `targetFront`, `resourceId` and `resourceType` from `resourceUpdates`.

## 6. The packet prefix check exists only in the JSActor transport

- **Rating:** CONFIRMED, reproduced (`transport.js`).
- **Severity guess:** moderate where these transports are used.
- **Original fixes:** 2096509 (1b93e1b23dd3: packets impersonating another prefix), 2100574 (543bdf2cff45: JSON only), 2102832 (form checks).
- **Variant:** `ChildDebuggerTransport.receiveMessage` (devtools/shared/transport/child-transport.js:63) and `MainThreadWorkerDebuggerTransport._onMessage` (worker-transport.js:52) pass any packet on. Their users are server/connectors/content-process-connector.js:51, frame-connector.js:78 and worker-connector.js:203. The forms that arrive with them (`debug:actor`, `debug:content-process-actor`, `workerTargetForm`) aren't validated either.
- **Path:** a compromised process sends `{from:"root", type:"forwardingCancelled", prefix:""}`; the client purged all fronts, `root` included, over the worker and the child transport. The JSActor transport threw as intended. Packets can also claim to come from any parent-process actor.
- **Reachability:** opening about:debugging's "This Firefox", or a worker toolbox (`RootFront.listAllWorkerTargets` → `getTarget()` for every content process → `connectToContentProcess`); WebExtension devtools commands (`TabDescriptor.getTarget` → `connectToFrame`); shared and service workers of other processes (`connectToWorker`). A normal tab toolbox uses the JSActor transport.
- **Fix:** move the check into `DevToolsServerConnection.setForwarding` or a helper that all three transports use, with `prefix + "/"`; check every `actor`/`*Actor` of the forms against the prefix.

## 7. A newer changeset plus an unreachable certificate chain makes the client drop good local data

- **Rating:** CONFIRMED, reproduced (`chain.js`).
- **Severity guess:** moderate. Blocking one host (that of `x5u`) while a collection has an update is enough to empty it or put it back to the packaged dump; no forged content needed. Together with a malicious server it allows a rollback.
- **Original fix:** 2065762 (091c5c2546e2: don't roll back if the local signature is invalid or missing). It fixed only the branch for stale changesets.
- **Variant:** `_importChanges`, services/settings/RemoteSettingsClient.sys.mjs:1416-1438. When the new data fails to verify, local data is verified; a `CertFetchError` there is swallowed, `localTrustworthy` stays false, and `await this.db.clear()` runs.
- **Path:** output: `newer changeset, chain unreachable → threw CertFetchError; DB: timestamp=null, EmptyDatabaseError`. After that, a stale changeset (222 after 333) is accepted.
- **Refutation tried:** the comment shows that the fallback is deliberate, but it contradicts 2065762, whose stale branch keeps local data in the same situation (also tested: correctly ignored). `_fetchCertChain` fetches the chain each time; only the ordinary HTTP cache could still hold it, which I didn't check.
- **Fix:** use the `localSignatureMismatch` test of line 1371 here too: clear only on a real signature mismatch; otherwise keep the data and rethrow.

## 8. Startup bundle: no rollback check, and clients are registered from unsigned metadata

- **Rating:** CONFIRMED, both reproduced (`chain.js`).
- **Severity guess:** moderate (needs a malicious server or CDN).
- **Original fixes:** 2065762, 2067560 (2be10af73187: bucket and collection are part of the signed payload).
- **Variant:** remote-settings.sys.mjs:293-332.
  - (a) `importChanges(..., {clear: true})` never compares `timestamp` with `client.db.getLastModified()`. An old, validly signed changeset replaced newer data (333 → 222). The bundle holds many collections, so one client with an empty DB triggers it for all of them. The bound is the validity of the old signing certificate.
  - (b) `RemoteSettings(collection, {bucketName, signerName})` runs before verification and stores the client in `_clients`, keyed by collection name only. `{metadata:{bucket:"main", id:"onecrl"}}` failed verification, but a later `RemoteSettings("onecrl", {bucketName:"security-state", ...})` returned a client for `main/onecrl` with the default signer. For that session the consumer reads an empty collection.
- **Fix:** (a) skip a changeset that isn't newer than the local timestamp; (b) build the client without registering it, or skip the changeset when a registered client has another bucket.

## 9. Loading a packaged dump keeps the old signature, which switches off the rollback protection

- **Rating:** CONFIRMED, reproduced (`dump.js`).
- **Severity guess:** low to moderate (malicious server, after a Firefox update that ships a newer dump).
- **Original fixes:** 2065762, 2059124.
- **Variant:** `importDumpIDB`, services/settings/RemoteSettings.worker.mjs:133, replaces records and timestamp and leaves the collection's metadata. The old signature no longer matches, so `_importChanges` says "CDN served staled data, but local data is corrupted, import anyway". Output: 200 (dump) → 150, with a record of the dump left mixed in.
  Sibling with 2059124's mistake: `maybeSync`, RemoteSettingsClient.sys.mjs:902, does `await this.db.importChanges(metadata)` before `validateCollectionSignature` at :909, and skips validation when the dump was just loaded. Junk metadata from the server is stored and has the same effect later.
- **Fix:** delete the metadata entry in the transaction of `importDumpIDB`; in `maybeSync`, validate before storing.

## 10. The fixes of 2105883 and 2105889 are backed out and not relanded

- **Rating:** CONFIRMED (git and HEAD).
- **Severity guess:** as upstream rated them.
- 2105883: landed 2d656d62319e, reverted a0b397ca996c. 2105889: landed 89ced07eb86e, reverted 48134d87123b. All on 2026-12-18, "for causing bc failures @ browser_ext_devtools_inspectedWindow_targetSwitch.js". The other bugs of the group are in: 2054633, 2102832 and 2103365 were relanded.
- Open at HEAD in DevToolsProcessParent.sys.mjs: `actor` and `*Actor` IDs of a form aren't checked; non-frame targets may claim any `browsingContextID`/`innerWindowId`, and `WatcherFront.getWindowGlobalTarget` returns them; `#onTargetDestroyed` (:237) trusts any watcher ID and form, so one process can destroy the targets of another; the bfcache messages (:447, :460) accept any browsing context and throw on an unknown one.
- **Fix:** apply both patches to the fork with that test fixed, or wait for the reland. They don't cover findings 2-6.

## 11. about:devtools-toolbox: `port` defeats the loopback check, and `type=worker` or `remoteId` skips the confirmation

- **Rating:** CONFIRMED: the port part is reproduced (`ws.js`, `wsserver.py`); the rest by reading.
- **Severity guess:** low. Web content can't open the URL; the user has to paste it. That was also the case for the original bugs.
- **Original fixes:** 2076290 (83ea3bfea434: only loopback hosts), 2100570 (675930dbb335: confirm before using the URL).
- **Variant:** `DebuggerSocket` builds its URL from strings, devtools/shared/security/socket.js:146:

      const s = new WebSocket(`ws://${host}:${port}`);

  `clientFromURL` (devtools/client/framework/commands-from-url.js:173-182) checks only `host`. With `?type=worker&id=x&host=localhost&port=1@127.0.0.2:9777&ws=1`, `localhost:1` becomes the user info and the connection goes to 127.0.0.2:9777. The test server received the WebSocket handshake and the client's `connect` request; the same URL with `host=127.0.0.2` was refused.
  In toolbox-init.js (:168, :201-203), `type=worker` never asks for confirmation, so nothing stops this URL. Any `remoteId` skips both the confirmation and the `devtools.chrome.enabled` check for `type=process`; `remoteId=this-firefox-this-firefox` names the local client while about:debugging is open (`remoteClientManager.setClient`, reducers/runtimes-state.js:111), so it opens a parent-process toolbox without a prompt.
- **Fix:** parse `port` with a strict integer check in `clientFromURL`; ask for confirmation whenever `host`/`port` is given; treat a `remoteId` of type `this-firefox` as no `remoteId`.

## 12. "Copy as cURL (Windows)" runs commands when pasted into PowerShell

- **Rating:** LIKELY. The generated text is confirmed (`curl.js`); I had no PowerShell to run it in.
- **Severity guess:** low to moderate, the same user steps as 2103365: copy a request that the page chose, then paste it.
- **Original fix:** 2103365 (ee78e8814f07: control characters let a paste into cmd.exe escape the quoting).
- **Variant:** `escapeStringWin`, devtools/client/shared/curl.js:477, escapes for cmd.exe only. For the URL `https://e.example/?$(calc)` the output is:

      curl.exe ^"https://e.example/?^$(calc)^"

  In PowerShell `^` is an ordinary character and `$(calc)` inside a double-quoted part is evaluated. URLs keep `$()` unescaped, so a plain request is enough. e477ad934689 (bug 1976589) removed the escape of `$` and the backtick that was there "so commands do not get executed e.g $(calc.exe)", and changed `curl` to `curl.exe`, which also works in PowerShell. The menu says only "(Windows)", and Windows 11 opens PowerShell by default.
- **Refutation tried:** a separate "Copy as PowerShell" exists, and upstream meant this item for cmd only, so they may call it intended.
- **Fix:** label it "Copy as cURL (cmd)". Also escape `(` and `{` with `^`: cmd removes the `^`, and PowerShell then sees `$^`, not `$(`. A `"` in a header or body still ends the string in PowerShell, so the label is the real fix.

## Checked and found fine

- curl.js for POSIX shells: a string with quotes, `$()`, backticks, `!`, ESC, C1 and newlines came out literally in bash, zsh, dash 0.5.13 and busybox (`posix.js`); fish refuses it with a syntax error. Method, header names, URL and body all pass through the escaper; the unquoted case is only `[a-zA-Z-]+`.
- powershell.js: URL, method, header names and values, cookies and body are all escaped; smart quotes and control characters become `$([char]N)`.
- Copy as fetch / use as fetch: every field goes through `JSON.stringify`. HAR: JSON.
- 2067560: the payload uses the client's own bucket and collection; the timestamp is bound in its string form.
- JSProcessActor prefixes end in a slash, so they have no prefix collisions. `TargetCommand` rejects unknown target types.
- 2054633: `rpc` is closed for out-of-process workers, and id, type, principal and window id are validated on registration.

## Weak leads

- `Front.manage` and types.js cut the prefix before the last `/`, without a trailing slash: `child7` matches `child70`, `workerDescriptor5` matches `workerDescriptor55`. For a parent front without `/` (WatcherFront, WorkerDescriptorFront) the prefix is empty and the check passes everything.
- cmd.exe takes at most 8191 characters per line. If a pasted body line longer than that loses its trailing `^`, the next line of the body would run as a command, and `calc.exe` needs no escaping. Needs one test on Windows: POST body of 9000 `A`, newline, `calc.exe`, newline.
- Windows: a body with U+FF02 (fullwidth quote) could split arguments if the system's curl.exe converts its command line to the ANSI code page. Not verified.
- curl.js takes header names from a multipart body: `-H '@/path: x'` makes curl read a file of that name; on Windows a UNC path could trigger an SMB connection. The name must contain `: `.
- `bypassActorIDCheck` (cookies, extensionStorage, indexedDB) also applies to resources that content targets send, not only to the watcher's.
- `RemoteWorkerDebuggerParent::RecvAddWindowID` accepts any window id for shared workers.
- `updateDomainSessionDataForServiceWorkers(actor.url)` in watcher.js uses the URL from the content process, so a target can choose which host's service workers get debugged.
- `Downloader.cacheAll()` stores bundled attachments with the bundle's unsigned meta.json. The only current user checks the hash.
- Rust client (application-services, remote_settings/src/client.rs): data is inserted before verification, a bad signature only logs a warning, and the bucket comes from unsigned metadata. A TODO there says enforcement is planned.
- curl.js, not security: `{a,b}` in a query isn't percent-encoded and curl globs it; `--globoff` is only added for brackets.

## Bugs of the group

| Bug | What it was | Result |
|---|---|---|
| 1436464 | extensions' devtools.network API ignored canAccessDocument | complete, no variants found; `onNavigated` not verified |
| 2054633 | out-of-process workers could register forged debuggers and have the parent fetch for them | complete; same connector, see 6 |
| 2054747 | staging ads prefs set from the content process | not examined beyond the diff |
| 2059124 | records stored before their signature was verified | variant: see 1, 9 |
| 2065762 | rollback when the local signature is invalid or missing | variant: see 7, 8, 9 |
| 2067560 | bucket and collection not in the signed payload | complete; client registration, see 8 |
| 2076290 | about:devtools-toolbox could connect to any host | incomplete: see 11 |
| 2083345 | record ids of odd types | variant: see 1 |
| 2096509 | false top-level targets, impersonated packets, unknown target types | variant: see 3, 5, 6 |
| 2096510 | test only | not security; read |
| 2099278 | fronts with actor IDs of another target | incomplete: see 2, 4 |
| 2100570 | no confirmation for about:devtools-toolbox | incomplete: see 11 |
| 2100574 | non-JSON values in JSActor messages | variant: see 6 |
| 2102338 | targets with an unexpected prefix | complete for JSProcessActor; see 6 |
| 2102832 | forms of frame targets not validated | incomplete: see 3; variant: see 6 |
| 2103365 | control characters in Copy as cURL (Windows) | complete for cmd short of the weak leads; variant: see 12 |
| 2105883 | actor IDs in target forms | backed out: see 10 |
| 2105889 | forged destroy and bfcache messages | backed out: see 10 |

## Not done

- Windows behaviour (12 and three weak leads) can't be tested here.
- Findings 2-5 were tried against a tab toolbox only, not the Browser Toolbox or a remote runtime.
- `domnode#actorid` and `domstylerule#actorid` return an existing front unchecked; I didn't trace what a wrong one does.
- Newtab (2054747) and `devtools.network.onNavigated` (1436464): see the table.
