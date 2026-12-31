# devtools

Working copy ~/tmp/ffperf-wk/sec-devtools, branch `sec`.

## Findings (all 12 confirmed)

- 1 (records of the bundle stored without a signature): fixed, 900268113974. The bundle's changes are merged as _importChanges() does it, and that list is both verified and stored.
- 2 (grip that updates an unrelated front): fixed, e326fa75a808.
- 3 (targets of other tabs): fixed, fe8414766e17. The parent process checks the document with the same helper as the content process; top level targets must be in the debugged browser element. Dedicated workers go by their document; with dom.worker.remoteDebugger.enabled (on in Nightly builds, so on here) the parent process itself sends the worker targets, so there the document may run in another process. url and title of a target still come from the content process: about its own document it can lie anyway.
- 4 (actor ID check of new fronts): fixed, c3f3eafebc73, with the weak lead about prefixes. f720875dcd25 adds the check for existing fronts named only by ID (`domnode#actorid`, `domstylerule#actorid`), which the finding left open.
- 5 (updates of other targets' resources): fixed, fb0347bc4219, with the weak lead about bypassActorIDCheck.
- 6 (prefix check only in one transport): fixed, ed0dd145493c. Forms and JSON values are checked for the message managers too.
- 7 (local data dropped when the certificate chain can't be fetched): fixed, 2e42a85c6150.
- 8 (bundle registers clients, and replaces newer data): fixed, fa5c4a532458 and 03346750a024.
- 9 (stale signature after a dump): fixed, 91df5880e4b4, and its sibling in maybeSync() d1c4b4e04cb4.
- 10 (backed-out patches): relanded, 8780fcca3565 and 9d7726834b21, repaired in c3f2cb5c1ff6. What the failing test needed: the devtools API of extensions gets its top-level target from TabDescriptor.getTarget() → connectToFrame(), so DevToolsProcessParent doesn't know that target. The patches dropped its destroy message, and after a data: → example.com navigation (bfcache keeps the old message manager alive) `inspectedWindow.reload()` still went to the old target.
- 11 (about:devtools-toolbox): fixed, c71d96b909a1.
- 12 (Copy as cURL (Windows) in PowerShell): fixed, f927a38d2313. Bug 1976589 removed the PowerShell escapes on purpose, since they broke cmd.exe, and a quotation mark escaped for cmd.exe always ends the string in PowerShell: so the label is the fix ("Copy as cURL (cmd)", new string ID). `$(` also gets a `^`, which cmd.exe drops.

## Weak leads fixed

- Header names from a multipart body that start with @ in Copy as cURL: 694df034214c.

## Weak leads left

- cmd.exe's limit of 8191 characters per line, and U+FF02 in curl.exe's arguments: need Windows.
- RemoteWorkerDebuggerParent::RecvAddWindowID: real, but shared workers legitimately have windows of other processes, so the check would have to compare with what RemoteWorkerController knows. Only DevTools reads these IDs. Not small.
- updateDomainSessionDataForServiceWorkers(actor.url): only the process with the tab's own top-level document can still send this. Left.
- Downloader.cacheAll(): its only user checks the hash. Left.
- Rust client: vendored. Left.
- `{a,b}` in URLs for curl: not security. Left.

## New, not fixed

- A target can still list its own look-alike resources: a localStorage resource whose `hosts` names another origin (the storage panel finds the front by host), or an available resource with the resourceId of another target, which takes over the entry in ResourceCommand's cache. Read only.
- layout.js: `getFrontByID` of the container nodes in a layout form isn't checked. It only selects which node is highlighted.
- Service worker targets of a tab toolbox can't be tied to a process or document, only to the host.
- An attacker who also controls the x5u host of RemoteSettings can serve a parseable but wrong chain, which counts as a signature that doesn't match, so the local data is still dropped then.
- Profiles that already have the metadata of older data next to a newer dump stay like that until the next change of the collection.
- Functional: DebuggerSocket makes `ws://::1:port` without brackets.

## Tests

Unchanged build: `ipc`. Mine: `sec-devtools` (JS is linked into the objdir, so all commits are in it). A last build of the finished branch, in a fresh copy on aclank (log: ~/tmp/ffperf-wk/sec-devtools-final.build.log there): "exit 0"; it installs the new module and lists the new test files.

- Every new test task was run alone on the old sources and fails there, except test_corrupted_local_data_is_cleared and test_front_with_related_actor_id, which check on purpose that the old behaviour stays. test_destroy_of_target_created_by_descriptor and test_targets_of_other_tabs were run with only the two relanded patches applied, and time out there.
- devtools/shared and devtools/server (browser and chrome): all pass on both builds (10798 checks on the unchanged one). My checks' messages occur in the log only for the messages that the new tests forge.
- xpcshell, devtools: all pass on both builds. services/settings: only test_success_with_partial_list fails, on both builds.
- devtools/client/{aboutdebugging,application,dom,framework,storage,styleeditor,debugger} and the devtools tests of browser/components/extensions: only failures that the unchanged build has too, plus browser_aboutdebugging_addons_debug_storage.js and browser_storage_cache_navigation.js once each; these two then passed 6 of 6 times on both builds. Somebody stopped this run near its end (SIGTERM), so a few styleeditor and debugger files are missing.
- webconsole/test/browser: only failures that the unchanged build has too.
- netmonitor: browser_net_simple-request-data.js fails on both builds (one header more than expected). browser_net_copy_headers.js failed once in the full run, because an Authorization header was left over from an earlier test in the same browser; alone it passes on both.
- inspector (873 files): browser_rules_edit-value-after-name_04.js times out on both builds. browser_flexbox_accordion_state.js hung once while re-opening the toolbox, without any error in the log and while aclank was overloaded; then it passed 25 of 25 times on each build. browser_rules_inherited-element-backed-pseudo-elements.js failed once (the rule view lacked the ::picker(select) rules), then passed 6 of 6 times on my build and once on the unchanged one.
- None of these logs has a message of my checks, apart from the ones that the new tests cause.
- Not run: responsive, accessibility, memory and client/shared mochitests.
- Browser tests of the Browser Toolbox need an X server for the second process ("no DISPLAY environment variable specified"), so they time out on both builds with --headless. With Xvfb on aclank they pass on my build, but for browser_browser_toolbox_shouldprocessupdates.js, which is about an environment variable (not compared with the unchanged build under Xvfb).
- browser_target_command_service_workers.js failed 2 of 8 times on my build and never on the unchanged one. It is a race in the test: it doesn't wait until the service worker is registered. In both failures the process for service workers was launched only after the test had counted the targets, so no message could have been refused.

# Review round

Working copy ~/tmp/ffperf-wk/sec-devtools, branch `rev` on 52d2dca9e088, for the commits d1c4b4e04cb4..4f02589d3eb4 on prime.

## Fixed

- connectToWorker: 5828cd9ff8b2. A form with foreign actors rejects the promise, so that a paused worker is released; type, URL, name and document of a worker come from its WorkerDebugger instead of its reply. bee1144272f3: only workers from the parent process may belong to a document of another process, frames may not.
- Documents in the bfcache: ca199b700344. Every target with a document (also a dedicated worker) needs `windowGlobal.isCurrentGlobal`.
- A dedicated worker in an add-on toolbox: 1e32113d8ea0. Any content process could add one.
- Resources: 3baa8c83a5dd. The emitter is part of the cache key, so nobody can replace, update or destroy the entry of another target or of the watcher, and local storage etc. with equal resourceIds no longer overwrite each other. Resources with an `actor` of another process are refused. The test's part about cookies never ran before its assertion; it does now.
- Existing fronts: a7f063530ac3 (a form of another actor type could rewrite the form of the process' own target, including isTopLevelTarget), 38bc6b7db508 (node IDs in layout and animation forms), b86ae1de6542 (a grip with a `typeName` counted as a front and skipped all checks).
- Copy as cURL: 87e766d9d7ae. Names that aren't HTTP tokens are skipped, so control characters before the @ no longer help.
- about:devtools-toolbox: 18512e5dc35c (a URL with a port always asks), fe5a843ab309 (the reload test in official builds), 6ca4c7dafbf5 (name of the pref in the error page; older).
- `inspectedWindow.eval("0n")` never got an answer since ed0dd145493c: ff5d94dfe902. Now an error like for `1n`; before that commit the extension got 0n.
- The Fluent migration of the renamed cURL string: 48167a5dd3ef. Found by reading; `mach fluent-migration-test` wasn't run, as it needs a clone of the translations.

## Real, left

- connectToFrame and connectToContentProcess still ignore a form with foreign actors, so that promise stays pending. A process can also just not answer; an honest one never sends such a form.
- Look-alike resources: consumers such as the style editor look for a resource by its resourceId only, so a target can still show or remove a resource with the ID of another one there. Read only.
- `loadItemProperties()` of the object inspector looks up a front by the ID in a nested grip. The target it knows may be the default one, so a check could break honest use.
- `StyleRuleFront.element` isn't checked, but nothing uses it.
- Service and shared workers in a toolbox can't be tied to a document.
- The confirmation page doesn't show which host it will connect to. This needs new strings.
- A form without targetType is dropped silently, as no such type is watched; the check for it further down is never reached.
- bfcache events are resolved against the current document of the browsing context, and tab.js reads the process ID after an await: narrow races, and never the wrong process for the first one.
- Headers in the preamble of a multipart body are copied as -H (older), ports out of range and `::1` without brackets only fail later (older).

## Wrong or not worth it

- A made-up `remoteId` together with a port doesn't get around the confirmation: commandsFromURL throws for unknown remote IDs and never uses the port.
- assertJSON: values it can't walk (cycles) are still refused. A missing actor or null packet only throws a bit later.
- Duplicate lists of types, a second prefix check in JsWindowActorTransport, wording.
- "RecvAddWindowID" above is obsolete for dedicated workers: ValidateDebuggerInfo checks their windows now.

## Tests of the review round

Build from sec-final: "exit 0". The tests ran on the working copy that then became the 14 commits (same content; the intermediate commits weren't built).

- New tests on the old code: each fails, except that the assertion about a resource with an `actor` of another process is never reached there. For protocol.js and the bfcache, with only the one source file reverted. The reload test fails on the old test file with local-tab-debugging=false.
- Pass: test_connectors_actor_ids.js, test_curl.js, shared/protocol xpcshell; browser_transport_checks.js; commands/{target,resource,inspected-window}; the three about-devtools-toolbox tests; browser_net_curl-utils.js, browser_net_copy_as_curl.js; inspector/{flexbox,grids,animation}.
- Only failures that the unchanged build has too: rules part 1 (browser_rules_edit-value-after-name_04.js), storage (browser_storage_indexeddb_hide_internal_dbs.js), styleeditor (browser_toolbox_styleeditor.js), devtools tests of browser/components/extensions (none), and a sample of webconsole, debugger and accessibility (browser_webconsole_worker_promise_error.js, 4 of 4 on both).
- My checks' messages are only in the log of browser_transport_checks.js, where the test causes them. No "Processing error".
- Not run: Browser Toolbox (needs X), rules part 2, the rest of webconsole, debugger, netmonitor and framework.
