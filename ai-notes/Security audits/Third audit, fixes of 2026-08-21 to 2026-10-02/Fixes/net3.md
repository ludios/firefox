# net3: network, session history, extensions, CSP nonces (third audit)

Working copy `~/tmp/ffperf-wk/sec-net3` (branch `sec`, base 3e6740940888), build of the same name on aclank. `sec-net3-old` there is the unfixed `sec-fin` with only the new tests. Reproducers: `~/tmp/secvar2-2026-12-26/work/net3-check/` (`run.sh COPY DIR SCRIPT`, runs on aclank in `~/tmp/ffperf-wk/sec-net3-check/`).

Commits, in this order (each is independent of the others):

- 79c045522679 Don't take the third-party cookie flags from a content process
- 6a7dfc48c2c9 Don't send a proxied request over a direct HTTP/2 connection
- 677eae9c9c91 Check icons of declarative push for local network access
- 12f7f92cc8df Refuse session history loads that a content process relays
- e68a93ec8d87 Let the manifest decide which extension pages a web process loads (names 3f11768d8cd1)
- 6190224a5303 Don't open a network path that content names for a file picker
- 15fdc8b80afd Hide the nonces of documents that inherit a CSP from a header
- dfd23c763618 Ignore a trailing dot of the host in the blocklists of extensions
- 34e86688c439 Check sender.url of extension messages against the principal
- 4e7b3967a50a WPT: let the push tests load icons from this machine (belongs to 677eae9c9c91)

The branch merges without conflicts with the tips of fe3, net2, dom3, plat2, gfx3, gfx4, lay2 and misc3 (`git merge-tree`).

## network-streams-cache.md

### 1. The parent trusts `thirdPartyFlags` from the child: fixed

- The field is gone from `HttpChannelOpenArgs`, and both setters fail in a content process, like `allowSTS` (25862d96494e).
- All callers that set the flags are in the parent (`nsContextMenu.sys.mjs`, `DownloadCore.sys.mjs`, `XPIInstall.sys.mjs`), so nothing honest changes. DevTools and `webRequest` don't use them; a redirect copies them in the parent.
- The reproducer sends GET instead of POST now: another fix of this fork already refuses a POST for an image.

### 2. A proxied request joins a direct HTTP/2 connection: fixed

- `FindCoalescableConnection` returns nothing for a request with a proxy. Only direct connections are ever registered there (`RecvOrigin` and the DNS keys of `ConnectionEntry` both skip proxied ones), so the lookup could only ever find a wrong one.
- Direct connections coalesce as before. Requests for one origin still share their HTTP/2 connection through a proxy, because the connections of the entry itself are looked up before. An HTTPS proxy's own tunnel isn't affected.
- Left: the key for coalescing lacks `AnonymousAllowClientCert`. It only matters with a pref that is off.

### 4. Icons of declarative push: fixed, needs fe3's commit

- The functional half (they never load) is already in fe3's c8e06bff66a5 "Load web images for the UI without the system principal". My commit is only the check for local network access. The two merge without conflicts, in both orders; the icon test needs both.
- The request has no page, so its parent address space was unknown, which the check lets pass. It counts as a request of a public page now.
- Limit: a site that is itself on the local network (or on `localhost`) gets no icon either, nor does one that has the permission for the local network. The check has exceptions for both, but they go by the principal of the site, and fe3's request has a null principal. Letting same-origin icons through without the check isn't safe, because they can redirect to a local address. The notification still shows. None of these icons ever loaded in this fork before.
- That limit broke the WPT "DWP with icon image", whose server is on the loopback interface, so the tests of that directory now have an exception for the host.

## origin-policy-ipc.md

### 1. A load state that claims to come from session history: fixed

- `RecvLoadURI`, `RecvInternalLoad` and `BrowserBridgeParent::RecvLoadURL` fail for a load state with session history info. The rule of the brief that late honest messages must not kill the process doesn't apply: no honest sender exists, late or not. The info is only set for the docshell that does the load itself, `ContentChild::RecvLoadURI` drops the load if the context has left the process, and copies for another target are made without it.
- The navigation API state is dropped silently.
- No test: it needs a patched content process.
- Left: `LOAD_FLAGS_ALLOW_POPUPS` in a relayed state (only popups).

### 2. A web process can load any extension page: fixed

- In the constructor of a load state that comes from a content process: if the URL is a page of an extension that has neither a page nor a content script in that process, a triggering principal that isn't the process's own becomes a null principal. `CheckLoadURI` then goes by `web_accessible_resources`. Nothing is killed.
- The principal of such an extension can't be inherited either, and `ValidateSessionHistoryInfo` asks for extension pages what it already asked for http(s) ones. Otherwise the process could store an entry for the page and go back to it.
- Extends 3f11768d8cd1 (named in the message, the hash will change).
- Left: a process with a content script of the extension can still open that extension's pages. The parent can't tell this from an honest load.

### 3. The file picker opens a network path, Windows: fixed

- Paths without a drive letter are ignored before the parent touches them (`\\?\C:\` counts as one with a drive letter).
- Change that can be noticed: on Windows, the picker doesn't open in the last used directory if that is `\\server\share\...`. Mapped drives work as before.
- No test possible here.

### 4. Nonces stay readable in srcdoc and similar documents: fixed

- `mHasCSPDeliveredThroughHeader` is computed from the policies wherever a document gets them, so also for srcdoc, about:blank, blob: and data:.

## frontend-extensions-devtools.md

### 1. A trailing dot in the host: fixed

- One place for the restricted and quarantined domains (`URLInfo::HostAtom`), one for `runtime_blocked_hosts` (`CheckGuarded`). The exceptions of `runtime_allowed_hosts` match with the dot, too. Match patterns of extensions are unchanged.

### 2. Forged `sender.url`: fixed

- Stronger than in the finding: the parent doesn't compare the document URI of a new window global with its principal at all, so the process could claim any https: site as well, not only a page of the extension.
- `ConduitsParent` uses the URL of the principal if the origins differ. Frames with about:blank, about:srcdoc, data: and blob: URLs and sandboxed ones keep what they had.
- No test for the forged case: it needs a patched content process.
- Left: other users of `WindowGlobalParent.documentURI`. A check at the source would have to know all honest differences (PDF viewer, error pages, `document.open`).

## Tests

New or changed tests, each run on the fixed and the unfixed build:

| Test | Without the fix |
|---|---|
| `browser_test_child_requests.js`, `test_force_cookies` | the other site gets `strict=1` |
| `test_http2_proxy_coalescing.js` (new) | the SOCKS server sees no request |
| `browser_declarative_icon.js` (new) | with fe3's build: the local server is asked for `/local`. With `sec-fin`: no icon loads at all |
| `browser_ext_principal_in_web_process.js`, `test_load_extension_page_from_web_process` | `private.html` loads for the system and the extension's principal |
| WPT `nonce-hiding/script-nonces-hidden-inherited.html` (new) | the nonce is readable in all three documents |
| `test_GuardSets.js`, `test_WebExtensionPolicy_flags.js` | the dot gets around the guard and the restricted domains |
| `test_QuarantinedDomains.js` | expected the old behaviour explicitly ("FQDN", not quarantined); I turned that expectation around, as it is the finding |

- `FilePickerParent.cpp` compiles for Windows (`sec-net3.win.sh` on aclank).
- Reproducers that no longer work: `samesite.py`, `h2/run.py origin prefs` and `origin filter`, `ext1.py`, `nonce.py`, the trailing dot part of `t1.py`.
- Broad xpcshell run on my build: 104 files of `toolkit/components/extensions` (most of them twice, with and without remote extensions), 260 of `netwerk` that mention proxies, HTTP/2, HTTP/3, Alt-Svc or SameSite, and `docshell/test/unit*`. Failures: `test_http2-proxy.js` (one session to the proxy too many, in changing subtests), `test_essential_domain_fallback.js`, `test_trr_http3_first.js`, `test_trr_idle_time.js`. All four fail on `sec-fin`, too. `test_http3_dns_retry.js` timed out once and passed twice (once on each build).
- Broad mochitest run on my build, 938 tests: extension tests of `toolkit` and `browser` that deal with extension pages, senders, options, popups, sidebars or restricted domains; `docshell/test`, `dom/security/test/{csp,general}`, `dom/push`, `netwerk/test/browser`, `netwerk/cookie`, `image/test/browser`, 60 tests of the session store (crashes, history, restoring, containers) and `contextualidentity`. No content process was killed. Eight browser tests fail, with the same 34 messages on `sec-fin`: `browser_switchTab_across_user_context.js`, `browser_usercontextid_tabdrop.js`, `browser_tab_label_during_restore.js`, `browser_mozicon_file.js`, `browser_backgroundtask_purgeHTTPCache.js`, `browser_test_local_network_access_{notification,permissions}.js`, `browser_ext_windows_popup_title.js`. Of the chrome tests, only `test_image_protocol_document_context.html` (moz-icon) fails, on `sec-fin` too.
- WPT on my build: CSP `inheritance`, `nonce-hiding`, `securitypolicyviolation`; `navigation-api`; `history-traversal`; `navigating-across-documents`; `cookies/samesite`; Mozilla's `push-api`. The only failure left is `declarative-handled.https.any.js`, which times out on `sec-fin`, too.
- The suites ran on a build that also had fe3's hunks in `RemoteImageProtocolHandler.cpp`. The branch as committed, without them, builds, too (`exit 0`), but wasn't tested again; there, the first part of the icon test fails.

Left on aclank, can be deleted: `sec-net3-old`, `sec-net3-oldp` (fe3's build with my icon test), `sec-net3-winobj`, `sec-net3-check`, `sec-net3.win.sh` in `~/tmp/ffperf-wk`.

## Follow-up commits

- f51b6d35cd8c Only pass on sender URLs that fit the principal of the document: fixed. `new URL("foo://bank.example/login").hostname` is `bank.example`, and the parent doesn't check the URI of a new window global. Only about:, data: and opaque blob: URLs pass with any principal, other URLs without an origin only if the principal has the same scheme (file:). Everything else becomes the principal's URL.
- 1d9479ee9e1c Don't let the partitioned principal of an extension be inherited: fixed. It went from the load state into the session history info of the new document.
- e4d11a305960 and its revert 3445f7939f90: **extension URLs from web processes, dropped. Leave both commits out when collecting**, together they change nothing. The claim is right: `ValidatePrincipalCouldPotentiallyBeLoadedBy` and `mayRunInWindow` let a compromised web process name an extension page as `sender.url`. But it can't be fixed there:
  - `IsolationOptionsForNavigation` loads extension frames of web pages in the process of the web page, also with Fission, so that content scripts can access them. My commit had assumed the opposite; `test_ext_tabs_sendMessage.html` caught it.
  - Allowing only web accessible pages isn't possible either: content scripts of Manifest V2 extensions may embed any page of their extension (`extensions.content_web_accessible.enabled` is off), and an embedded page may navigate to any other one.
  - Comparing with `documentChannel`, which the parent knows, gains little: a process with content scripts of the extension can really load the page first.
  - What such a check would still stop: a false URL for an extension that may run on the site but has no content scripts there. Low impact, left.
  - `sender.origin` comes from the principal and has the same limit. A real fix is to load extension frames in the extension process, which breaks synchronous access by content scripts.
- No tests for these: each needs a patched content process.
- Checks: the build with f51b6d35cd8c, e4d11a305960 and 1d9479ee9e1c ends with `exit 0`. On it, 139 mochitests of extensions and session history (`net3-f-m`) failed only in `test_ext_tabs_sendMessage.html` (from e4d11a305960), `browser_ext_windows_popup_title.js` (also fails on `sec-fin`) and the known stall of the chrome flavor with the timeout options; 39 with `--disable-fission` (`net3-f-nofis`) and the xpcshell tests of messaging (`net3-f-x`) had no unexpected results. After the revert, the mochitests that look at `sender` (`net3-g-m`, 42 started) had no unexpected results, `test_ext_tabs_sendMessage.html` included.
