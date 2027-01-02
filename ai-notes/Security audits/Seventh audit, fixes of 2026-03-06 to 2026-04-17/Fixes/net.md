# net: fixes of network findings (working copy s6-net)

Ten commits on top of 1bb77efa6c1d, in this order.

- 7C1 fixed: b37826755d65 WebTransport: ignore setters of a session that is closed
- 7B1 = 7W1 fixed, in three parts:
	- bcfafdcea250 HTTP: report the proxy of responses that didn't use a connection (cached pages, pages from service workers)
	- b02575707a02 WebRTC: see that documents without an HTTP channel are behind a proxy (about:blank, srcdoc, blob:, data:)
	- eaa0d3133809 VPN: keep WebRTC to the proxy for as long as channels are filtered (also in ACTIVATING, ERROR, PAUSED)
- 7B2 fixed: d48a5af65a65 VPN: let the address, not the page, decide what can't be proxied
- 7C2 fixed: ee34d21ecb04 HTTP/2: parse the origin of an ALTSVC frame only once
- 6C1 fixed: 7351cbfbf740 HTTP: guard the strings of request headers that several threads read
- 6C2 fixed: 424f7aaffec3 PAC: guard the URL of the PAC file, which two threads use (no regression test: only Windows reads it on the PAC thread)
- SetFilePath fixed: 9aa453b82bac URL: turn backslashes into slashes in long paths too
- CloneWithRange fixed: 434de9dfcfe0 RemoteLazyInputStream: don't add the offset of a slice twice

Nothing dropped.

## Looked at and left

- `nsHttpChannelAuthProvider::OnAuthAvailable` goes on after `OnAuthCancelled` when `GetAuthorizationMembers` fails: no memory error (`ident` is set before the only call that can fail), and no known way to make it fail.
- nsPACMan's `mAutoDetect`, `mProxyConfigType`, `mWPADOverDHCPEnabled`: plain bool/int that the PAC thread reads too; benign.
- `mSafeHintEnabled` in nsHttpHandler: a plain bool that the DNS-over-HTTPS thread reads.
- dom/media/webrtc/transport/ipc/WebrtcTCPSocket.cpp `OnProxyAvailable`: an nsIProxyInfo of type "direct" that isn't null would pass the forceProxy check; only if DIRECT comes first in a list with others.

## Checks

Builds: `s6-net` (the fixes) and `s6-net-old` (the same new tests, but the code of 1bb77efa6c1d; deleted). Outputs of the reproducers on the unfixed and the fixed browser: `net/before/` and `net/after/`.

Reproducers that no longer work:
- wt-anticipated.py: the unfixed browser crashes in every run (the process only looks hung for minutes while the overloaded machine writes the core dump; `coredumpctl info` shows SetAnticipatedConcurrentIncomingUnidirectionalStreams); the fixed one made 1800 and 1064 sessions without a crash.
- vpn-webrtc.py, also with service workers, t-vpnleak.py, t-vpnstate.py (neterror and quota): no candidates and no STUN requests in any document or state.
- vpn-principal.py: requests of localhost, LAN, file:, about:reader, about:newtab, extension and resource: pages to other hosts go to the proxy, those of sites to the LAN, loopback and 100.64/10 go direct.
- altsvc-userinfo.py: no connection with SNI victim.example.

Tests with the same new tests on the old code: every one fails there for the reason that it's about, and passes with the fixes:
- test_peerConnection_proxyOnlyIfBehindProxy.html: candidates in 9 kinds of documents behind a proxy (about:blank, srcdoc, nested, blob:, sandboxed, popups, cached, from a service worker); the plain page and everything without the pref or without a proxy is the same as before.
- test_IPProxyManager.js, test_IPPSessionPrefManager.js, test_IPPChannelFilter.js, test_IPPProxyableRuleProvider.js, test_altsvc_frame_origin.js, test_standardurl.js.
- TestHttpHandler.RequestStringsOnAnotherThread: segmentation fault.

WebRTC mochitests, all of dom/media/webrtc/tests/mochitests: only failures of tests that need a TURN server, screen sharing or audio loopback devices, which the test machine doesn't have.
Web-platform tests url, webtransport, fetch/api/request, FileAPI/blob: 0 unexpected. Plain mochitests dom/file, dom/security https-only and https-first: 0 unexpected.
xpcshell netwerk (proxy, altsvc, http2, happy eyeballs, dictionaries, URIs): test_http2-proxy.js and test_http3_proxy_alt_svc_validation.js fail on s5-all too.

Traps in tests, for later:
- toolkit/components/ipprotection xpcshell tests need `ONLINE=1`: without a network link the proxy manager says "network-error", and some time out.
- browser_IPPProxyManager.js and browser_ipprotection_toolbar.js (browser/components/ipprotection) have the reset date 2027-01-01 in them. Since that day the first one loops forever and writes a log of 1 GB in 20 minutes: don't run it, or change the date.

New bug, not fixed: `IPPProxyManager.#scheduleUsageCheck` asks the server for the usage again as soon as the quota's reset date has passed. If the answer still has a date in the past (this computer's clock is ahead, or the server is late), it asks again at once, and so on, as fast as the server answers. Only for plans with a quota, in every state.

gtests (WebTransport, HTTP/2, HTTP/3, happy eyeballs, PAC, URLs, input streams, nsHttpHandler): 195 of 195 passed. On the old code, SettersAfterCloseAreIgnored and RequestStringsOnAnotherThread crash and CloneSliceAfterReading gets "456" and "45" instead of "3456" and "34". test_is_proxy_used.js fails there too.
Browser tests: dom/security https-only and https-first, page load telemetry, browser_extension_controlled.js passed; browser/components/ipprotection with ONLINE=1 and without the two dated files: 1401 of 1401 checks passed.
test_peerConnection_proxyOnlyIfBehindProxy.html with --verify: 0 unexpected.

s6-all has the same content of all ten commits (same patch IDs), but older messages of six: WebTransport, VPN: keep, HTTP/2, HTTP: guard, URL, RemoteLazyInputStream. The ones in s6-net say "Previously, " where they describe old behaviour.

My mistake on aclank: I stopped the looping browser_IPPProxyManager.js run at 05:58 by killing its bwrap, which left the rest running until 06:14; its Firefox grew to 27 GB and held up everybody's builds and gtests. Kill the whole process tree instead.
