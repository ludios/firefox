# network-streams-cache

File and line references are for `/home/at/tmp/secvar2-src`; "upstream" is `origin/main` 878c1c96d855 (2026-12-24). "[CP]" means that the attacker already controls a content process. Scripts are in `/home/at/tmp/secaudit3/work/network-streams-cache/`; they ran against the test browser of 2026-12-26 (`prime` without the pending commits), and for each finding I compared the code involved with the tree.

## Findings

### 1. The parent trusts `thirdPartyFlags` from the child, which turns off SameSite [CP]

- **Rating:** CONFIRMED, reproduced (`samesite.py`, `samesite.log`).
- **Severity guess:** moderate. It needs a compromised content process, but then crosses a boundary that the parent does enforce: SameSite is decided in the parent for exactly this case.
- **Original:** 2070633, 25862d96494e (`allowSTS` could be set by the child; now parent-only). Also the same family: 2045704 (91f409f7391c), 2068648 (cddc7ce5d382), 2072436 (1048a343e4bb).
- **Variant:** `netwerk/protocol/http/HttpChannelParent.cpp`, `HttpChannelParent::DoAsyncOpen`, line 709:

		httpChannel->SetThirdPartyFlags(thirdPartyFlags);

  The value is `uint32_t thirdPartyFlags` of `HttpChannelOpenArgs` (`netwerk/ipc/NeckoChannelParams.ipdlh`) and nothing checks it.
- **Path:** a content process for evil.test sends `PHttpChannelConstructor` for a credentialed cross-site POST to victim.test with `thirdPartyFlags = THIRD_PARTY_FORCE_ALLOW`, everything else honest → `HttpChannelParent::DoAsyncOpen` → `nsHttpChannel::AddCookiesToRequest` → `CookieCommons::IsSameSiteForeign` (`netwerk/cookie/CookieCommons.cpp:612`) → `ThirdPartyUtil::IsThirdPartyChannel` (`dom/base/ThirdPartyUtil.cpp:277`), where `doForce` skips both the comparison with the loading principal and the one with the parent window → "not foreign" → `CookieService::GetCookiesFromHost` includes SameSite=Strict and Lax cookies.
- **Result:** the honest request had no cookie at all; the one with the flag had `strict=1; lax=1; plain=1` (HttpOnly, unpartitioned). So the process of one site can make authenticated state-changing requests to any other site, and the server's SameSite protection doesn't help.
- **Refuting:** I looked for a legitimate setter of `forceAllowThirdPartyCookie` in a content process. All (`nsContextMenu.sys.mjs`, `DownloadCore.sys.mjs`, `XPIInstall.sys.mjs`) are in the parent; `HttpBaseChannel` copies it on redirect, in the parent. The known hole "the child can set the Cookie header" is different: there the child has to know the cookies, here the parent adds those that the child can't read.
- **Upstream:** has it (`HttpChannelParent.cpp:635`).
- **Fix:** remove `thirdPartyFlags` from `HttpChannelOpenArgs` and make the setter of `forceAllowThirdPartyCookie` fail in a content process, as 25862d96494e did for `allowSTS`.

### 2. A request that should go through a proxy or VPN joins an open direct HTTP/2 connection, if the server sent an ORIGIN frame [no CP]

- **Rating:** CONFIRMED, reproduced (`h2/run.py`, `h2/run_http.py`), with controls.
- **Severity guess:** moderate (privacy). A web server alone does it, no renderer compromise; it shows the user's real address to a site that the user or an extension sends through a proxy.
- **Original:** 2063020, 49efe26ca15f (connections joined on a hash hit without comparing the whole identity).
- **Variant:** `netwerk/protocol/http/nsHttpConnectionInfo.cpp:620`, `nsHttpConnectionInfo::BuildOriginFrameHashKey`: the key has the host, the anonymous and fallback bits, the port, the origin attributes and `viaORIGIN.FRAME`, but nothing about the proxy. `netwerk/protocol/http/nsHttpConnectionMgr.cpp:860`, `nsHttpConnectionMgr::FindCoalescableConnection`, looks that key up for every entry except WebTransport ones, without looking at `ci->UsingProxy()`. The other two places do look: `ConnectionEntry::MaybeProcessCoalescingKeys` (`ConnectionEntry.cpp:1072`) makes no DNS keys for a proxied entry, and `Http2Session::RecvOrigin` registers nothing if the *session* uses a proxy.
- **Path:** direct request to https://site.test → the server sends an ORIGIN frame → `Http2Session::RecvOrigin` → `nsHttpConnectionMgr::RegisterOriginCoalescingKey`. The user turns on a proxy (settings, or an extension's or the built-in VPN's `nsIProtocolProxyChannelFilter`) while that connection is open. Next request to site.test: new `ConnectionEntry` with a proxied `nsHttpConnectionInfo` → `TryDispatchTransaction` → `GetH2orH3ActiveConn` → `FindCoalescableConnection` → `OriginFrameHashKey()` hit → `Http2Session::RealJoinConnection` returns true at once for the same host and port → sent on the direct connection.
- **Result:** with the proxy active, `proxyInfo` of the channel said `socks` (or `http`), but the request came to the server on the old session from the same peer port, and the proxy saw nothing. The same scripts with a server that sends no ORIGIN frame: new session through the proxy.
- **Refuting:** changing the proxy settings doesn't close old connections in this test (that's the `prefs` variant), and `connectionIsolationKey` of the channel filter doesn't get into the key either (the `filter` variant). HTTP/3 is not affected: it has no ORIGIN frame registration, and `Http3Session.cpp:2894` only handles its own `ci`. For *another* origin named in the ORIGIN frame, `RealJoinConnection` also requires a certificate without error bits; I didn't test that with a trusted certificate.
- **Upstream:** has it (both files identical).
- **Fix:** in `FindCoalescableConnection`, `if (ci->UsingProxy()) { return nullptr; }`, next to the WebTransport test.
- **Related, same key, not tested:** neither this key nor the DNS key has the `AnonymousAllowClientCert` bit. With `network.cors_preflight.allow_client_cert` = true (default false) an anonymous request could join a connection that authenticated with a client certificate.

### 3. Three more xpcom streams keep old offsets when they are initialized twice or read after close

- **Rating:** CONFIRMED, all three reproduced (`reinit.py converter`, `reinit.py buffered`, `reinit.py storage`): each returned heap memory that belongs to neither stream.
- **Severity guess:** low to moderate, the same class as the original (sec-moderate). Only privileged JS can call these methods and I found no caller that does it, so this is defense in depth, not something that a page can reach.
- **Original:** 2028871, f6f61b9766a0: `nsConverterInputStream::Init` didn't reset its offsets. That fix covers only `Init` of that one class.
- **Variants:**
  - a. `nsBufferedStream::Init` (`netwerk/base/nsBufferedStreams.cpp:61`), for both the input and the output stream. A second `Init` only triggers `NS_ASSERTION(mStream == nullptr, "already inited")`; it allocates a new buffer (the old one leaks) and resets `mCursor`, but not `mFillPoint`. `ReadSegments` then uses `mFillPoint - mCursor` (heap over-read), and `Fill()` reads into `mBuffer + mFillPoint` with length `mBufferSize - mFillPoint`, which wraps around (out-of-bounds write). Test: `init(4096)`, read 1, `init` with a 16-byte buffer, read 4000 → 4000 bytes, of which 3335 are from neither stream. The write is from reading the code; I only ran the over-read.
  - b. `nsStorageStream::Init` (`xpcom/io/nsStorageStream.cpp:59`): replaces `mSegmentedBuffer` but keeps `mLogicalLength`, `mLastSegmentNum`, `mWriteCursor`, `mSegmentEnd`. Test: `init`, write 100, `init`, write some segments, close, read → the last segment was shrunk to the wrong length, 1134 foreign bytes returned.
  - c. `nsConverterInputStream::Close` (`intl/uconv/nsConverterInputStream.cpp:76`): clears `mUnicharData` and `mByteData`, but not `mUnicharDataOffset`, `mUnicharDataLength`, `mLeftOverBytes`; `Read`, `ReadString` and `ReadSegments` don't check for a closed stream. Test: 5000 characters, `readString(1)`, `close()`, `readString(4000)` → 4000 units of foreign memory.
- **Refuting:** `nsFileInputStream`, `nsFileOutputStream` and the pipe already refuse a second `Init`, and `nsConverterOutputStream::Init` is harmless. `nsInputStreamPump::Init` refuses while the pump is active; `nsAsyncStreamCopier`, `nsStreamListenerTee` and `nsSimpleStreamListener` only replace strong references. nsBufferedInputStream after `Close()` is fine (`CloseBuffer` resets everything).
- **Upstream:** has all three.
- **Fix:** `NS_ERROR_ALREADY_INITIALIZED` in `nsBufferedStream::Init` if `mStream` and in `nsStorageStream::Init` if `mSegmentedBuffer`; reset the three members in `nsConverterInputStream::Close`.

### 4. Icons of declarative push notifications: no Local Network Access check upstream; in the fork they never load

- **Rating:** the fork's part (the icon never loads) is CONFIRMED, reproduced (`push_lna.py`, `mozlog1/`). The upstream part is LIKELY: read, not run (the test browser has the fork's check, which stops the request before it matters).
- **Severity guess:** upstream moderate like the original; the fork has a functional bug, and the hole comes back if that is fixed without the second half below.
- **Original:** 2001265, de4391eeaa52: icons of page notifications were loaded without the site's client, so without its LNA permission and CSP.
- **Variant:** `dom/push/Declarative.cpp`, `FetchIconAndShowNotification` → `image::FetchDecodedImage` with a `moz-remote-image:` URI → `image/remote/RemoteImageProtocolHandler.cpp`, `AsyncReEncodeImage` → `ContentParent::SendDecodeImage` to a process of type Extension → `ContentChild::RecvDecodeImage` (`dom/ipc/ContentChild.cpp:1460`) → a channel with the site's principal, `TYPE_INTERNAL_IMAGE`, no node and no client.
- **Path (upstream):** a site with notification permission and a push subscription sends a declarative message whose icon is `http://192.168.0.1/…`. The LoadInfo has no inner window, no client and no policy container, so `GetParentIPAddressSpace` (`netwerk/base/nsNetUtil.cpp:4413`) gives `Unknown`, for which `IsLocalOrPrivateNetworkAccess` is false: a blind GET to the local network, at any time, without a prompt.
- **Fork:** `NeckoParent::IsValidLoadInfoFrom` refuses the site's principal from the Extension process (`NS_ERROR_CONTENT_BLOCKED`; the log shows `HttpChannelChild::AsyncOpen` followed by `RecvFailedAsyncOpen`, and the server gets no request, also not with LNA turned off). So the notification appears without its icon, for local and public hosts alike.
- **Fix:** let the parent tell the check that this process may load for this principal (as the fork does for other loads that the parent starts), and at the same time use `TYPE_INTERNAL_IMAGE_NOTIFICATION` and set the parent address space of the LoadInfo to Public.

## Weak leads

- `docshell/base/nsDocShellLoadState.cpp`, `ContentTriggeredURILoadIsAllowed`: a `view-source:` URI that the child sends as `SimpleURIParams` or `DefaultURIParams` is no `nsINestedURI`; there's only a `MOZ_ASSERT(nestedURI)` before `nestedURI->GetInnerURI`, so one message crashes the parent with a null dereference [CP].
- `nsStandardURL::Deserialize`: `urlType`, `defaultPort`, `supportsFileURL` and `isSubstituting` are still what the child says; I found no effect.
- `nsSimpleNestedURI::ReadPrivate`, the base URI of `nsNestedAboutURI`, `nsMozIconURI` (size, scale, icon URL), `nsJSURI::Deserialize` (scheme not checked), `nsJARURI` (jar file not reparsed): only hardening.
- `nsStandardURL::SetFilePath` takes `filepath = str.get()` before `str.BeginWriting()`; if the buffer is shared, backslashes may stay in `url.pathname`. Correctness, not verified.
- `WindowGlobalParent::RecvSetDocumentDomain` doesn't compare scheme and port of the child's domain URI; no effect found.
- The child chooses `cookieJarSettings`, `isInThirdPartyContext` and `isOn3PCBExceptionList` in LoadInfoArgs: a compromised process can turn off third-party cookie blocking and partitioning for its own requests.
- `storage/ObfuscatingVFS.cpp`, `obfsDecode` ignores the result of the decryption (integrity only); if the seek in `DecryptingInputStream::ParseNextChunk` fails, `mPlainBuffer` keeps another block (wrong data, not foreign data).
- `sExecutableExts` (`xpcom/io/nsLocalFileCommon.cpp`) has no `.appinstaller`, `.ppkg`, `.vsto`, `.msu`, `.wsb`, `.rdp`, `.theme`, which are of the same class as those just added; `.webloc` isn't in the list that `IsExecutable` uses on macOS.
- Invisible characters that aren't in Unicode category Cf (U+3164, U+2800, U+180E inside a name) survive `SanitizeFileName`: spoofing of the download name only.
- `nsHttpChannelAuthProvider::GetCredentials` uses `cc[0]` of an empty list if `network.http.basic_http_auth.enabled` is false (not the default) and Basic is the only challenge: a bounds crash.
- `CookieStorage::CountCookieBytesNotMatchingCookie` still counts expired cookies (only the CHIPS limit).

## Bugs of the group

"Read" means that I read the fix in the tree and the functions around it, and looked for other places with the same mistake. "Diff only" means just that.

| Bug | What it was | Result |
|---|---|---|
| 1926318 | `javascript:` document got the wrong policy container | complete, no variants found (read) |
| 1994449 (4 commits) | expired cookies counted as existing | complete; see weak leads for `CountCookieBytesNotMatchingCookie`; hardly a security bug |
| 2001265 | notification icons loaded without the site's LNA permission and CSP | variant: see 4 |
| 2014934 | `Dashboard::ConnectionData` had a raw pointer to Dashboard | complete (diff only; the other `mEventTarget` raw pointers in `Dashboard.cpp` were not followed) |
| 2023965 (fix 9154c3703e5b) | `nsSyncStreamListener` freed in its nested event loop | complete, no variants found (read) |
| 2028871 | `nsConverterInputStream::Init` kept old offsets | variant: see 3 |
| 2029482 | the child could turn off ORB with `isInDevToolsContext` | complete, no variants found (read) |
| 2040905 | `nsStandardURL::Deserialize` trusted the segments | complete; see weak leads for the fields that are still not checked (read) |
| 2041248 | NTLM login with empty credentials | complete, no variants found (read; not on Windows) |
| 2044289 (test) | compressed stream converted off the main thread for a JS listener | complete, no variants found (read `nsHTTPCompressConv` and every `CheckListenerChain`) |
| 2045510 (fix 49169cd4134d) | snappy chunk shorter than its CRC | complete, no variants found (read all of `SnappyFrameUtils` and the reading side of `SnappyUncompressInputStream`) |
| 2045704 | LoadInfoArgs and channel flags from the child | variant: see 1. Backed out twice upstream; the landing of 2026-10-13 (c238e4215cd4) stuck and is in the tree |
| 2049069 | extension could open `view-source:jar:file:` | complete, no variants found (read; also ran `checkLoadURIWithPrincipal` for an extension on 16 URLs, nested `about:` pages included: `vsabout.py`) |
| 2050313 | compression dictionaries not partitioned | complete, no variants found. Keys of Alt-Svc, HSTS, OCSP, DNS, TLS tickets, CORS preflight and NEL all have the origin attributes (read only the key functions); preconnect and Early Hints not examined for this |
| 2051013 (test) | inner URI not validated in Deserialize | complete; see weak leads (read) |
| 2051115 | NUL in MIME header parameters | complete, no variants found (read) |
| 2051466 | NTLM answered hosts that aren't in trusted-uris | complete, no variants found (read; UNC paths on Windows only as far as "web content can't load file:") |
| 2051869 (comment only) | comment for 2044536: old or uninitialized bytes in the padding of the last block of EncryptingOutputStream | complete, no variants found (read) |
| 2054644 | alt-data written by a cross-origin child | complete, no variants found (read, with the later fixes 2075726, 2088537, 2081429, 2094165) |
| 2054650 | content policy type of object loads from the child | complete for this type; the family: see 1 |
| 2054736 (3 commits) | DecryptingInputStream: payload length, uninitialized buffer | complete; see weak leads for the failed seek (read) |
| 2055174 | SO_REUSEADDR on Windows server sockets | complete (other users only by `rg`) |
| 2055694 | nonce reuse in NSSCipherStrategy | complete, no variants found (read all callers) |
| 2058098 | wildcards in font paths from the registry | complete, no variants found (read) |
| 2061526 | forged jar: URIs | complete, no variants found (read) |
| 2063020 (2 commits) | HTTP/2 connection joined on a hash collision | variant: see 2 |
| 2063680 | CacheIndexRecordWrapper destroyed beside its refcount | complete as far as examined (fix read; other users of that refcounting macro only listed) |
| 2067465, 2072501 | extensions missing from the executable lists | complete; gaps in the lists: see weak leads |
| 2067976 | Linux broker: path handling | complete, no variants found (read the broker's path code) |
| 2068372 | inner URI of nsSimpleNestedURI not reparsed | complete; see weak leads for `ReadPrivate` (read) |
| 2068378 | pass-through data given to a main-thread listener on another thread | complete, no variants found (read) |
| 2068416 | late cache callback after the backstop timeout | complete, no variants found (read) |
| 2068448 | `MaybeBecomeUntrusted` not called on a redirect in the same process | complete, no variants found (read) |
| 2068648 | LoadInfo flag that a child could set | variant: see 1 |
| 2069395 | race in the component manager's memory report | complete (diff only) |
| 2069638 | SQLite temporary files not encrypted | complete, no variants found (read) |
| 2069910 | upload stream read by two readers | complete, no variants found (read, with 2073679, 2075411, 2076450) |
| 2070633 | `allowSTS` from the child | variant: see 1 |
| 2071069 | 32-bit math in nsStorageStream | complete for the math; another bug in the same class: see 3b |
| 2071379 | PlatformPipeLink destroyed on the wrong thread | complete (diff, and the closing code; Windows part not examined) |
| 2071658 | nsSyncStreamListener::Read without a grip | complete, no variants found (read) |
| 2072048 | data race on `nsHostRecord::mFromStaleCache` | complete (diff only) |
| 2072411 | race in DecryptingInputStream | complete. The task says that it never relanded; it did, under another number: "Bug 2072409", 61632478aac6, followed by 2079259 (061bc48b8776) and the fork's de4fade87e29. The tree has the mutex |
| 2072436 | child could use `redirectTo` | variant (same family): see 1 |
| 2072629 | jar: was loadable by anyone | complete, no variants found (read) |
| 2075533 | case of the extension in the executable check | complete; macOS `.webloc`: see weak leads |

Not examined at all: the Android channels (GeckoView content), WebSocket over HTTP/2 beyond the call to `GetH2orH3ActiveConn` that it shares with finding 2, and ECH in coalescing.
