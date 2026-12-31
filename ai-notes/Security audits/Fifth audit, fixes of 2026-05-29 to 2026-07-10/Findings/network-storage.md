# network-storage: findings

References are to `/home/at/tmp/secaudit4-src` (15afc8cb2a25). Reproducers are in `/home/at/tmp/secaudit5/work/network-storage/`; the first lines of each say how to run it.

## Findings

### 1. The update check of a service worker loads imported scripts in the partition of the script's own site, so its cookies are the same on all sites

- **CONFIRMED** (reproduced with default prefs; every link read). **[WEB]**, all platforms.
- **Severity guess: moderate.** It defeats Total Cookie Protection for any third party whose script is imported by service workers of several sites, as push notification vendors ask sites to do. The third party gets one cookie jar for all these sites, and its answer runs in the site's service worker, so the identifier reaches the page too. Cache, connections and TLS tickets are shared as well. It needs no permission and no gesture: the check runs after navigations and with `registration.update()`.
- **Original fixes:** 2044028, 2036591 (state without the partition).
- **Variant:** `CompareNetwork::Initialize`, dom/serviceworkers/ServiceWorkerScriptCache.cpp:680: `net::CookieJarSettings::Cast(cookieJarSettings)->SetPartitionKey(uri);`. `uri` is the URL of the script that is loaded. That is right for the main script, which has to be same-origin, but the same function loads the imported scripts (`mIsMainScript` false), which may come from anywhere. The first load of an imported script goes through the worker's script loader and has the right key.
- **Path:** `ServiceWorkerUpdateJob` → `CompareManager` → a `CompareNetwork` for each stored script → `Initialize` with the key `(https,tracker)` instead of `(https,site)`; as a third-party load it becomes `(https,tracker,f)`. The settings come from `CookieJarSettings::Create(aPrincipal)`, so cookies are sent and stored in that jar.
- **Reproducer:** `unshare -rn python3 sw-import-cookie.py`. The workers of a.localhost and b.localhost import a script from t.localhost, which sets a cookie if it gets none. After `update()` on both, t.localhost receives on b the cookie `id=2` that it set on a, and b's worker knows the id.
- **Refutation attempts:** the script's own site as a first party doesn't use this jar (the `f` bit keeps them apart); a worker in a third-party frame is right, because its principal has a partition key (:676).
- **Upstream:** same code in `origin/main` (249bbe33a9a0).
- **Minimal fix:** take the key from the worker, not from the script: `SetPartitionKey` with the URI of `aPrincipal`, as `ServiceWorkerPrivate::Initialize` (ServiceWorkerPrivate.cpp:686) does with the URI of its principal.

### 2. TLS connections to TURN servers (`turns:`) share session tickets between sites, containers and private windows, and write those of private windows to disk

- **CONFIRMED** (reproduced with default prefs: two sites, a private window, the file on disk; containers only from reading how the key is made). **[WEB]**, all platforms.
- **Severity guess: moderate.** Any page can make an `RTCPeerConnection` with a `turns:` server, without permission or gesture. The server recognizes the browser by the ticket that it offers, across sites and between normal and private windows. In builds with `network.ssl_tokens_cache_persistence` (on in Nightly versions, so in this fork, which is 164.0a1) the name of the server and the ticket of a private window end up in `ssl_tokens_cache.sqlite` in the profile and outlive the browser.
- **Original fixes:** 2044028 (d579db242c92 clears private OCSP entries, 736cc1c13111 keys them by all origin attributes), 2036591.
- **Variant:** `WebrtcTCPSocket::OpenWithoutHttpProxy`, dom/media/webrtc/transport/ipc/WebrtcTCPSocket.cpp:316-356: `sts->CreateTransport(socketTypes, host, port, aSocksProxyInfo, nullptr, …)`, then only `mTransport->SetConnectionFlags(flags)` with the IPv4/IPv6 bits. Nothing calls `SetOriginAttributes`, and `NO_PERMANENT_STORAGE` isn't set for private windows. `CommonSocketControl::GetPeerId` then makes the key `nas.example.net:30352`, without a suffix, and `SSLTokensCache::ShouldPersistIgnoringPlaintext` takes it for a normal entry (`mPrivateBrowsingId == 0`). It is the only caller of `CreateTransport` for web content without attributes (the others: ConnectionEstablisher and DnsAndConnectSocket set them).
- **Reproducer:** `unshare -rn python3 turn-ticket.py`: the server sees a new session from site a, and a resumed one from site b and from site b in a private window. `unshare -rn python3 turn-ticket-disk.py`: only a private window is used; after the browser has quit, the table `ssl_tokens` has two rows with the key `tlsflags0x00000000:nas.example.net:30352`.
- **Refutation attempts:** through an HTTP proxy the connection is an `nsHttpChannel` with the document's load info, which is right.
- **Upstream:** same code in `origin/main`.
- **Minimal fix:** on the main thread, compute the partitioned origin attributes of the document (the load info is in `mProxyConfig`; when there is none, e.g. on Android, they have to be passed along), call `mTransport->SetOriginAttributes`, and set `NO_PERMANENT_STORAGE` if they are private and `ANONYMOUS_CONNECT` always, so that no client certificate is offered. The attributes come from the content process, so check them like others.

### 3. A request that Happy Eyeballs sends as TLS or QUIC early data skips the Local Network Access check (HTTP/2 and HTTP/3)

- **CONFIRMED** (reproduced in `ff/firefox` with default LNA, Happy Eyeballs and 0-RTT prefs, for HTTP/3 and HTTP/2; every link read). **[WEB]**, desktop on all platforms; Android only in Nightly builds, because `network.http.happy_eyeballs_enabled` is false in Android releases.
- **Severity guess: moderate.** A public page gets GET/HEAD requests, with cookies as the partition allows, to a private address (HTTP/2, HTTP/3) or to loopback (HTTP/3), even if the user has denied the permission, and no prompt appears. The target must be an HTTPS server with a valid certificate that issues tickets with early data; HTTP/3 also needs an HTTPS record or Alt-Svc. Upstream rated 2040386 and 2040697 (other ways around the same check) moderate.
- **Original fixes:** 2040386 (7e53c1747722) and 2040697 (a1b4e0775593), LNA exemptions that were too wide; 2045847 (4b6dfeeae100), 0-RTT adoption.
- **Variant:** `HappyEyeballsConnectionAttempt::AdoptWinner` (netwerk/protocol/http/HappyEyeballsConnectionAttempt.cpp:1008) hands the real transaction to the winning connection with `aWinner->Adopt(realTransaction)`, i.e. `SwapTransaction`, and never `Activate`s it. The LNA checks sit in `Activate`:
  - `HttpConnectionUDP::Activate` (HttpConnectionUDP.cpp:420): `nsHttpTransaction* hTrans = trans->QueryHttpTransaction(); … if (!transCI->UsingProxy() && hTrans && …)`. During the race `trans` is a `HappyEyeballsTransaction` without a real transaction, so `hTrans` is null: nothing is checked and nothing goes into `mDeferredLnaTransactions` for `OnConnected`. `UDPConnectionEstablisher` has no `mLnaCheckCallback` (only the TCP one, ConnectionEstablisher.cpp:688), which is why loopback is open over HTTP/3 too.
  - HTTP/2: `nsHttpConnection::Start0RTTSpdy` (nsHttpConnection.cpp:307) sets `mTransaction = mSpdySession`. The deferred check in `HandshakeDoneInternal` (:2737-2747) then asks `mTransaction->AllowedToConnectToIpAddressSpace()` of the `Http2Session`, which has no override, so nsAHttpTransaction.h:199 returns true. `AddTransaction` (:770) skips the `HappyEyeballsTransaction` because its `QueryHttpTransaction()` is null.
  - HTTP/1.1 early data is fine: `mTransaction` stays the `HappyEyeballsTransaction`, which forwards the question. With Happy Eyeballs off all versions are fine.
- **Path:** the first request does a full handshake, the check denies it, but the session ticket is already stored for that partition. Next request: `Do0RTT` → `ZeroRttHandle::Do0RTT` takes the real transaction out of the pending queue and sends it as early data → `ZeroRttHandle::Finish0RTT` → `AdoptWinner` → `EnterSucceeded` with `alreadyOnConn`, which only calls `HandOffConnectPhase` → the response goes to the channel. Even if the check ran after the handshake, the request itself would already have reached the server.
- **Reproducers** (in `work/network-storage/`, each in its own network namespace): `unshare -rn python3 lna-h3-0rtt.py he [local]` and `unshare -rn python3 lna-tcp-0rtt.py h2 he`. The requests come from an origin with an explicit DENY permission. Requests 1-2 end with NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED (or a refused TCP fallback), requests 3-4 with status 200, `resumed: true`; the HTTP/2 server reports the requests as early data. With `nohe`, or `h1`, or `h2 he local`, all four are denied.
- **Refutation attempts:** looked for a check in `HandleConnectionResult`, `EnterSucceeded`, `ProcessTCPConn`, `ProcessUDPConn`, `Http3Session::Finish0Rtt`/`SwapTransaction`: none. The upstream test `test_lna_h2_0rtt.js` (277781b57267) has a parameter for Happy Eyeballs but only calls `runTest(false)`; `test_lna_h3_denied_fresh_session.js` turns HTTP/3 0-RTT off.
- **Upstream:** same code in `origin/main` (249bbe33a9a0).
- **Minimal fix:** in `HappyEyeballsTransaction::Do0RTT` (HappyEyeballsTransaction.cpp:84), next to the other reasons to decline: if the connection isn't proxied, take its peer address and return false unless `AllowedToConnectToIpAddressSpace(space)` is true. Then nothing is sent early, the transaction isn't adopted, and `Activate` checks it as usual, with the deferral for private addresses intact. For HTTP/2 `HandshakeDoneInternal` should also skip or forward the question when `mTransaction` is the session, but `AddTransaction` checks every ordinary stream anyway. Call `runTest(true)` in `test_lna_h2_0rtt.js`.

### 4. HTTPS-First and HTTPS-Only still look up the host's HTTPS record directly when the proxy isn't known yet (incomplete fix of 2039707)

- **CONFIRMED** (reproduced with a PAC file and with a proxy filter that answers asynchronously, default prefs otherwise). **[network]**: whoever sees the user's DNS traffic learns the host names. All platforms with native HTTPS queries, or with DoH, which then goes around the proxy too.
- **Severity guess: moderate**, like the original (sec-moderate): DNS leak past a proxy or VPN for every http:// or schemeless top-level navigation.
- **Original fix:** 2039707 (4e5cf3aeaceb): `TestHTTPAnswerRunnable::Run` asks the channel for its proxy DNS strategy before `FetchHTTPSSVC`.
- **Variant:** `nsHttpChannel::ComputeProxyDNSStrategy` (netwerk/protocol/http/nsHttpChannel.cpp:8164): `if (!proxyInfo || …) { return nsIHttpChannelInternal::PROXY_DNS_STRATEGY_ORIGIN; }`. "Not resolved yet" and "no proxy" give the same answer. `DocumentLoadListener::Open` (netwerk/ipc/DocumentLoadListener.cpp:1318) dispatches the runnable straight after `AsyncOpen`, so it runs in one of the next turns of the main thread. That is too early whenever the proxy is resolved asynchronously:
  - PAC and system proxy settings (`nsPACMan::AsyncGetProxyForURI`, always);
  - extensions with `proxy.onRequest` (`async applyFilter` in ProxyChannelFilter.sys.mjs waits for the listener, always);
  - the built-in VPN while it has no pass yet or renews it (IPPChannelFilter.sys.mjs `#pendingChannels`; from reading). With a pass it answers synchronously and the fix works.
- **Reproducer:** `unshare -rn python3 https-rr-proxy.py sync|async|pac`. It navigates to three http:// URLs and records `dns-resolution-request`. `sync`: none. `async` and `pac`: all three host names, while all requests go to the proxy.
- **Refutation attempts:** `DNSForbiddenByActiveProxy` only covers manual SOCKS settings; `MaybeDisableDNSPrefetch` only stops lookups with RESOLVE_SPECULATE, and this one hasn't got the flag; the other callers of `ComputeProxyDNSStrategy` run in or after `BeginConnect`, when the proxy is known.
- **Upstream:** same code in `origin/main` (249bbe33a9a0).
- **Minimal fix:** in `Run`, skip the lookup unless the proxy is known: when the channel has no proxy info, only go on if `nsIProtocolProxyService2::IsEffectivelyDirect()`. (Or do the lookup in `OnProxyAvailable`.) Skipping only means that the background request may start, as it does with a synchronous proxy already.

### 5. WebSocket (and WebTransport) over an existing HTTP/2 connection is never checked for Local Network Access when the address is private

- **CONFIRMED** (reproduced from a web page with default prefs; every link read). **[WEB]**, all platforms.
- **Severity guess: low to moderate.** The page reads and writes a WebSocket to a private host although the user denied the permission. Needs an HTTP/2 server with extended CONNECT (RFC 8441) and an HTTP/2 connection to it in the same partition. For shared addresses (100.64.0.0/10: Tailscale, carrier NAT) `<link rel=preconnect>` makes that connection. For RFC 1918 and unique local addresses speculative connections are refused, so another frame of the page must have opened it with permission, or finding 3.
- **Original fixes:** 2040697 (a1b4e0775593) and 2040386, LNA with connections that were opened for something else.
- **Variant:** `nsHttpConnection::Activate`, netwerk/protocol/http/nsHttpConnection.cpp:658:
  `bool deferPrivate = mConnInfo->FirstHopSSL() && StaticPrefs::network_lna_defer_https_check() && !mTlsHandshaker->NPNComplete();`
  The deferral trusts that a TLS handshake follows, whose `HandshakeDoneInternal` does the check. The inner connection of an extended CONNECT stream (`TryDispatchExtendedCONNECTransaction`, nsHttpConnectionMgr.cpp:2008-2021: `CreateTunnelStream`, `SetInTunnel()`, `DispatchTransaction`) is plain text inside the session: `SetInTunnel` sets `mForcePlainText`, and `SetupSSL(mInSpdyTunnel, mForcePlainText)` marks NPN complete only 17 lines after the check. So the check is put off to a handshake that never comes. Local addresses are still checked at once.
- **Path:** preconnect → speculative `HappyEyeballsTransaction` without a real transaction, allowed by `HappyEyeballsTransaction::AllowedToConnectToIpAddressSpace` on purpose ("the deferred check will re-run when the real txn is eventually dispatched"); `ConnectionEstablisher::RefuseIfLocalAddress` (ConnectionEstablisher.cpp:405) tests `IsIPAddrLocal()`, which doesn't cover 100.64.0.0/10, while `GetIpAddressSpace` counts `IsIPAddrShared()` as Private → HTTP/2 session in the page's connection entry → `new WebSocket()` → `TryDispatchTransaction` → `TryDispatchExtendedCONNECTransaction` → `Activate` with `deferPrivate` → open.
- **Reproducer:** `unshare -rn python3 lna-ws.py` (page on 203.0.113.5, target 100.64.0.7, DENY permission). `fetch()` fails, the first WebSocket fails, after the preconnect the WebSocket opens and gets the server's message, `fetch()` still fails. With `lna-ws.py 192.168.7.7` all fail, because the preconnect is refused.
- **Upstream:** same code in `origin/main`; since 2017712 (e46222ad1776, 2026-05-02), which added the deferral.
- **Minimal fix:** add `&& !mForcePlainText` to `deferPrivate`. And let `RefuseIfLocalAddress`, and `DISABLE_RFC1918` in nsSocketTransport2.cpp:1398, also refuse `IsIPAddrShared()`, so that preconnects don't reach addresses that LNA protects.

### 6. WebTransport connections aren't partitioned: QUIC session tickets and DNS entries are shared between sites

- **CONFIRMED** (reproduced with a page and the HTTP/3 test server; every link read). **[WEB]**, all platforms.
- **Severity guess: low to moderate.** A server that several sites open a WebTransport session to recognizes the browser by the ticket in the QUIC handshake, although cookies are left out of these requests. In Nightly versions the tickets survive a restart. Private windows and containers are kept apart.
- **Original fixes:** 2036591, 2044028.
- **Variant:** `WebTransportSessionProxy::AsyncConnectWithClient`, netwerk/protocol/webtransport/WebTransportSessionProxy.cpp:131-146: `NS_NewChannel(…, /* aCookieJarSettings */ nullptr, …)`, with the regular principal that `WebTransport::Init` sends. `ChooseOriginAttributes` (StoragePrincipalHelper.cpp:54) finds no partition key and no top-level principal, so the connection info, the ticket cache and the DNS cache get the plain attributes.
- **Reproducer:** `unshare -rn python3 wt-ticket.py`: with the key `anon:foo.example.com:PORT`, b.localhost offers the ticket that a.localhost got. The key of a `fetch()` has `^partitionKey=(http,a.localhost)`.
- **Refutation attempts:** connections themselves aren't shared, because each has its own `mWebTransportId`. With `serverCertificateHashes` tickets aren't used.
- **Upstream:** same code in `origin/main`.
- **Minimal fix:** pass the `CookieJarSettingsArgs` of the document or worker in `CreateWebTransportParent` and give them to `NS_NewChannel`, as WebSocket does through its load info.

### 7. Notification icons and the CSP reports of workers have no partition key

- **CONFIRMED** (reproduced; every link read). **[WEB]**, all platforms.
- **Severity guess: low.** No cookies are sent, but the server can link visits: reports of workers on two sites arrive on one connection, and icons come from one HTTP cache for all sites, so an icon with a unique body or ETag is an identifier. Icons need the notification permission on both sites, reports need a worker with a `report-uri`.
- **Original fixes:** 2036591, 2044028.
- **Variants:** `Notification::LoadImageAndShow`, dom/notification/Notification.cpp:859, and `nsCSPContext::SendReportsToURIs`, dom/security/nsCSPContext.cpp:1386, in the branch without a document. Both call `NS_NewChannel` with a principal and no `aCookieJarSettings`.
- **Reproducer:** `unshare -rn python3 no-key.py`. `unshare -rn python3 partition-sweep.py` makes about 55 kinds of requests from a page and its workers and lists those without a key: only these two (icons from windows, workers and service workers), besides the wrong key of finding 1.
- **Upstream:** same code in `origin/main`.
- **Minimal fix:** pass the cookie jar settings of the global: `Notification` can take them from its window or worker, `nsCSPContext` needs them next to `mLoadingPrincipal`. That also lets the reports of workers carry cookies, as those of documents may; add `SEC_COOKIES_OMIT` if they shouldn't.

### 8. A `Partitioned` cookie from script shadows an HttpOnly cookie, even a `__Host-` one (1966397, backed out and not relanded)

- **CONFIRMED** (reproduced). **[WEB]**, script in the same origin (for example an XSS, or a third-party script that a page includes). All platforms.
- **Severity guess: low.** Integrity only. The value of the HttpOnly cookie isn't revealed (`SerializeCookieListTable` empties it), and it can't be evicted this way, because the jars have separate limits. But the server gets two cookies with the same name, and a server that takes the last one uses the script's. For ordinary names a script can do that with a longer `Path` already; `__Host-` names exist to rule this out.
- **Original fix:** 9b3812b2313f (2026-06-09), reverted the next day in ec2106dedfee "for causing Nightly topcrashes". No later commit for the bug in `origin/main` (249bbe33a9a0). The fork has nothing of its own either: `CookieStorage::AddCookie` (netwerk/cookie/CookieStorage.cpp:730, 795) and `CookieServiceChild::AddCookieFromDocument` only look for an HttpOnly cookie under the same origin attributes.
- **Reproducer:** `python3 cookie-shadow.py`. The server sets `__Host-sid=server; Secure; HttpOnly; Path=/`. `document.cookie="__Host-sid=script; Secure; Path=/"` is refused; with `; Partitioned` added, requests carry `__Host-sid=server; __Host-sid=script`, also after the server has set its cookie again.
- **Minimal fix:** only the first part of the reverted patch, without its evictions: in `AddCookie`, if `!aFromHttp` and the partition key isn't empty, refuse the cookie when `FindCookie` finds an HttpOnly cookie with the same host, name and path under the attributes without partition key and the context has access to that jar (`!aIsThirdParty`, or storage access in use); the same in the child. The rest of the patch scanned all cookie entries on every HttpOnly `Set-Cookie` and evicted during reads, which is where I'd look for the crash (I didn't find its cause).

### 9. The DNS lookups of WebSockets and of ICE servers aren't partitioned

- **CONFIRMED** (seen in the DNS cache; every link read). **[WEB]**, all platforms.
- **Severity guess: low**, like 2036591 (sec-low), and a weaker signal: two sites can share bits through the DNS cache, by whether a WebSocket to a chosen host name needs a lookup. With native DNS the cache of the system leaks the same; with DoH this is the only shared cache.
- **Original fix:** 2036591 (fc5ca5d86492), which gave `FailDelayManager` the channel's `mOriginSuffix`. That fix is complete; `WebSocketChannelParent` puts the partition key into the attributes it passes to `AsyncOpen`.
- **Variant:** `WebSocketChannel::DoAdmissionDNS`, netwerk/protocol/websocket/WebSocketChannel.cpp:2924: `dns->AsyncResolveNative(hostName, …, mLoadInfo->GetOriginAttributes(), …)`. The attributes of the load info have no partition key.
- **Second variant:** `NrIceResolver::resolve`, dom/media/webrtc/transport/nriceresolver.cpp:148: `OriginAttributes attrs;` stays empty, so the names of STUN and TURN servers are also shared between containers, normal and private windows (`turn-ticket.py` prints the entry of a private window: suffix empty).
- **Reproducer:** `unshare -rn python3 ws-dns.py` lists the DNS cache after a `fetch()` and a WebSocket to different hosts: the WebSocket's host has an additional entry with an empty suffix.
- **Upstream:** same code in `origin/main`.
- **Minimal fix:** keep the `OriginAttributes` that `AsyncOpenNative` gets (where it makes `mOriginSuffix`, :3453) and use them for the lookup. For ICE, pass the attributes of the document along with the ICE context.

## Weak leads

- [CP] `BackgroundChannelRegistrar::NotifyChannelLinked`: with processes that don't match it returns after `Remove()` has already taken the victim's entry out, so a process that guesses another process's channel id can make that request hang (denial of service only). Fix: compare before removing, or key by (ContentParentId, channelId). Upstream too.
- [CP] `HttpChannelParent::CleanupBackgroundChannel`: `if (!mChannel) return;` leaves an early-hint HttpChannelParent in the registrar (leak only).
- `nsUDPSocket::Close()` without a listener closes `mFD` on the calling thread while a dispatched SetSocketOptionRunnable may use it on the socket thread. No caller found that does so.
- `nsHTTPCompressConv::OnDataAvailable` ignores how much `Read` returned and `streamLen * 3` can wrap; `OpaqueResponseBlocker::OnDataAvailable` ignores `read` too. No stream found whose Available() lies. Hardening.
- `IncrementalTokenizer::FeedInput` loops forever if Read returns 0 while the count isn't used up. Same missing link.
- [CP] `nsJARURI` `AreJARPartsCanonical` never looks at `aJARFile`, so a jar file part with "!/" parses differently as a string. Same innermost URL, no effect found.
- [WEB with its own DNS] `TRR::StoreIPHintAsDNSRecord` stores the address hints of any HTTPS record under its TargetName, so a record of evil.com can put an address into the RESOLVE_IP_HINT entry of victim.com (same partition). TLS still checks the certificate. Upstream too.
- `DictionaryCache::RemoveDictionariesForOrigin` builds the origin with `GetHost()`, without brackets, so clearing the data of an IPv6 literal origin misses its compression dictionaries. `DictionaryOrigin::AddEntry` on a 304 doesn't reset `mCachedPattern` or copy the expiration.
- `TRRQuery` with `network.dns.disableIPv6`: a failed A query completes with NS_OK and no addresses and there is no native fallback. Functional; a debug assertion dereferences null.
- `PlatformPipeReader::AsyncWait` destroys the old callback under its mutex: a possible deadlock at most.
- LNA: the same-origin exemption looks at the channel's `mConnectionInfo` for "rerouted elsewhere", not at a route that the transaction took from an HTTPS record. This is as strong as DNS rebinding over https, which is allowed on purpose.
- LNA: `UDPConnectionEstablisher` has no LNA callback, so even without early data a whole QUIC handshake with a loopback address happens before the check.
- [WEB] The exclusion tables in nsHttpHandler.cpp:2728-2984 (hosts without 0-RTT, without HTTPS upgrade, without HTTP/2 or HTTP/3) are keyed by host only and last until restart: a server can set such bits in one partition and read them in another, also in private windows. After 5 hosts 0-RTT over TCP is off for the whole browser.
- DNS prefetches go out directly in the moments between turning on a proxy filter or VPN and the first proxied request, which calls `MaybeDisableDNSPrefetch`.
- A private OCSP fetch that ends after `last-pb-context-exited` leaves its entry in the cache (keyed by the private id; not followed further).
- `OriginInfo::LockedUpdateUsages`, `LockedTruncateUsages`, `LockedCommitReservation` and others use `mGroupInfo` without the null check of `LockedAdjustReservedUsage`, and 2050407 sets it to null on removal. I found no QuotaObject that is used after that: a null dereference in the parent at worst.
- `NrUdpSocketIpc` (nr_socket_prsock.cpp:1253, 1402) and mozPersonalDictionary.cpp:192, 328 wait on a monitor once, without a loop (the mistake of 2043213). Functional.
- Requests that parent process JavaScript makes for a page (FedCM, related origins of WebAuthn, web app manifests) may lack a partition key like finding 7. Not checked.

Refuted, so that nobody has to look again: `Http2Session::Finish0RTT` as the sibling of 2045847 (strong references hold the session, stream and transaction, and `nsHttpConnection::Close` doesn't touch the session; `lna-tcp-0rtt.py h2 he gone dbg` runs clean in the debug browser); linking a registered redirect channel from another process; a stream filter for a channel of another process; an IndexedDB file actor of another database; script during the index loop of `GetAddInfo`; dictionary data freed under a decoder; a WebSocket's DNS lookup behind a proxy; release assertions in `Http3Session` that a server could reach; weak observers that fail to register (all of the C++ tree checked by script).

## All bugs of the group

| Bug | What | Result |
| --- | --- | --- |
| 1788109 | cookie hosts that a child may use | complete, no variants found; the fork validates more |
| 1966397 | partitioned cookies and HttpOnly | variant: see 8. Reverted upstream (ec2106dedfee), never relanded |
| 1967266 | ClientInfo for the load info of WebSockets | complete, no variants found; read the diff |
| 2027976, 2041610, 2045772, 2045875, 2049392 | nsStandardURL segments from a child | complete, no variants found. `CheckSegmentInvariants` covers most; the order of directory, basename and extension, of the parts of the authority, and the port are not compared, but in the parent `SetSpecInternal` parses the string again. Resolve and the setters not read in full |
| 2046810 | nsStandardURL diagnostics | not security; read with the ones above |
| 2029482 | isInDevToolsContext from a child | complete; 1f8a62d7ada1 was replaced by 4ccf14558de6 |
| 2032140, 2043200 | background channel and redirect ids | complete; two weak leads |
| 2033181 | check for active service workers | complete, no variants found |
| 2036591 | WebSocket FailDelay partition | complete; variants: see 1, 2, 6, 7, 9 |
| 2039707 | proxy DNS strategy for HTTPS-Only | incomplete: see 4 |
| 2040383 | additional section in TRR | complete; weak lead on address hints |
| 2040386, 2040697 | LNA same-origin exemption, Alt-Svc | complete as such; variants: see 3, 5 |
| 2041001 | HTTPS record kept over an alias | complete, no variants found; the resolvers for Unix, macOS, Windows and Android read |
| 2042718 | nsUDPSocket on two threads | complete; weak lead |
| 2043213 | IndexedDB waits for deserialization | complete; other waits without a loop checked by script |
| 2043946 | STOP_SENDING for other HTTP/3 streams | complete, no variants found; read the glue, the session's events and parts of neqo |
| 2044028 | OCSP cache partition, private entries | complete; variants: see 1, 2, 6, 7 |
| 2044536 | tails of encrypted blocks | complete, no variants found; EncryptedRandomAccessStream not read |
| 2045510 | Snappy chunk lengths | complete, no variants found; both files read |
| 2045511 | Close with NS_BINDING_RETARGETED | complete; read the diff and the uses of the token bucket |
| 2045729 | stream control of another manager | complete, no variants found among the storage actors |
| 2045783 | TRRQuery threads | complete; functional weak lead |
| 2045833 | Available() overflow in nsUnknownDecoder | complete; hardening leads |
| 2045847 | HTTP/3 0-RTT adoption | complete; HTTP/2 sibling refuted; see 3 for what adoption skips |
| 2046814 | AsyncPlatformPipes | complete; weak lead |
| 2047920 | auth cache observer | complete, no variants found |
| 2048934 | re-entrant header visitors | complete, no variants found |
| 2048936 | IndexedDB transaction states | complete; what is left is in the third audit |
| 2049840 | dictionary URLPattern off the main thread | complete; weak lead |
| 2050364 | image protocols only for images | complete, no variants found |
| 2050407 | OriginInfo weak pointers | complete; weak lead |
| 2050668 | WebSocket mDataStarted | complete, no variants found |

Not examined: actors that aren't about storage and take other actors (hal, printing, gfx, remote decoders); `Http3WebTransportStream.cpp`; ids of MessagePorts.
