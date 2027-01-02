# Agent sw: 5C1, 5C7, 5G1, 5G2, 5G3, 5G4, 5M1

Branch `sec` of ~/tmp/ffperf-wk/s5-sw: ten commits on top of 4a6c34557715, tested. 5G2 is left out (below).

| Commit, in order | Finding |
|---|---|
| 4c93597f3310 Lock the old stream when a Response with a native body is cloned | 5G3 fixed |
| d2afa3a6f935 Don't sanitize the browser's own shadow trees in nsTreeSanitizer | 5G4 fixed |
| 49111de01d96 Apply the CSP of a worker to cached fonts and data: fallbacks | 5M1 fixed |
| f7706506b4d7 Check CSP reports without a document for Local Network Access | 5G1, part 1 |
| 65c26f4c932e Check Reporting API requests for Local Network Access | 5G1, part 2 |
| 4b600d39ceb4 Check service worker updates for Local Network Access | 5G1, part 3 |
| f1c0a34da1b2 Update imported scripts in the partition of the worker's site | 5C1 fixed |
| ae539e0d9e30 Load notification icons in the partition of the page's site | 5C7, part 1 |
| 8a69398cbc96 Send CSP reports without a document in the right partition | 5C7, part 2 |
| 16685fd41e61 Load icons of declarative push messages in the site's partition | new variant of 5C7, found on the way |

## Evidence

- New tests: pass with the fix. With the unfixed libxul.so of s4-all, the browser tests have 34 unexpected results and the WPTs 6. The xpcshell test of the sanitizer was not run on the unfixed build; there the reproducer ts1.py shows the missing slots.
- Reproducers: all worked on the unfixed browser (~/tmp/secaudit5/ff), none works on the fixed build: report_lna, worker_lna, sw_update_lna, body_share, body_share_loop, ts1, sw-import-cookie, no-key, partition-sweep, wf.html.
- clone(): Chrome 159 behaves exactly like the fix (local page). The WPT crashtest cache-response-clone read a stream taken before clone(), and hangs in Chrome too; corrected in the clone() commit.

## Suites on the fixed build (logs on aclank: s5-sw-suite-*, and s5-sw-base-* for the unfixed s4-all)

Browser-chrome (netwerk/test/browser, dom/{notification,push,serviceworkers,security,reporting,workers,fetch,cache}, antitracking), plain, chrome, xpcshell, WPT (fetch, service-workers, content-security-policy, reporting, css-font-loading, notifications, early-hints). No crash.

- xpcshell: nothing unexpected. Plain and chrome: the same files fail on both builds.
- Browser-chrome: the same seven files fail on both builds. An eighth, browser_test_local_network_access_documents.js, timed out once in test_document_from_a_service_worker on the fixed build ("Waiting until 2 is stored"). It isn't caused by these commits: with its scenario repeated 39 times per library, it happened once with the unfixed libxul.so and never with the fixed one.
- WPT: the same files fail on both builds, except for the corrected crashtest and three intermittent files; repeated six times each, these had no unexpected result on either build.
- GTests (PolicyContainer, CSPParser, service worker and LNA names, sanitizer, partition, origin attributes): 112 tests, no failure.

## 5G2 (opaque style sheets and the service worker): left out

On the coordinator's instruction: the reason for fixing it was that Chrome does the same, and that was wrong (Chromium still lets the worker intercept these requests and only counts them). The fix would cost sites the offline fonts and images of cross-origin sheets. The work is in sw-5G2.patch, which applies to the end of this branch: it marks a sheet whose response is opaque in its URLExtraData and lets its images, fonts and imports bypass the service worker, while the `<link>` itself stays interceptable. It has a WPT with nine cases. Neither the code nor the test was ever compiled completely or run.

## Behaviour changes

- A stream taken from `response.body` before `clone()` is locked afterwards, as in the specification and Chrome.
- Notification icons get the page's own partitioned cookies, so a site's icons behind its login now load; before, they had no cookies of the site.
- Violation reports and service worker updates of public sites to this machine or the local network are blocked without a prompt, unless the site has a stored permission.
- Imported scripts of service workers update in the site's partition; cookies from the old shared partition are no longer sent.

## Left, one line each

- ServiceWorkerScriptCache.cpp: an update accepts a JSON MIME type for classic importScripts() too. CompareNetwork doesn't know whether an import is a JSON module, so a fix needs more stored state; no attack known.
- StructuredCloneBlob, nsParserUtils and serializer leads: no known path.
- Service worker registrations from before the address space was stored stay unchecked until the page registers again.
- Network Error Logging (off by default) and crash reports (Nightly only) count as public, so those of a local page no longer reach a local collector.
- The timeout above: a second registration from a page in another address space sometimes doesn't store that space. Probably the page registers before its address space is known, and the registration then keeps its old value (ServiceWorkerRegistrationInfo::SetIPAddressSpace ignores Unknown). If so, a first registration could stay without an address space, and thus unchecked, until the page registers again. Cause not confirmed, not fixed.
