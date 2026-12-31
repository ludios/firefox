# Behaviour changes, weaknesses and tests

Notes that the session took on 2026-12-26 for its final report. What was still open then may be done since.


## Behaviour changes
- layout: floats with cloned decorations move on again; tall content goes to the second column; no scroll bar in one-line textareas during the autofill preview; ::first-line right after removing a block at a column edge; text-decoration-inset at the end of ::first-letter.
- net: private devices behind the network's own NAT64 prefix need the LNA permission, DoH answers with them are refused; interrupted clearing of a site's disk cache finishes after a restart; one CSP report instead of two for a forbidden redirect of a hinted preload; NTLM/Negotiate connection with excess data isn't reused by others.

## Weaknesses left
- NAT64 in 64:ff9b:1::/48: the layout is guessed from the zeros at the end, which whoever makes the AAAA record chooses; a gateway with a /48, /56 or /64 there that ignores the last bytes would still lead to a private IPv4 address without the prompt. Prefix of the network unknown until the first lookup, only /96.
- layout: flex-flow column wrap with break-inside: avoid can stick out (bug 1806717); first column stays empty if a float that doesn't fit comes first.
- no violation event for a page whose hinted preload is redirected against its policy.

## Tests
- layout: 11900 wpt checks, 1412 crashtests, reftests, no new failure; no debug build.
- net: 5576 gtests 0 failures; 47 xpcshell files, 1 failure that `ipc` has too (needs a network); 8 browser_103 tests pass.

## ipc2 and ipc (added 05:20)
Behaviour:
- request checks are off only for processes with a page or frame of a tab that DevTools watch (no longer for all); if only a service worker is debugged, a source of another site can be missing.
- reader mode sends its own cookies again after a redirect to another site, except with first-party isolation (so the item "second request without cookies" is only true there).
- clearing data also clears sessionStorage of tabs whose process is gone.
- with tracking protection off for a site or third-party cookies allowed, document.cookie in a frame can show that frame's partitioned cookies once they change.
Weaknesses:
- patterns of unregistered content scripts still count for later processes; MV2 activeTab + executeScript allows the extension's principal in all targeted frames.
- RecvGetCookieList serves a process its own site's cookies from any container/partition (ValidatePrincipal ignores origin attributes, bug 2064204).
- popups opened by a sandboxed frame: the parent can't tell which frame opened them.
- processes for shared web content (without Fission) may load any site as the system (reader mode).
Tests:
- ipc2: all remaining failures also on `ipc`; not run: gtests RemoteLazyInputStream.*, IPCBlobUtils.* -> run with the combination. wpt IndexedDB only up to keygenerator.
- ipc: 16,800 mochitest + 3,929 wpt checks; known failures same on `ipc`.
- messages of 0fce384cbfdd and 88fde9bc9a6d on prime wrongly say that the sender is killed.

## web2 (added 05:32)
Behaviour:
- Reader View of a public page and frames that an add-on's content script loads in one need the LNA permission again (replaces "extension frames have no address space").
- credentialless pages can read from a cache what their worker fetched without cookies; opaque responses without CORP that were cached before the update with credentials "include" are still rejected by match(): a cache-first worker without catch fails that load until the site refetches or deletes the cache.
- blob: windows opened by a service worker with COEP have its COEP.
Weaknesses:
- a compromised process still chooses its address space (NeckoParent would have to check it).
- serialized policy container has no COEP (restored blob:/about:blank documents).
- a service worker's documents use the registration's address space.
Tests: all new pass; test_abrupt_completion.html is flaky on prime too (7/380).

## policy (added 05:46)
Behaviour:
- cross-origin frame without allow="local-network"/"loopback-network" can't reach local addresses even if its site has the permission elsewhere, and can't navigate itself there; sandboxed frames with an explicit allow can again.
- documents of one origin with different style-src, Integrity-Policy or embedder policy no longer share cached sheets/scripts.
- invalid or repeated Cross-Origin-Resource-Policy counts as missing under COEP, also in the Cache API (my addition; test cache-storage-match-methods extended, NOT RUN yet).
- redirected reload: back button no longer skips a step.
Weaknesses: document's own Permissions-Policy header unknown to the parent (pref off); upgrade-insecure-requests isn't in the stylesheet key.
To run again: browser_wireframe_basic.js (failed once in the suite, passes alone).
Clean-up: sec-policy-t on aclank + symlink here, /tmp/sec-policy-core on aclank.

## aclank outage 05:30: my sec-all2 build + ASAN tests (3 x 8 GB) + gfx gtest link/heavy tiled background + fe tests

## gfx (added 06:00)
Behaviour: tiled backgrounds complete again up to 131072 quads per frame (8000x8000 image at 80px on 1920x1080 needs 82944: complete, 13 s for the slowest frame in software GL; on a 4K screen it needs 331776 and ends early; time grows with the square, batch.rs set_params_and_get_batch); readPixels leaves bytes it didn't read alone; accelerated canvas recovers after a failed allocation; content above an undrawable surface no longer disappears in software rendering.
Weaknesses: getBufferSubData can dilute the noise; WaitForSharedSurface has no time limit; quad limit is per frame.
Tests: tiled backgrounds 3/3, readPixels 12, swgl 200 runs. OWED: gtests RenderTextureHostSWGL, WebGLTextureMaxLevel, FocusTargetsReferToEachOther, MacIOSurfaceHelpers; WebGL/canvas/fingerprinting mochitests; reftests border-image, backgrounds, image; crashtests gfx, canvas; memory of 1048576 quads.

## fe (added 06:00)
Behaviour: see "What an honest user could notice" in fixes/fe.md.
Weaknesses: see "Real, left" in fixes/fe.md.
Tests: OWED on the combined build: formautofill/test/browser, formautofill/test/mochitest, satchel. Known flaky: browser_title_flicker.js.
