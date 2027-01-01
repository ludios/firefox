# network-http

Tree: /home/at/tmp/secaudit7-src (b7849d4f0b61). Upstream: origin/main 249bbe33a9a0.

## Findings

### 1. A page with its own WebTransport server crashes the whole browser (null dereference on the parent's socket thread)

- **CONFIRMED, reproduced** in `/home/at/tmp/secaudit7/ff` in 3 of 3 runs, each time within seconds of the page starting. Stack from the core dump of one run (two of the three cores were identified as "Socket Thread" of the parent; the stack was read in one): `Http3WebTransportSession::SetAnticipatedConcurrentIncomingUnidirectionalStreams` (Http3WebTransportSession.cpp:801) < `WebTransportSessionProxy::SetAnticipatedConcurrentIncomingUnidirectionalStreams` (WebTransportSessionProxy.cpp:555) < `WebTransportParent::RecvSetAnticipatedConcurrentIncomingUnidirectionalStreams`.
- **Severity: low to moderate.** Denial of service of the whole browser at the will of a page, no memory corruption: the pointer is always null.
- **Origin:** sibling of 2022733 / 2028291 (WebTransportSessionProxy's state read on one thread while another one changes it). Those made the proxy's fields safe; this is the same window, where the proxy says ACTIVE although the session under it is closed.
- **Where:** `netwerk/protocol/http/Http3WebTransportSession.cpp`, `SetAnticipatedConcurrentIncomingUnidirectionalStreams` and `SetAnticipatedConcurrentIncomingBidirectionalStreams`:

      mSession->SetWebTransportAnticipatedConcurrentIncomingUnidirectionalStreams(
          mStreamId, aValue);

  `RegisterSendGroup` directly above begins with `if (mRecvState != ACTIVE) { return NS_ERROR_NOT_AVAILABLE; }`, as do the other methods that the proxy calls, except `RequestOutgoingDatagramProgress`; its only caller returns earlier when the session is closed, but it should get the same check. These two have none, and `Http3WebTransportSession::Close` does `mSession = nullptr;`.
- **Path:**
  1. Page: `new WebTransport("https://its-server/")`, then sets `anticipatedConcurrentIncomingUnidirectionalStreams` in a loop. `WebTransport::SetAnticipated...` sends an IPC message as soon as `mChild` exists, also before `ready`.
  2. Server: answers 200 and closes the session at once. Socket thread: `WebTransportSessionProxy::OnSessionClosed` sees `!mStopRequestCalled`, so it only queues itself in `mPendingEvents`; `mWebTransportSession` stays set. `CloseWebTransportConn` then closes the connection, `Http3Session::Shutdown` calls `Http3WebTransportSession::Close`, and `mSession` is null.
  3. Main thread: `OnStopRequest` sets the state to ACTIVE and dispatches `NotifySessionReady` to the socket thread, where it waits behind the page's IPC messages.
  4. Socket thread: the next setter message passes `mState == ACTIVE && mWebTransportSession` and calls into the closed session.
- **Refutation tried:** the window ends in `NotifySessionReady`, which runs the queued close; but the page's messages are queued ahead of it. Certificates are no obstacle for an attacker: `serverCertificateHashes` accepts a self-signed one (read, not tried; the test imports a CA).
- **Upstream has the same code.**
- **Fix:** `if (mRecvState != ACTIVE) { return; }` at the start of both functions, as in their neighbours.
- **Who / platforms:** [WEB], all platforms (`network.webtransport.enabled` is on).
- **Reproduce:** `cd /home/at/tmp/secaudit7/work/network-http && nice -n 10 unshare -rn timeout 110 python3 -u wt-anticipated.py`. Prints `browser exit status: -11`. It uses the tree's own `http3server` and its `/closeafter0ms` path.

### 2. An HTTP/2 server can set or clear the Alt-Svc mapping of any other https origin (ALTSVC frame with userinfo in its origin)

- **CONFIRMED, reproduced** once with `/home/at/tmp/secaudit7/ff` for storing a mapping (the browser opened a TLS connection for the other origin at a host:port of the server's choice). That `clear` expires an existing mapping is read, not run.
- **Severity: low.** An alternate is only used for requests after the browser has validated it with a certificate for the real origin, so no request goes to the attacker. What is left: loss of HTTP/3 and Alt-Svc for other sites, blocked updates, connections with another site's name to a place the attacker chooses. If an operator serves several names with one certificate, a server for one name can also reroute the others.
- **Origin:** sibling of 2018378 (f3d7a25efbc0, AltServiceParent: who may change Alt-Svc mappings, and for which origin). That actor no longer exists; this is the same question for the HTTP/2 frame.
- **Where:** `netwerk/protocol/http/Http2Session.cpp`, `Http2Session::RecvAltSvc`. For a frame on stream 0, the check uses a host that is cut out of the string by hand:

      specifiedOriginHost.Assign(origin.get() + 8, origin.Length() - 8);
      ...
      int32_t colonOffset = specifiedOriginHost.FindCharInSet(":", 0);
      if (colonOffset != kNotFound) { specifiedOriginHost.Truncate(colonOffset); }
      if (okToReroute) { ssl->IsAcceptableForHost(specifiedOriginHost, &okToReroute); }

  while `UpdateAltSvcEvent::Run` gives the whole string to `NS_NewURI(getter_AddRefs(uri), mOrigin)` and uses `uri->GetHost()` and `GetPort()`.
- **Path:** the server of `foo.example` sends ALTSVC on stream 0 with origin `https://foo.example:443@victim.example`. The checked host is `foo.example`, which is the connection's own name, so `CommonSocketControl::IsAcceptableForHost` returns true at once. The URI's host is `victim.example` (the rest is user and password). `AltSvcMapping::ProcessHeader(..., originHost, ..., callbacks = nullptr, ..., mCI->GetOriginAttributes(), mCI)` then does for `victim.example`:
  1. value `clear` or `ma=0`: `ClearHostMapping(originHost, originPort, originAttributes)`, which calls `SetExpired()` on the mappings of that origin, validated ones too;
  2. otherwise `UpdateAltServiceMapping`, which stores an unvalidated mapping and starts a validating connection to the given host and port with SNI `victim.example`. While that runs, real updates for the origin are ignored.

  The origin attributes are those of the connection. So a third-party server embedded in a page reaches the mappings in the same partition, including those of the page's own site.
- **Refutation tried:** the same frame with origin `https://control.example` is refused (no connection in the reproducer), so the check is meant to stop this. The comment above it says it is "a non critical function because any alternate route created has to be verified anyhow"; that holds for routing, not for clearing or for the connection attempts. `network.http.altsvc.enabled` is on.
- **Upstream has the same code.**
- **Fix:** ignore an origin that contains `@`, `/`, `?`, `#` or `\` after the scheme, or parse it once (`NS_NewURI` works off the main thread for https) and check that URI's host, and pass host and port on instead of the string. The hand-written cut also gets `[::1]:443` wrong (it checks `[`), which only loses a mapping.
- **Who / platforms:** [WEB] (hostile server), all platforms.
- **Reproduce:** `cd /home/at/tmp/secaudit7/work/network-http && nice -n 10 unshare -rn timeout 110 python3 -u altsvc-userinfo.py`. The line `port 31113 TLS ClientHello, SNI = victim.example` is the bug; the page only visited `foo.example.com:31112`, and the control frame sent before it makes no connection.

## Weak leads

None of these was reproduced. All are in upstream too, unless it says otherwise.

- **WebTransport over HTTP/2 crashes the parent when the server opens a unidirectional stream** (`network.webtransport.http2.enabled` is off by default, so not reachable now; fix before it is turned on). `Http2WebTransportStream::WriteMaintenanceCapsules` and `TakeOutputCapsule` call `mSendStreamPipeIn->AsyncWait(...)` for every stream in `mIncomingStreams`, but an incoming unidirectional stream only gets `InitInputPipe()`, so that pointer is null. Path: server sends WT_STREAM with id 3, then the page sends anything.
- Same pref-off code, other holes left beside 2022282 and 2024658: `Http2WebTransportSession::OnOutputStreamReady` passes `mWriteOffset - mStartOfData` to `OnStreamDataSent` after every partial write, so bytes are counted more than once, `mUsed` passes `mLimit`, and `SenderFlowControlBase::Available()` wraps to a huge number (flow control of the peer no longer respected; no memory error); `CLOSE_WEBTRANSPORT_SESSION` and parse failures only log, the session goes on; `CapsuleParser` buffers a capsule of any announced length; `CapsuleDecoder::Decode(size_t)` passes the length on as `uint32_t`; nobody calls `OnStreamClosed`, so streams stay until the session ends.
- `HttpChannelParent::RecvResume` isn't matched with an earlier `RecvSuspend` of the same child. [CP] can therefore undo suspensions that the parent made itself (webRequest blocking, URL classifier, StreamFilterParent) and let a request go on before the decision. Effect after that not followed. A count of the child's own suspensions would fix it.
- `Http3Session::TryActivatingWebTransportStream` uses `mStreamIdHash.Get(wtStream->SessionId())` after only a MOZ_ASSERT: null dereference if neqo still accepted a stream for a session that necko has dropped. I found no order of events that does this.
- `HttpConnectionUDP::Close` calls `mHttp3Session->Close(reason)` without a local reference, unlike `CloseTransaction` in the same file, whose comment explains why it holds one. No caller found that doesn't hold the connection or the session.
- `Http2Session`: the walks over live containers ("first frame must be SETTINGS", `RecvGoAway`, `Shutdown`), the raw `Http2StreamBase*` in `mGoAwayStreamsToRestart`, and `Http2StreamWebSocket::CloseStream` calling `mTransaction->Close()` before it clears its session all need a synchronous call back into the session from `nsHttpTransaction::Close`. I read that function: there is none now.
- `HttpChannelParent::ContinueRedirect2Verify` and `RecvCancel` call through the member `mRedirectCallback` and null it afterwards. No path found that replaces it during the call.
- `nsHttpChannelAuthProvider::OnAuthAvailable`: if `GetAuthorizationMembers` fails, it calls `OnAuthCancelled` but doesn't return, and then writes `*ident` through an uninitialized pointer. The failure would need `GetCurrentPath` or `GetScheme` of a valid URI to fail. Add the `return`.
- The same function since 2023116: the getters of `aAuthInfo` can run JS, which could cancel the channel and null `mAuthChannel` before `GenCredsAndSetEntry` uses it. Chrome code only.
- `ObliviousHttpChannel::VisitRequestHeaders` walks `mHeaders` while the visitor runs (pattern of 2023959). Chrome code only.
- `DocumentLoadListener::OnStatus`: possible null dereference if `GetLoadingBrowsingContext()` is null.

Ordinary bugs seen on the way, not security: in `Http2Session`, a changed SETTINGS_INITIAL_WINDOW_SIZE and the restart after the session window opens skip `mTunnelStreams` (a WebSocket can hang); cancelling a stream between HEADERS and CONTINUATION ends the whole session.

Looked for and not found:

- Re-entrancy (2023279 and the others): `AsyncOpen` of InterceptedHttpChannel, TRRServiceChannel and ObliviousHttpChannel, ParentChannelListener, HttpChannelParent, EarlyHint*, nsBaseChannel, nsLoadGroup, the notification points of nsHttpChannel that I read: a strong reference is held by the function, by its caller or by a posted event.
- Races: `nsHttpConnectionInfo` is now immutable (2024670). The cache backstop timer of nsHttpChannel: `OnCacheEntryCheck` on the cache I/O thread writes, `OnCacheWaitTimeout` and `CancelInternal` on the main thread read, all under `mCacheWaitLock`. Happy Eyeballs: cancellation is posted to the socket thread.
- The socket process is gone from the tree (no `PSocketProcess`, `HttpTransactionParent` or `AltServiceParent`). So 2018378 and 2024233 have nothing left to protect, and the observer of `network:socket-process-crashed` that dropped `mConnMgr` on the main thread while the socket thread used it (2024663) is gone too.
- neqo: I tried to reach `panic!("Stream readable after being closed!")` in `recv_message.rs` with a response that QPACK blocks and whose end arrives in the same packet as the missing table entry. The event is removed when the end is read (`recv_stream_complete`), and a stream is listed as blocked only once. `:status` is checked to be three digits before the glue copies it unsanitized.

## Bugs of the group

All diffs and bug files were read. "Siblings" says what else was read for it. `git log 249bbe33a9a0 --grep` for each bug shows no fix that is backed out now (2024233, 2024658, 2024661, 2024662 were backed out for build or crash reasons and landed again).

| Bug | What it was | Result |
|---|---|---|
| 2018378 (f3d7a25efbc0) | AltServiceParent used an nsProxyInfo with refcount 0 | complete; the actor is gone. No other function in netwerk/ returns such a raw pointer to a caller that doesn't hold it. On "who may change Alt-Svc for which origin": variant, see 2 |
| 2022282 (ed499427ccd5) | WT_RESET_STREAM reliable size over HTTP/2 stored before the check | complete; code is behind a pref that is off; weak leads 1 and 2 |
| 2022733 (ddcc3a9be98f) | WebTransportSessionProxy::mServerCertHashes used on two threads | variant: see 1 |
| 2023116 (7f4c18352f09) | static_cast of a JS-implementable nsIAuthInformation | complete, no variants found; the other casts in netwerk/ that I looked up are of builtinclass interfaces; two weak leads |
| 2023120 (e5d4a605b3cd) | ScopedRequestSuspender held a raw request | complete, no variants found |
| 2023279 (8b96a0804045) | nsHttpChannel::AsyncOpen without a reference to itself | complete, no variants found (sibling channels read) |
| 2023302 (f52c2f07157a) | null mResponseHead in ClearHeaders | complete; not every other use of mResponseHead was traced |
| 2023959 (674992d22cee) | ReplacedHttpResponse headers changed during a visit | complete; one chrome-only weak lead |
| 2024233 (261e265e55a3) | HttpTransactionParent released on the wrong thread | complete; class is gone |
| 2024245 (64dae07e8b2e) | Tickler not thread-safe | complete, no variants found (Android only) |
| 2024258 (77d5b8ae49a4) | nsLoadGroup freed during observers | complete, no variants found (rest of the file and its callers read) |
| 2024260 (517a8e4a48fb) | nsRequestObserverProxy cleanup | complete, no variants found |
| 2024367 (e503e0b5bfa3) | IPDL reference taken after the constructor was sent | complete, no variants found (all such actors of AltData/CacheEntryWriteHandle read) |
| 2024658 (5995d96de3ab) | write sizes of WebTransport over HTTP/2 | the fixed computation is right; the accounting beside it isn't, see weak lead 2; pref off |
| 2024661 (b03e34ddf2d0, b0c7bf89e643) | DeleteChannel of a newer channel with the same id | complete; only the weak lead that audit 5 already has |
| 2024662 (1a0043ba323c, 01499af96f70) | early-hint observers held weakly | complete, no variants found (EarlyHint* read) |
| 2024663 (4801d8c4b9a1) | Dashboard read the connection manager on the socket thread while the main thread freed it after a crash of the socket process | complete, that way of freeing it is gone; `RequestSockets` and `RequestDNSInfo` still use gSocketTransportService directly, chrome only |
| 2024664 (b2f713c29f12) | ObliviousHttpChannel::mStreamListener replaced | complete, no variants found |
| 2024665 (4cab4c0a963f) | nsIReplacedHttpResponse implementable in JS | complete, no variants found |
| 2024668 (2d897027baaf) | use after free through mContinueHandshakeDone in Activate() | complete, no variants found (the other stored continuations read) |
| 2024669 (6544d787dedf) | nsHttpActivityDistributor freed during observers | complete, no variants found |
| 2024670 (796ab7cdedce) | connection info hash key changed on another thread | complete; superseded by the immutable class |
| 2024671 (a37e9718b163) | excluded HTTP/2 and HTTP/3 origins without the lock | complete, no variants found |
| 2028291 (577d483bab0a) | WebTransport CloseSession on two threads | variant: see 1 |
| 2030136 (19f346155e09) | Happy Eyeballs cancelled on the wrong thread | complete; superseded by a strong reference; other weak pointers of that code read |

Not read, or only in part: `DnsAndConnectSocket.cpp` after line 330 (the older path, used when Happy Eyeballs is off), parts of `nsHttpChannel.cpp` and `ConnectionEntry.cpp`, and the neqo crates apart from header checks, response reading, QPACK blocking and the datagram queue.
