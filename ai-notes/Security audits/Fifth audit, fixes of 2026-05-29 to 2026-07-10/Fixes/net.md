# Fixes of agent `net` (network and storage)

Copy `~/tmp/ffperf-wk/s5-net`, branch `sec`, on top of 8dfa41dd9491. Commits, in order:

- 9aef46567af7 Partition the connections and lookups of sandboxed documents
- f2c3b0c6a713 Partition TURN connections and the name lookups of ICE servers
- 9c32dde1dd18 Partition the DNS lookup of a WebSocket
- 93f17bd141f0 Don't send early data before the Local Network Access check
- efb8b6788f71 Check Local Network Access for WebSockets over HTTP/2
- 9cc62369d06d Don't connect speculatively to shared addresses
- 9b6d202accf6 Don't look up HTTPS records before the proxy is known
- 20c6d301ff13 Partition WebTransport connections
- d842746d33f4 Don't let a script set a Partitioned cookie beside an HttpOnly one
- 196ecbe872a4 Remove the STUN filter for TCP sockets

## Findings

- 5C2 fixed (TURN commit). Reproducers `turn-ticket.py` and `turn-ticket-disk.py`: every site and the private window get a new session, nothing in `ssl_tokens_cache.sqlite`. The tickets aren't marked anonymous (ANONYMOUS_CONNECT), which only separates connections with credentials from those without; TURN has one kind.
- 5C3 fixed (early data commit). `lna-h3-0rtt.py` and `lna-tcp-0rtt.py h1|h2`, each with and without Happy Eyeballs: requests 3 and 4 of the denied origin now fail like the first, the server sees nothing.
- 5C4 fixed (HTTPS record commit). `https-rr-proxy.py sync|async|pac`: no lookup.
- 5C5 fixed (WebSocket over HTTP/2 commit), and the preconnect that `lna-ws.py` uses to make the connection is refused for 100.64.0.0/10 now (shared addresses commit).
- 5C6 fixed (WebTransport commit). `wt-ticket.py`: keys with the partition, no ticket offered to the second site. Cookies are still never sent.
- 5C8 fixed (cookie commit), in both orders for first-party pages. Left: an embedded site that sets the cookie before it gets storage access, and `cookieStore.set()` of an embedded site with storage access; both need an XSS inside the embedded site.
- 5C9 fixed (WebSocket DNS commit; ICE in the TURN commit). `ws-dns.py`: all entries partitioned.
- New, fixed: documents with a null principal (`<iframe sandbox>`) had no partition key for their dns-prefetch and preconnect hints, and would have had none for TURN (first commit).
- Dropped: `TRRQuery` with `network.dns.disableIPv6`. `nsDNSService::GetAFForLookup` returns AF_INET for every lookup while the pref is set, so the AF_UNSPEC branch that reports NS_OK without addresses isn't reached; the AF_INET branch falls back to the native resolver. Tried in the debug build: DoH server unreachable, pref set, the lookup gives the native answer and nothing asserts.
- `STUNTCPSocketFilter` removed (last commit).

## Why upstream's fix for bug 1966397 (9b3812b2313f) probably crashed

Both of its loops call `RemoveCookieFromList(*it)` and then `it->Cookie()`. By then the cookie's array element, or the whole hash entry when it was the last cookie, is gone. I haven't seen the crash reports. My fix doesn't loop and takes the reference before it removes.

## Not fixed there either

- The parent doesn't check the origin attributes that a content process sends with a DNS request (PDNSRequest), nor the partition key in cookie jar settings.

## Tests

On my build (`s5-net`, all ten commits together; not built commit by commit), failures compared with the unfixed `s4-all`:

- New and changed tests pass: xpcshell `test_websocket_dns_partition.js`, `test_lna_h2_websocket.js`, `test_lna_h2_0rtt.js`, `test_lna_h3_denied_fresh_session.js`, `test_speculative_connect.js`; browser `browser_webtransport_partition.js`, `browser_speculative_connection_link_header.js`, `browser_cookie_chips.js`, `browser_https_rr_unknown_proxy.js`; plain `test_peerConnection_iceServerPartition.html`.
- xpcshell, all of netwerk/test/unit, netwerk/cookie, netwerk/dns, dom/cookiestore (s5-net-xall, about 774 files): 10 fail, the same 10 in the same way on `s4-all` (`test_http3_proxy_alt_svc_validation`, `test_essential_domain_fallback`, `test_http2-proxy`, `test_network_connectivity_service`, `test_node_execute_npm`, `test_retry_0rtt`, `test_retry_illegal_parameter`, `test_trr_idle_time`, `test_udp_multicast`, `test_trr_http3_first`).
- gtests (s5-net-gt: cookies, Happy Eyeballs, ICE, STUN, TURN, WebTransport, PeerConnection, JSEP, HTTP, proxy): 7 fail, the same 7 on `s4-all` (`TestNrSocketIceUnitTest.TestIcePeer*`, `TransportTest.*Ice*`; they need a network interface other than loopback). `WebRtcIcePacketFilterTest.*` passes.
- browser-chrome, netwerk, cookies, HTTPS-First/Only, cookieStore, antitracking (s5-net-bc, 280 files): 5 fail, the same 5 on `s4-all` with the same number of unexpected results (`browser_http_index_format`, `browser_test_local_network_access_notification`, `browser_test_local_network_access_permissions`, `browser_triggeringClassificationFlags`, `browser_urlDecorationStripping`).
- plain mochitests, WebSocket, netwerk, cookies, HTTPS-First (s5-net-mp, 100 files): all pass.
- WebRTC mochitests, the whole directory with a real TURN server, sound and a dummy network interface (s5-net-media, 274 files): 11 fail, the same 11 on `s4-all` with the same number of unexpected results (36). Ten want a loopback device or a screen; `test_peerConnection_iceCandidatePoolSizeChurn` misses its relay-tcp and relay-tls candidates after 180 changes in a row, also unfixed. The relay tests over UDP, TCP and TLS pass.
- wpt cookies, cookiestore, websockets, webtransport (HTTP/3 server running), fetch/local-network-access (s5-net-wpt, 1381 tests, 238 of them skipped): the same 4 unexpected subtest results on both builds, all in `cookies` and from cookies that earlier tests left behind.

`sectest-media.sh` of the fourth audit stops at the start, because `sec-gfx4-check/bridge-python` on aclank is gone (not by my accident: no such name is in the list of what I deleted). `~/tmp/secaudit5/work/net-fix/sectest-media.sh` is the same script with the Python of `~/tmp/rebase-1231.2/bridge-env` there, which has the packages for the real TURN server.

## Behaviour changes that one could notice

- With a proxy configured (PAC, WPAD, system, extension), HTTPS-First's own lookup of the HTTPS record waits for the proxy, up to half of the background timer. Without a proxy nothing waits.
- No preconnect to 100.64.0.0/10 (Tailscale, carrier NAT), as for the other private ranges.
- WebTransport sessions, TURN servers and the lookups of WebSockets and ICE servers share nothing between sites any more, so the first connection in each site is a full one.
- Requests that need the Local Network Access check go without 0-RTT.

## Doubts

- The commits were built and tested together only.
- On Android a PeerConnection without BrowserChild still gets no proxy config, so no attributes; the new test is skipped there.

## Accident on aclank (2027-01-01 09:15 UTC)

I ran `~/tmp/ffperf/rbuild` without arguments to see its usage. It has none: with an empty NAME, its `cp -a --reflink b7 ''` put the contents of `b7` into `~/tmp/ffperf-wk/` itself (126 stray entries there, among them a `.git`, for about 10 minutes) and merged `b7/ipc` into the old working copy `ffperf-wk/ipc`. Then `cp` failed, so nothing was synced or built. I removed what was born during that command (checked by birth time, nothing in it was written since), and put back the two files that it had overwritten in `ipc` (`moz.build`, `docs/index.md`; their hashes match the index of that copy; its `git status` is clean). A guard in `rbuild` against an empty NAME would prevent this.
