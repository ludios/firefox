# Group network-storage (networking only)

Tree: /home/at/tmp/secaudit6-src (e3174bbb2a0b). Upstream: origin/main = 249bbe33a9a0. Everything here comes from reading the code; nothing was reproduced (no browser was started).

## Findings

### 1. The string members of nsHttpHandler are still raced between the main, "TRR Background" and socket threads

- Rating: CONFIRMED (every link read; not reproduced). Severity: low (sec-other / sec-low): memory corruption in the parent is possible in principle, but web content controls neither the moment nor the data, and the window is microseconds.
- Original fix: bug 2036896 "Fix nsHttpHandler accept-encoding and user-agent data races". Landed and reverted three times; the last action in the tree is the revert ad50f4008fe3 (2026-05-22, of 55e56023a759, 201cb16c2438 and 223a281e68cb, "failures at nsStringFlags.h"). Never relanded: 9dee33cf5ab5 (bug 2077484) later made only the numeric pref members atomic. Nothing in fork-commits.txt. So both upstream and the fork are open.
- Where: netwerk/protocol/http/nsHttpHandler.h:623-628 (`mAcceptLanguages`, `mHttpAcceptEncodings`, `mHttpsAcceptEncodings`, `mDictionaryAcceptEncodings`, `mDefaultSocketType`) and 635-655 (`mUserAgent`, `mSpoofedUserAgent`, `mUserAgentOverride`, the components, plain `bool mUserAgentIsDirty{true}`, `bool mAcceptLanguagesIsDirty{true}`). No lock, no thread assertion.
- Writers:
  - `UserAgent()` (nsHttpHandler.cpp:973-990) builds lazily, on whichever thread calls: `if (mUserAgentIsDirty) { BuildUserAgent(); mUserAgentIsDirty = false; } return mUserAgent;`. `BuildUserAgent()` (992-1056) is `mUserAgent.SetCapacity(...)`, `Assign`, and about 15 `+=`. `Init()` builds it eagerly only in the `#if DEBUG` log block (491), so in a release build the first request builds it.
  - main: `PrefsChanged` (1276-1293: `general.useragent.compatMode.firefox`, `general.useragent.override` straight into `mUserAgentOverride`, Android `use_device`), `SetAcceptEncodings` (2063-2078), `network.socket.default-socket-type` (1532/1542), `SetAcceptLanguages` (2032-2061), which sets `mAcceptLanguagesIsDirty = false` *before* it computes and assigns `mAcceptLanguages`.
- Readers off the main thread, none with a lock:
  - TRR Background: `TRR::SendHTTPRequest` -> `DNSUtils::CreateChannelHelper` (calls `gHttpHandler->CreateTRRServiceChannel` when not on main) -> `HttpBaseChannel::Init` -> `AddStandardRequestHeaders` (nsHttpHandler.cpp:723-800: `UserAgent(..)`, `mAcceptLanguages`, `mHttpsAcceptEncodings`).
  - Socket thread: `nsHttpConnection::MakeConnectString` (nsHttpConnection.cpp:2237), `HttpConnectionUDP::CreateProxyConnectStream` (HttpConnectionUDP.cpp:626), both `gHttpHandler->UserAgent(...)`; `DefaultSocketType()` in DnsAndConnectSocket.cpp:1213 and ConnectionEstablisher.cpp:502 (keeps a reference).
- What goes wrong:
  - (a) Start-up with DoH on: the first DoH channel (the TRR confirmation) on TRR Background and the first channel on main both see `mUserAgentIsDirty` and run `BuildUserAgent()` on the same nsCString. `SetCapacity`/`+=` of one thread replace and release the buffer that the other is appending to: heap use after free, or a garbled User-Agent for the rest of the session. The captive portal check usually builds the string on main first, which is why this isn't seen.
  - (b) Start-up, or a change of `intl.accept_languages`: TRR Background sees `mAcceptLanguagesIsDirty == false` while main is still in `mAcceptLanguages.Assign(buf)`, and copies an nsCString whose pointer, length and flags don't belong together.
  - (c) After a change of one of the prefs (user, policy, about:config): a CONNECT on the socket thread or a DoH request copies a string that main is assigning.
- Refutation tried: whether something forces the first build on main before the first TRR channel (only the DEBUG block does); whether TRR channels skip the standard headers (they don't: `HttpBaseChannel::Init` is shared; TRR::SendHTTPRequest afterwards clears some of them, by then the race has happened); whether the pref callbacks are forwarded to the socket thread (no).
- Who: nobody on purpose. [WEB] none; timing at start-up, or a pref change by the user/policy. All platforms, needs DoH or a proxy with CONNECT.
- Fix: build the UA eagerly on main, at the end of `Init()` and of `PrefsChanged()`, and drop `mUserAgentIsDirty`; put these strings into one `DataMutex`/`RWLock`-guarded struct and let the getters return copies (`nsCString`, a shared buffer, so it's cheap); in `SetAcceptLanguages` clear the flag together with the assignment, under the lock. (The reverted patch 55e56023a759 did this for the UA and the accept-encodings with `GetUserAgent(bool, nsCString&)`, a mutex each and an eager `RebuildUserAgent()`; it did *not* cover `mAcceptLanguages` or `mDefaultSocketType`. Why `nsStringFlags.h` complained isn't in the tree; note that `mUserAgentOverride.IsVoid()` has to survive a copy.)

### 2. nsPACMan compares `mPACURISpec` on the PAC thread while the main thread assigns it (Windows)

- Rating: CONFIRMED (every link read; not reproduced, needs Windows). Severity: low (sec-other): a read of a freed or too short heap buffer for the length of one string comparison. The result is a wrong "equal/not equal", at worst a crash. Nothing is written and no data leaks.
- Original fix: the sweep of bugs 2036666 to 2036932 (most alike: 2036666, d4e930a23033, string arrays that a pref callback changes while the classifier thread reads them). The tests of the sweep run on Linux, where this path doesn't exist.
- Where: netwerk/base/nsPACMan.h:274 `nsCString mPACURISpec;` (no lock, no annotation; its neighbours `mPACStringFromDHCP` and `mLoader` are guarded).
  - Writer, main: `nsPACMan::LoadPACFromURI` (nsPACMan.cpp:534), `mPACURISpec.Assign(aSpec);`. (`AssignPACURISpec`, 664, does the same, but only during a load, when the reader keeps out.)
  - Reader, "ProxyResolution" thread: `nsPACMan::ProcessPending` (866-868): `mSystemProxySettings->GetPACURI(PACURI)) && !PACURI.IsEmpty() && !PACURI.Equals(mPACURISpec)`.
- Path: Windows, proxy setting "Use system proxy settings" (the default), and a PAC URL in the system's settings. Only there `GetMainThreadOnly` is false, so that `SetupPACThread` (nsProtocolProxyService.cpp:1456-1464) gives nsPACMan the settings object. Each query then runs the comparison; main assigns when the PAC URL changes, when a failed load is retried (`AsyncGetProxyForURI`, 464-468) and when the proxy settings are reconfigured.
- Refutation tried: `ProcessPending` returns early if `IsLoading()`, and `LoadPACFromURI` sets `mLoader` before it assigns. So the window is from that check to the end of the comparison; nothing closes it, and the call to Windows for the system's settings (`GetPACURI`) lies inside it. On Linux, macOS and Android `mSystemProxySettings` is null here, so nothing is read.
- In upstream too. Who: nobody on purpose; a change of the network's proxy settings has to coincide with a request.
- Fix: put the string into a `DataMutex`, like `mLoader`, and copy it out before the comparison. `mAutoDetect` and `mProxyConfigType` are only read on other threads as plain values and can become atomics.

## Weak leads

Races (upstream has all of them):
- nsHostResolver.cpp:308: bug 2031968 moved `mNCS = nullptr` out of the locks; `hasConnectivity` (1012-1016, under mQueue.mLock on other threads) tests it and then dereferences it: null dereference at shutdown only.
- TRRService.cpp:689-692 sets `sTRRBackgroundThread = nullptr` without mLock while TRRThread_locked/IsOnTRRThread (574, 590) copy the RefPtr under mLock on other threads: shutdown only.
- nsDNSService2.cpp:801 writes `mForceResolve` without mLock, read under mLock at 963 on any thread: hidden pref `network.dns.forceResolve`, tests only.
- nsHttpHandler.cpp:2282 sets `mActivityDistributor = nullptr` on main; 2986-3014 check and then use it on other threads: shutdown only.
- nsSocketTransport2: `mNetAddrIsSet`/`mSelfAddrIsSet` are relaxed atomics that publish the plain `mNetAddr`/`mSelfAddr`: a stale or half-written address is possible on ARM. Release/acquire would do.
- WebSocketChannel.cpp:3409 `GetSecurityInfo` (main) uses `mTransport` while `CleanupConnection` (2348, socket thread) releases it: would be a use after free, but nothing in the tree reads `nsIWebSocketChannel.securityInfo`. Simplification: remove the attribute.
- nsHttpTransaction.h:647 `SecurityCallbacks()` returns a raw pointer after it has dropped the lock; no callers. Simplification: remove it.
- WebTransportSessionProxy: `mChannel` is cleared on main without mMutex (`OnStopRequest`, `OnRedirectResult`, `AsyncConnectWithClient`), and `CloseSession` takes and cancels it under mMutex on the socket thread. Unreachable today, because `WebTransportParent` only closes once the session is ready; worth a lock before somebody adds another caller.
- nsHttpNegotiateAuth.cpp `GetNextTokenCompleteEvent::Cancel` (main) passes `mCreds` by reference while the worker may still assign it; only together with a failure code (I didn't read every receiver).

Iteration over live containers (siblings of 2037986):
- ConnectionAttemptPool.cpp:155 `CloseAllConnectionAttempts` still loops over the live `mAttempts` while it calls `Abandon()`. I found no `Abandon()` that changes the pool synchronously, and the iterator of an nsTArray is bounds-checked, so hardening only: move the array out first, as `TimeoutTick` does now.
- Http2Session.cpp:254 `Shutdown` loops over the live `mStreamTransactionHash` and `mTunnelStreams`; HTTP/3 moves its tunnel list out first (Http3Session.cpp:458) because closing one stream can remove another. No such path found for HTTP/2.
- nsHttpConnectionMgr walks `mCT` in a dozen places while it closes connections and dispatches transactions. An insertion during such a walk would rehash the table under the iterator (use after free, no check in release). `HandleFallback` and `DoSpeculativeConnection` do insert synchronously, from the close callback of a `FallbackTransaction`, but only if that closes with success, and every close I followed inside the walks passes an error or ends a session that has no streams. Safe today by that convention only; walking a copy of the entries would make it independent of it.

Addresses and DNS:
- `NetAddr::IsIPAddrLocal()` doesn't include loopback (127/8, ::1) or 100.64/10. So DoH answers and HTTPS hints with such addresses pass `network.trr.allow-rfc1918=false`, and `RefuseIfLocalAddress` (ConnectionEstablisher.cpp:412) and `DISABLE_RFC1918` (nsSocketTransport2.cpp:1398) let a preconnect through: a TCP or TLS handshake with a local port without a prompt, whose outcome the page doesn't see. Real requests still meet the Local Network Access check. The fifth audit already asked for 100.64/10 here.
- Alt-Svc: `AltSvcOverride::GetAllow1918` (AlternateServices.cpp:1173) allows private addresses on purpose for the validation, so `Alt-Svc: h2="192.168.1.1:443"` of any https site makes the browser start a TLS (or for h3 a QUIC) handshake with that address without a prompt. No request is sent without a valid certificate for the site, and I see nothing that the site could observe.
- TRR::SaveAdditionalRecords / StoreIPHintAsDNSRecord: `Reset()` and `mResolving++` on a record after GetHostRecord dropped the lock; wrong bookkeeping only.

Messages that nobody sends, or only behind a pref (siblings of 2015647):
- PWebTransport `GetMaxDatagramSize`: no sender in the tree. The handler (WebTransportParent.cpp:1112) is harmless. Simplification: remove the message, `RecvGetMaxDatagramSize` and `mMaxDatagramSizeResolver`.
- [CP] PUDPSocket `JoinMulticast`/`LeaveMulticast`: honest senders only with `dom.udpsocket.enabled` (off), but the parent doesn't check the pref, so a content process with a `stun` socket can join multicast groups. Data stays behind the STUN filter.
- nsIAboutModule.idl, comment of `MAKE_LINKABLE`, still names `IsSafeToLinkForUntrustedContent()`, which 2027087 removed.

## Table

Depth: "read" means the fix and the code around it in this tree; the sweep for siblings is described where it went further.

| Bug | What it was | Verdict |
| --- | --- | --- |
| 2015647 | unused `HttpChannelParent::RecvSetCookies` | complete. Checked every parent-bound message of netwerk/**/*.ipdl, PTCPSocket, PTCPServerSocket, PUDPSocket, PWebTransport, PStunAddrsRequest, PWebrtcTCPSocket and PCookieStore for a sender (by name, and for the less usual ones also for a caller): only PWebTransport `GetMaxDatagramSize` has none, see weak leads. PSocketProcess no longer exists. PCookieService `SetCookies` validates with `aFromHttp = false` |
| 2024251 | nsDNSRecord::iter pointed into an addr_info that could be replaced | complete, no variants found (other iterators and blocked list updates read) |
| 2027087 | `IsSafeToLinkForUntrustedContent` was a second list of linkable about: pages | not security (refactoring). Read all entries of both redirectors and the modules for blank, cache, cache-entry, newtab/home, debugging, devtools-toolbox and compat: only blank and srcdoc have MAKE_LINKABLE, and only they get a moz-safe-about inner URI; the inner URI is checked after deserialization. No entry with a wrong combination of flags found |
| 2031968 | deadlock: DNS callbacks ran under nsHostResolver locks | reverted twice, relanded as e5f8e818b59c and present; complete except for a shutdown weak lead. 2033898 was a race in the test |
| 2034172 | nsStandardURL::Deserialize didn't check query and ref against the path | complete, no variants found. What Resolve, SetHost, SetFilePath("") and Merge rely on and nobody checks: a directory segment exists, the file path isn't empty, the order of the parts of authority and file path. All moot in the parent, which parses the string again (`network.ipc.reparse_deserialized_uri`, default true), and `AppendToSubstring` refuses negative lengths. No actor passes raw URIParams on from one child to another |
| 2041408 | nsStandardURL::ReadPrivate lacked the scheme checks | complete; now both use `CheckSegmentInvariants` and both reparse. nsSimpleURI, nsSimpleNestedURI, nsNestedAboutURI, SubstitutingJARURI and BlobURL reparse or compare with the outer spec; nsJARURI, nsMozIconURI, nsJSURI: only the hardening leads of earlier audits |
| 2035915 | DNSPacket.cpp integer overflow in the bounds checks | complete, no variants found (every length and offset, compression pointers, SVCB parameters, additional records read). The tree has no ODoH code any more, only the skip reasons |
| 2036666 | UrlClassifierFeatureBase mTables/mHosts | complete. `mExceptionList`, the exception hostnames and the e-mail domain list are main thread only |
| 2036668 | nsSocketTransport2::mConnectionFlags | complete; see weak lead on `mNetAddrIsSet` |
| 2036895 | Dashboard::mEnableLogging | complete |
| 2036896 | nsHttpHandler accept-encoding and user agent strings | **variant: see 1** (fix reverted upstream, hole open) |
| 2036898 | nsSocketTransportService2::mKeepaliveEnabledPref | complete; other members of the service read |
| 2036900 | HTTPSRecordResolver::mTransaction | complete |
| 2036906 | CacheEntry::mDoomCallback | complete. CacheEntry, CacheFile*, CacheFileIOManager, CacheIndex, CacheStorageService members checked for a lock or a single thread |
| 2036907 | WebTransportSessionBase::mListener | complete; see weak lead on `WebTransportSessionProxy::mChannel` |
| 2036909 | HttpBaseChannel::mLoadFlags | complete |
| 2036928 | win32 link monitor flags | complete; the macOS, Linux and Android monitors read too |
| 2036930 | TRRService::mParentalControlEnabled | complete; strings and sets of TRRService are under mLock |
| 2036931 | CookiePersistentStorage::mCorruptFlag | complete |
| 2036932 | nsSocketTransport2 DNS result fields | complete |
| 2037986 | ConnectionAttemptPool changed while TimeoutTick walked it | complete; hardening for three similar loops in weak leads |
| 2040382 | private addresses in HTTPS record hints | complete for A, AAAA, hints and additional records; loopback and 100.64/10 see weak leads. Native resolvers don't filter, by design. Alt-Svc hosts aren't filtered either (weak lead); real requests over them meet the Local Network Access check |

Other members found in the sweep: nsPACMan, **see 2**. Read and fine: compression dictionaries, AlternateServices, nsHttpConnectionInfo, TLSTransportLayer, Http2StreamTunnel, HttpBackgroundChannelParent, NetworkConnectivityService, nsServerSocket, ThrottleQueue, RequestContextService, nsEffectiveTLDService, TransportSecurityInfo, CommonSocketControl, nsSSLIOLayerHelpers, client auth, CertVerifier, and every pref callback registered in netwerk/ and security/manager.

Not examined: HttpChannelChild and AltDataOutputStream members beyond their declarations, nsBufferedStreams, netwerk/sctp, the Rust side of neqo_glue and happy_eyeballs_glue.
