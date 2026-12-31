# dom-markup-workers

All file and line references are for `/home/at/tmp/secaudit4-src` (prime 11a6f5f59bd1). Reproducers are in `/home/at/tmp/secaudit4/work/dom-markup-workers/`.

Four new findings, all low or low to moderate, all reproduced. None needs a compromised process. I found no new memory-safety hole in this group.

## 1. A deferred form submission skips the page's CSP `form-action`

**CONFIRMED** (reproduced in the optimized browser). Severity: low to moderate. It bypasses a CSP directive, but needs script in the page.

- Original fix: bug 2054643, 4c4884ab7907 (tests c087b87fdee8, bug 2059554). A submission that is built in one document and sent from another now gets the sandbox flags checked again in `SubmitSubmission`. Comment 0 of the bug says "with no sandbox or CSP re-check"; only the sandbox half was fixed.
- Variant: `HTMLFormElement::SubmitSubmission`, dom/html/HTMLFormElement.cpp:793:

        if (doc->GetSandboxFlags() & SANDBOXED_FORMS) {
          return NS_OK;
        }

  `form-action` is checked only in `HTMLFormSubmission::GetFromForm`, dom/html/HTMLFormSubmission.cpp:825-841, when the submission is built, with the policy of the document that the form is in at that time:

        nsCOMPtr<nsIContentSecurityPolicy> csp =
            PolicyContainer::GetCSP(aForm->GetPolicyContainer());

  This is the only use of `FORM_ACTION_DIRECTIVE`. Documents from `createHTMLDocument()` (and DOMParser, `createDocument()`) have no policy container, so there is no check for them.
- Path: a page with `Content-Security-Policy: form-action 'none'` makes a data document with a form and a submit button and calls `button.click()`. `LegacyPreActivationBehavior` -> `OnSubmitClickBegin` sets `mDeferSubmission`. The click listener calls `form.submit()` -> `DoSubmit` -> `BuildSubmission` -> `GetFromForm` (no CSP) -> `mPendingSubmission`. The listener then does `document.body.appendChild(document.adoptNode(form))`. After the click `EndSubmitClick` -> `FlushPendingSubmission` -> `SubmitSubmission` -> `nsDocShell::OnFormSubmit`: the POST is sent.
- Reproducer: `timeout 60 python3 srv1.py`. A normal `submit()` in the page is blocked (0x805a0061); the server receives `POST /deferred` with the body.
- Refuting: a page with script can navigate by GET anyway, since CSP has no working directive for that; a POST with a body to a forbidden target is what `form-action` alone prevents. The upgrade of `http:` actions by `upgrade-insecure-requests` (`GetActionURL`) is decided in the old document too.
- Upstream: same code in origin/main.
- Fix: move the CSP check of `GetFromForm` into a function and also call it in `SubmitSubmission`, next to the sandbox check. Or drop `mPendingSubmission` in `NodeInfoChanged` when the form changes its document, which would cover both checks and the upgrade.

## 2. PushManager.permissionState() in a worker tells an embedded site its first-party permission

**CONFIRMED** (reproduced in the optimized browser). Severity: low, one state (granted, denied or prompt) of the frame's own origin crosses the partition.

- Original fix: bug 2059053, fb6dbd6ed51d: a worker in a cross-site frame could get the first-party push subscription. `GetSubscriptionRunnable` now checks that the partition key is empty.
- Variant: `PermissionStateRunnable::Run`, dom/push/PushManager.cpp:347, in the same file, has no such check. Comment 3 of the bug names this class too.

        nsresult rv =
            GetPermissionState(mProxy->GetWorkerPrivate()->GetPrincipal(), state);

  `GetPrincipal()` of a dedicated worker is the unpartitioned principal.
- Path: a cross-site frame registers a service worker, starts a dedicated worker, and that calls `(await navigator.serviceWorker.getRegistration(url)).pushManager.permissionState()`.
- Reproducer: `timeout 110 python3 srv3.py`. With the first-party permission set to allow, the dedicated worker in the frame gets "granted", with block "denied", with nothing "prompt". In the same frame, `Notification.permission` and `navigator.permissions.query()` always say "denied", in the page and in the worker, and `permissionState()` in the page and in the service worker always says "prompt" (their principal is partitioned).
- Upstream: same code in origin/main.
- Fix: the same condition as in `GetSubscriptionRunnable` (partition key of `GetEffectiveStoragePrincipal()` not empty -> `PermissionState::Denied`), best inside one helper that takes the `WorkerPrivate`.

## 3. formData() splits quoted names at semicolons, so a file's name can choose the form field

**CONFIRMED** (reproduced in the optimized browser). Severity: low, a parser differential that needs a site that reads multipart bodies with `formData()`, e.g. in a service worker.

- Original fix: bug 2063814, 641d322ce937: `SplitMimetype` got quoted strings wrong, so Firefox saw another media type than a correct parser.
- Variant: `FormDataParser::ParseHeader`, dom/base/BodyUtil.cpp:125, doesn't know quoted strings at all:

        for (const nsACString& token :
             nsCCharSeparatedTokenizer(headerValue, ';').ToRange()) {

  The last `name=` or `filename=` wins, wherever it is.
- Path: Firefox writes `Content-Disposition: form-data; name="upload"; filename="a.txt; name=isAdmin"` for a file called `a.txt; name=isAdmin`; it escapes only quotes and line breaks, which is right. `new Response(formData).formData()`, or `event.request.formData()` in a service worker that handles an upload, then returns the file under the key `isAdmin` and with the name `a.txt`. A name like `holiday; filename=photo.html` changes the extension of the file.
- Reproducer: `timeout 60 python3 fd.py`.
- Refuting: no memory problem; reads stay inside the string. The attacker must get the user to upload a file with such a name. Independent of security, every file name with a semicolon is cut off, and `%22` in names isn't decoded back to a quote.
- Upstream: same code in origin/main (`BodyUtil.cpp:126`).
- Fix: read `name` and `filename` with a parser that knows quoted strings (`nsMIMEHeaderParamImpl::GetParameterHTTP`, or a split outside of quotes that takes the first one), and decode `%0A`, `%0D` and `%22`.

## 4. Extension module loaders: a cancelled import() is resumed after its import was cleared

**CONFIRMED** (reproduced in the debug browser, assertion in ModuleLoaderBase.cpp and signal 11 of the content process). Severity: low. A release build dereferences a fixed non-canonical address (read, not run in a release build), and it needs an extension that imports modules in a content script.

- Original fixes: bug 2058615, 076865575a6c (an import callback that came at the wrong time), and part 4 of bug 2061080, ee267c39b065, which orders the same two steps correctly in `ModuleLoaderBase::Shutdown`.
- Variant: `ScriptLoader::CancelAndClearScriptLoadRequests`, dom/script/ScriptLoader.cpp:2353-2360:

        if (mModuleLoader) {
          mModuleLoader->CancelFetchingModules();
          mModuleLoader->CancelAndClearDynamicImports();
        }
        for (ModuleLoader* loader : mWebExtModuleLoaders) {
          loader->CancelAndClearDynamicImports();
        }

  The loaders of extensions don't get `CancelFetchingModules()`, so `mFetchingModules` keeps a `LoadingRequest` whose `mWaiting` contains the cancelled import.
- Path: a content script does `import(a.js)`, where `a.js` statically imports `c.js`, and then `import(c.js)` while `c.js` is still being fetched; the second import waits for the first fetch. The page removes the frame. `ModuleLoaderBase::Cancel` clears the payload of the waiting import. The fetch of `c.js` isn't cancelled; when it ends, `OnStreamComplete` -> `HandleLoadError` -> `OnFetchComplete` -> `ResumeWaitingRequests` -> `ResumeWaitingRequest` -> `OnFetchFailed` (assertion `!aRequest->mPayload.isUndefined()`) -> `JS::FinishLoadingImportedModuleFailed`, which does `&payloadArg.toObject()` on undefined (js/src/vm/Modules.cpp:235).
- Reproducer: `timeout 110 python3 ext1.py /home/at/tmp/secaudit4/ffdbg/firefox 50,200,600`, first try.
- Refuting worse: the value is always `undefined`, so the address is fixed; the page controls only the time.
- Upstream: same code in origin/main.
- Fix: call `loader->CancelFetchingModules()` first for these loaders too. Also let `ResumeWaitingRequest` return at once for a cancelled request.

## Still open from the third audit

`nsHtml5TreeOperation::CanInsert` (parser/html/nsHtml5TreeOperation.cpp:292) still lets an element without children be inserted into itself, which was finding 4 of `~/tmp/secaudit3/findings/dom-markup-streams-workers.md`. `<x-foo><x-foo>` with a constructor that returns the first element ends the content process by stack exhaustion (run again in the optimized browser: signal 11, `srv2.py self`). It isn't in the notes under "Known holes that are left", and no fork commit fixes it. Fix: `if (aNode == aParent) { return false; }` first. A page can only crash itself.

## Weak leads

- `TextEncoderStreamAlgorithms::EncodeAndEnqueue` (dom/encoding/TextEncoderStream.cpp:131-133) calls `JS_GetTypedArrayLength(outView)` without checking `aRv.Failed()`; when `EncodeNative` runs out of memory, `outView` is null: null dereference. On 64 bit it needs a real allocation failure, on 32 bit a string of some 100 MB should do. Read, not run; upstream too. Fix: return if `aRv.Failed()`.
- `NotificationParent::RecvShow` twice would `emplace` a set `mResolver`, and the reject path takes it unconditionally. Compromised process only; own actor.
- `FindSource` in the client manager returns a promise for a future client without comparing principals; `FoundSource` does it later. No path found.
- `Push:ReportError` (dom/push/PushComponents.sys.mjs:244) is handled before the principal check, so a compromised process can send a `nack` with any message ID of its choice to the push server. It doesn't know the IDs of others.
- The external protocol branch of a link click uses the sandbox flags of the BrowsingContext, not those that a CSP `sandbox` header added. Not verified.
- Not security: before `mDefaultSelectionSet` is true, `HTMLSelectElement::RunSelectednessSettingAlgorithm` changes the selection without dirtying `selectedOptions`, so the list can be stale while a select is parsed.
- Not security: an open `<iframe popover>` whose content is fullscreen fails `CheckPopoverValidity` when it is removed, and stays "showing" with its close watcher registered.
- Not security: `<button>` in the auto state changes `mType` with `command`/`commandfor` without updating the form's default button.
- Not security: a cached stylesheet is shared between a document with `upgrade-insecure-requests` and one without, so an `http:` import can be there or missing in the wrong one. It was always fetched by https.
- Simplification: the declaration of `WatchLabeledDescendantsOfNearestAncestorLabel` in dom/base/ContentList.h has no definition any more.

## Table

"Read" means that I read the fix and the code around it in the tree, and the siblings named; "diff" that I read only the diff.

| Bug | What | Result |
|---|---|---|
| 2015199 | parser inserts a node that script moved | complete, no new variants; read all insertions of the HTML parser (the self-insertion above is known) |
| 2018164 | principals in client IPC | complete, no variants found; read |
| 2024438 | LabelsNodeList and the reference target observer | complete, no variants found; read ContentList and its subclasses |
| 2046106 | tests for form owners set by the parser | complete, no variants found; read. The bug files of 2045513, 2045737 and 2049397 don't exist here |
| 2048490 | queued workers scheduled from the wrong thread | complete, no variants found; read RuntimeService; remote worker pointers only skimmed |
| 2053153 | surrogate mask in expat | complete, no variants found; read |
| 2054635 | XML sink appends a node that has a parent | complete, no variants found; read |
| 2054643 | deferred submission in a sandboxed document | variant: see 1 |
| 2054717 | preload flag of a module script | complete, no variants found; read |
| 2056123 | test for the script cache and response headers | complete, no variants found; read |
| 2056792 | index of SVG list items truncated | complete, no variants found; read the bitfields of dom/svg and dom/smil |
| 2057143 | compression streams enqueue while a buffer is pinned | complete, no variants found; read dom/compression, dom/encoding, dom/streams and the callers of ProcessTypedArraysFixed in webcodecs, canvas and fs; those in dom/webgpu, dom/crypto and dom/media/webrtc not examined |
| 2057382 | scope of notifications | complete, no variants found; read |
| 2058611 | form pointer after an aborted insertion | complete, no variants found; read |
| 2058615 | import rejected twice or not at all | variant: see 4 |
| 2058621 | EditContext arrays change under a handler | complete, no variants found; read; the pref is off by default |
| 2058622 | named items cache of selectedOptions | complete, no variants found; read |
| 2058665 | XML document element with a parent | complete, no variants found; read |
| 2058666 | XSLT leaves mDocumentChildren | complete, no variants found; read |
| 2059053 | push subscription in a partitioned worker | variant: see 2 |
| 2059121 | document freed in HidePopoverInternal | complete, no variants found; read popover, dialog, fullscreen and close watcher code |
| 2059144 | principal and scope of push messages | complete, no variants found; read |
| 2059554 | tests for 2054643 | variant: see 1 |
| 2060048 | Vary: Cookie in the in-memory caches | complete, no variants found; read, including the fork's own version and the cache keys |
| 2061110 | hiding popovers during removal | complete, no variants found; read |
| 2061315 | lazy presentation attributes outside the document | complete, no variants found; read the tables of raw elements in Document |
| 2061430 | unterminated date format string | complete, no variants found; read the ICU adapters; WebCrypto's presized results not examined |
| 2062395 | dialog closed in a handler | complete, no variants found; read |
| 2063814 | escaped backslash in a media type | variant: see 3 |
| 2064026 | read at the end of a media type | complete, no variants found; read the parsers of CSP, Permissions-Policy (structured fields themselves are a Rust crate), Content-Disposition, Link, Refresh, data: URLs, multipart, authentication challenges and HSTS |

I also read the diffs of these fork commits and found nothing wrong: e5fc1f096cfc, f770e75c9de7, e589440e2330, 5b4cfed3891d, 3621ef1d63f2, f4124ef6d06b (writer only), 050f06d1e06c, 357fbf9283a8, d6ad7d93174f, 6e6bffc5829f, 3015918bb4f4, 389e8fbb405c, e68486834848, c2188fd77c5d, and the relands ab0fa44ac37a, d3b1d592e5da and 90f87d6c65f2.
