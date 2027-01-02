# network-streams-cache

Paths are relative to /home/at/code/firefox/firefox, at HEAD of `prime`. Scripts for the reproductions are in /tmp/secvar/work/network-streams-cache/. "b9" is the optimized build of this fork in ~/tmp/ffperf/bin/b9 (it has the upstream fixes).

Note: fork commit 1c05d36504e4 turns off MOZ_DIAGNOSTIC_ASSERT, so upstream fixes that rely on one don't stop anything in this fork's builds.

## Findings

### 1. A content process can still desync an HTTP/1 connection through framing headers

- **Rating:** CONFIRMED. The parent's half is reproduced (what it writes to the socket when the channel has such headers); the IPC half is read, no forged IPC message was sent.
- **Severity guess:** moderate. Needs a compromised content process, but the effect leaves that process: keep-alive connections are shared by all processes (within an OriginAttributes/partition key, and the child supplies the partition key in its load info; I saw no check of it in BackgroundUtils.cpp but didn't follow that up). The next request on the connection, or its response, is confused.
- **Original fix:** bug 2087733, 4cef10af907e, "Cap the transaction content-length" (related: 2059211, 2059236). The child's `Content-Length` header could be different from the real length of the upload stream.
- **Variant:** netwerk/protocol/http/nsHttpTransaction.cpp, `nsHttpTransaction::Init`:

      if (requestBody && !mRequestBodyIsStreaming) {
        ...
        if (NS_SUCCEEDED(requestHead->GetHeader(nsHttp::Content_Length, declaredLength)) &&
            nsHttp::ParseInt64(declaredLength.get(), &parsedLength)) {
          requestContentLength = parsedLength;
        }

  Four holes, the first is the simplest:
  1. If the child sends a body but no `Content-Length` header at all, GetHeader fails and nothing is capped or refused. Only the child's `ExplicitSetUploadStreamLength` ever sets this header; the parent (`InternalSetUploadStream`) never adds it. The server sees a request without a body, and the whole body is the next request.
  2. The two-argument `nsHttp::ParseInt64` (nsHttp.h) needs the number to be the whole string. For `"5 "`, `"5\t"` or `"5, 5"` it fails, the cap falls back to the real stream length, and the header still goes out as it is.
  3. Nothing refuses a `Transfer-Encoding` header from the child. With `Transfer-Encoding: chunked` plus a Content-Length, the server uses the chunked framing in the body, and what follows the last chunk is the next request.
  4. `Content-Length: N` without an upload stream isn't handled (the `if (requestBody ...)`), so the server takes the first N bytes of the next request on that connection as the body.
- **Path:** compromised child, PHttpChannel constructor/AsyncOpen args, `HttpChannelParent::DoAsyncOpen` (copies all `requestHeaders` with SetRequestHeader), `HttpBaseChannel::SetRequestHeaderInternal` (checks only IsValidToken / IsReasonableHeaderValue), `nsHttpRequestHead::SetHeader`, `nsHttpTransaction::Init`, ConvertRequestHeadToString, HTTP/1 socket.
- **Reproduced (parent side):** framing.js with xpcshell b9 and a raw server, output in framing.out. The body is `AAAAAGET /next HTTP/1.1\r\n\r\n`. With `Content-Length: 5` only `AAAAA` goes out (the upstream fix works). With no Content-Length, `5, 5`, `5\t` or an added `Transfer-Encoding: chunked` everything goes out and the connection is reused; so is a GET with `Content-Length: 40` and no body.
- **Extensions:** webRequest (`RequestHeaderChanger.setHeader`) and declarativeNetRequest (`ModifyRequestHeaders.setHeaderImpl`) call setRequestHeader in the parent and only check `Host`. So an extension with the host permission can also remove Content-Length or add Transfer-Encoding. Read only, not tried.
- **Tried to refute:** web content can't set these (forbidden header names, checked in the child). The parent has no such check. HTTP/2 and HTTP/3 aren't affected (own framing). Streaming uploads fail on HTTP/1 before anything is written.
- **Fix:** in DoAsyncOpen, refuse or drop `Transfer-Encoding` and any `Content-Length` that isn't digits only. Better: the parent always writes Content-Length from its own length, and drops the header when there is no body.

### 2. Clearing the cache by origin forgets the second origin

- **Rating:** CONFIRMED, reproduced.
- **Severity guess:** low to moderate, privacy. Data the user or a site asked to delete stays in the disk cache and is served again, until the next start of the browser (in one case for good).
- **Original fix:** bug 2108745, 1729bf3a2194, "Use the same origin serialization everywhere when clearing cache entries" (also 2079409, 2091166: entries that survive clearing).
- **Variant:** netwerk/cache2/CacheFileContextEvictor.cpp, `CacheFileContextEvictor::AddContext`:

      if (mEntries[i]->mInfo && mEntries[i]->mInfo->Equals(aLoadContextInfo) &&
          mEntries[i]->mPinned == aPinned &&
          (mEntries[i]->mOrigin.Equals(aOrigin) ||
           mEntries[i]->mBaseDomain.Equals(aBaseDomain))) {
        entry = mEntries[i].get();

  - Clearing by origin leaves mBaseDomain empty, so for two such clears the second half of the `||` is always true. The second origin reuses the first one's entry, which goes on filtering on the first origin. Only the `ce_...` file of the second is written, so it is cleared at the next start.
  - The branch for a null load context info ("we want to delete everything") drops all pending entries and their files. ClearBaseDomain also comes with a null info, and that isn't everything: pending origin evictions are lost for good.
  - `WasEvicted` ignores origin and base domain: while an eviction is pending, every entry of the same context that is opened counts as evicted (over-clearing, so only a functional problem).
  - Introduced by bug 1863250 (4a1c96e74054).
- **Path:** `NetworkCacheCleaner.deleteByHost` (toolkit/components/cleardata/ClearDataService.sys.mjs) calls clearOriginsByPrincipal for http and then https, back to back, with the same OriginAttributes. The https entries always survive. Users of it: extension `browsingData.removeCache({hostnames})`, GeckoView clearHostData. `Clear-Site-Data: "cache"` from two origins of one partition key while the first eviction runs hits it too.
- **Reproduced:** xpcshell of b9, `run.sh` with clear.js, p1.js, p3.js; results in out_*.txt (index ready, 56 s after start). `one`: only https://a.example cleared (as it should be). `host` (http://a, then https://a): https://a.example/1 is still served. `two` (https://a, then https://b): b still served. `base` (origin a, then base domain b): a still served and its eviction file is gone.
- **Tried to refute:** EvictEntries runs at the EVICT level, after both AddContext events (OPEN_PRIORITY), so timing doesn't save the http/https case. test_deleteFromHost in test_network_cache.js only checks http, so it passes.
- **Fix:** `&&` instead of `||`; in the null-info branch drop pending entries only when both aOrigin and aBaseDomain are empty; compare origin and base domain in WasEvicted; add an https and a two-origin case to the test.

### 3. A redirected Early Hints preload bypasses the page's CSP and Connection-Allowlist

- **Rating:** CONFIRMED, reproduced.
- **Severity guess:** low to moderate. An attacker who can inject markup or hints needs a URL on an allowed host that redirects; without a hint the CSP stops that redirect.
- **Original fix:** bug 2090938, 1b00f58c686d and 668867dcf4b5 (the child didn't know about redirects of early hint preloads). Also a sibling of bug 2084600, cdd7770a7a08, "Block Early Hints with the Connection Allowlist".
- **Variant:** netwerk/protocol/http/EarlyHintPreloader.cpp. `MaybeCreateAndInsertPreload` checks CSP and allowlist for the first URL only, with a temporary secCheckLoadInfo and a synthetic ClientInfo. `EarlyHintPreloader::OpenChannel` makes the real channel with NS_NewChannel without ClientInfo or policy container.
- **Path:** page with CSP; 103 with `Link: <allowed/redir>; rel=preload; as=script`; 302 to a host that isn't allowed; `nsContentPolicy::AsyncOnChannelRedirect` (dom/base/nsContentPolicy.cpp) runs in the parent, but `LoadInfo::GetPolicyContainer()` is null, so CSPService::ConsultCSPForRedirect and ConnectionAllowlistsService::ConsultForRedirect check nothing; `EarlyHintPreloader::AsyncOnChannelRedirect` accepts everything; `HttpChannelChild::OnStartRequest` takes earlyHintFinalURI without a CSP check.
- **Reproduced:** `hints.py hint|nohint` and headless firefox b9. CSP `script-src http://127.0.0.1:18101`; the hinted script redirects to http://127.0.0.1:18102/evil.js. With the hint evil.js ran (it fetched /EVIL-SCRIPT-RAN); without the hint it was never fetched.
- **Tried to refute:** the mixed content check does work in the parent; CSP and allowlist don't.
- **Fix:** give the real channel's LoadInfo the ClientInfo and policy container of the hint, and check the final URI in the child on OnStartRequest as well (the CSP of the final document may be different from that of the 103). Simpler: refuse cross-origin redirects of hint preloads.

### 4. A response with a Transfer-Encoding other than chunked still uses Content-Length and keeps the connection

- **Rating:** CONFIRMED, reproduced (5 bytes are taken as the whole body and the connection is reused).
- **Severity guess:** low to moderate. Needs an intermediary that frames the response differently (proxy, or a server behind a front end).
- **Original fix:** bug 2085814, ccc7a1b68968, "Don't reuse the connection when chunked is not the final transfer coding".
- **Variant:** netwerk/protocol/http/nsHttpTransaction.cpp, `nsHttpTransaction::HandleContentStart`: the new DontReuse() is inside `if (Version() >= v1_0 && HasHeaderValue(Transfer_Encoding, "chunked"))`. For `Transfer-Encoding: gzip` (or `xchunked`, `chunked;q=1`) with `Content-Length: 5` Firefox reads 5 bytes and reuses the connection. RFC 9112 6.3 says the body then runs until the connection closes.
- **Path:** server response, ParseHead, HandleContentStart, content length from the header, connection goes back to the pool, the rest of the body is parsed as the next response.
- **Reproduced:** framing.js: for `gzip`, `xchunked`, `chunked;q=1` and `identity` the body is "hello" and the next request goes out on the same connection. `chunked, gzip` (the case fixed upstream) waits for the close and isn't reused.
- **Tried to refute:** nsHttpConnection::CanReuse only notices data that is already in the socket at that moment.
- **Fix:** if there is any Transfer-Encoding whose final coding isn't chunked: ignore Content-Length and call DontReuse().

### 5. The ban on file:///proc/ is bypassed by an escaped slash

- **Rating:** CONFIRMED, reproduced.
- **Severity guess:** low (defence in depth: needs something that can already load file: URLs).
- **Original fix:** bug 2100903, e1d6d4057ba3.
- **Variant:** netwerk/base/nsNetUtil.cpp `NS_IsProcFilePath` compares the native path as it is. `net_GetFileFromURLSpec` (nsURLHelperUnix.cpp) unescapes `%2f` after the URL parser has resolved dot segments, so the path can still contain `..`, `.` and `//`.
- **Reproduced:** `proc.js` in xpcshell b9. `file:///tmp%2f..%2fproc/self/comm`, `file:///.%2f/proc/self/comm` and `file:///tmp/%2e%2e%2fproc/self/comm` open and return data. The plain form, `////proc`, `%2e/proc` and `/%2fproc` are refused. `jar:file:///tmp%2f..%2fproc/self/fd/9!/x` also gets past the check in nsJARChannel::LookupFile (it fails later because it isn't a zip).
- Symlinks to /proc (/dev/fd, /dev/stdin) aren't blocked either; a comment in the fix says that is known.
- **Fix:** normalise the path lexically before comparing, or refuse `%2f` in file: URLs.

## Weak leads

- nsHttpTransaction::ParseHead drops a `\r` at the end of a network read before it knows whether LF follows (`5\r` then `0\r\n` gives `50`): the mistake that 2061501 removed from the chunk decoder. Bare-LF header lines are still accepted for proxied requests.
- nsHttpConnection::CanReuse looks only at `mSocketIn->Available()`, not at `mInputOverflow`, and Activate() discards the overflow: excess bytes after a response are dropped and the connection is reused.
- After 204/304/HEAD/1xx, LocateHttpStart skips up to 64K of junk before the next status line (long-standing).
- DecryptingInputStreamBase::Init checks only with MOZ_ASSERT that the base stream is seekable, then uses WrapNotNullUnchecked. A compromised child that sends EncryptedFileInputStreamParams around a non-seekable stream (or with a block size that EncryptedBlock's release asserts refuse) can crash the parent. Null dereference or release assert only, no memory corruption found.
- DecryptingInputStream::ReadSegments calls the writer with its mutex held and trusts numWritten.
- nsBufferedOutputStream::WriteSegments trusts the reader (`mCursor += read`) and may loop on NS_OK with 0 bytes; similar trust in nsBufferedInputStream::Fill, nsMultiplexInputStream (NS_ASSERTION only) and nsStorageInputStream::ReadSegments (siblings of 2105062; no caller found that overclaims).
- nsBufferedInputStream::Clone/GetCloneable/Serialize test `mBufferStartOffset`, which is 0 after the first Fill, so a partially read stream is cloned without its buffered data.
- SlicedInputStream: Clone doesn't copy mCurPos; OnInputStreamReady loses the callback on the WOULD_BLOCK path; Deserialize calls SetSourceStream before it sets mExactLength.
- nsMultiplexInputStream::ReadSegments drops `read` when the writer fails later; nsStorageInputStream::Seek truncates to uint32.
- InputStreamLengthWrapper::Deserialize takes any length from the other process, also a negative one (the constructor asserts >= 0); the HTTP path is covered by the exact-length slice.
- NonBlockingAsyncInputStream closes the inner stream under its lock in Available/AsyncWait, but Read/ReadSegments/Seek take no lock: safe only if the inner stream locks itself.
- nsAHttpConnection::Release keeps the "count 0, then mRefCnt = 1, then dispatch the delete" pattern that 2098776 removed from Http2StreamBase, with nsWeakPtr able to resurrect. TLSTransportLayer::DispatchRelease lacks a null check of gSocketTransportService.
- Http3TransportLayer/Http3StreamTunnel use plain threadsafe refcounting and SupportsWeakPtr, with no release on the socket thread.
- Http3TransportLayer::GetPeerAddr returns 127.0.0.1 as a placeholder (matters only if somebody classifies it; OnStartRequest skips proxied loads).
- TRRService::Get() is a raw pointer used off the main thread (nsHostResolver, TRR) and may race with ~TRRService at shutdown.
- DNS.cpp: NetAddr::operator== returns `strncmp` for AF_LOCAL (inverted); IsLoopbackAddr's `ntohl` on a u64 matches too much; fec0::/10, NAT64 (64:ff9b::/96, 64:ff9b:1::/48) and 6to4 with a private IPv4 inside count as Public.
- Documents loaded through a proxy have an Unknown address space, so local network access checks never apply to them (looks intended).
- HTTP/3: `convert_h3_to_h1_headers` forwards `transfer-encoding` and `connection` (HTTP/2 drops them) and doesn't sanitise the `:status` value.
- `network.http.http2.max_header_list_size` (2093321) has a limit in Nightly only; elsewhere it is 0, no limit.
- Early hint preloads: the redirect count and timing-allow state of redirects aren't forwarded to the child.
- 2103045: the container switch clears the referrer, but the `Origin` header of a POST would still come from the triggering principal (not verified whether such a navigation can be switched).
- ClearOriginInternal returns early if one entry's URI or origin fails, which skips the disk eviction.
- HttpBaseChannel::TransparentRedirectTo dereferences mAPIRedirectTo even when RedirectTo refused.
- ProcessPartialContent checks the total size, but not that Content-Range starts at the cached size.

## Checked and refuted

- Local network access through the proxy's address: `nsHttpChannel::OnStartRequest` skips UpdateCurrentIpAddressSpace when there is a proxy.
- HTTP/2 CONTINUATION flood on an unknown stream: h2flood.js; RecvContinuation ends the session with PROTOCOL_ERROR.
- Path traversal in SubstitutingProtocolHandler: res.js with `%2e%2e%2f`, `..%2f`, `..%00`, `..%252f`, `%5c`, `;` on resource:// and moz-src:// finds nothing.
- ExtensionProtocolHandler NewStream/NewFD: scheme check, Normalize and Contains after resolving; NewFD opens only the registered JAR. NeckoParent restricts page-thumb, wallpaper and page-icon to the privileged about process; AI streams have their own check.
- 2090279 now keeps the subject of a notification alive until later. Looked for a subject that is notified from its own destructor (it would be used after free): ~nsDocShell sets mIsBeingDestroyed first, ~nsFrameMessageManager, ~nsWindowWatcher and ~GVAutoplayPermissionRequest pass other objects that are held strongly.
- The fork's cache of Xray lookups (dd1a58a8e682) is also weak and unknown to the cycle collector, like the remote proxy cache of 2090586. It holds functions and values found for a live realm, not reflectors with C++ objects to unlink, and every sweeping or compacting GC empties it. No problem found.
- HTTP/3 trailers are ignored by neqo. DecryptingInputStream: offsets stay within the plain buffer also for payload lengths chosen by the sender.

## Bugs in the group

| Bug | What it was | Result |
|---|---|---|
| 2047860 | embedder policy ignored when matching early hint preloads | variant: see 3 (another gap in the same preloads) |
| 2052689 | address classes of IPv4-mapped IPv6 | complete, no variants found (weak: NAT64, 6to4) |
| 2059236 | upload stream shorter or longer than its length | variant: see 1 |
| 2061501 | bare LF in chunked coding | complete; weak lead in ParseHead |
| 2062797 | tests for 2054736 | not security (tests only); stream code read |
| 2072541 | third-party context from windowless documents | complete, only its test was backed out; read the diff and its state |
| 2072871 | Secure cookies filtered per content process | complete, no variants found; read only the diff |
| 2074251 | two terminal decisions on InterceptedHttpChannel | complete, no variants found |
| 2078005 | invalid characters in chrome: URLs | complete, no variants found (relanded after a backout) |
| 2079409 | cache metadata of short files; clearing pinned entries | complete; clearing: see 2 |
| 2081429 | alt-data producer binding | complete, no variants found |
| 2081561 | locking in seekable/cloneable streams | complete; weak leads for clones and nonblocking streams |
| 2083094 | decrypting stream reported as cloneable | complete, no variants found (weak: seekable) |
| 2084710 | /etc/hosts entries handled off the main thread | complete; read only the diff |
| 2084718 | CacheFileInputStream dropped without the lock | complete, no variants found |
| 2085814 | reuse when chunked isn't the final coding | variant: see 4 |
| 2086293 | HTTP/2 output queue without limit | complete, no variants found |
| 2087733 | Content-Length of the child not capped | variant: see 1 |
| 2090279 | notifications during GC | complete for the callers changed; read only the diff and destructors, no survey of other notifications |
| 2090586 | remote proxy cache and the cycle collector | complete, no variants found; read only the diff and the fork's Xray cache |
| 2090776 | compression dictionaries for unreadable responses | complete, no variants found |
| 2090892 | raw inner transport in TLSTransportLayer | complete, no variants found |
| 2090938 | redirects of early hint preloads | variant: see 3 |
| 2091166 | DispatchAfterPendingOpens missed dequeued opens | complete; clearing: see 2 |
| 2093256 | repeated HTTP/2 pseudo-headers | complete, no variants found |
| 2093321 | size of HTTP/2 header blocks | complete (weak: limit in Nightly only) |
| 2094165 | alt-data stream validated but not delivered | complete, no variants found |
| 2095086 | files resolved when comparing URLs | complete; read only the diff |
| 2095769 | incomplete entry completed for another request | complete (weak: start of Content-Range) |
| 2096552 | separate IO thread for worker datachannels | complete; read only the diff |
| 2096678 | CRLite for S/MIME and client certificates | complete, no variants found |
| 2096704 | WebTransport OnSessionReady target | complete; read only the diff |
| 2098463 | content type hints on file channels | complete; read only the diff |
| 2098776 | Http2StreamBase released off the socket thread | complete; weak lead in nsAHttpConnection |
| 2099999 | certificate change on renegotiation | complete, no variants found |
| 2100266 | HSTS partition keys with trailing dot | complete; read only the diff |
| 2100903 | ban of file:///proc/ | variant: see 5 |
| 2102039 | deadlock in the websocket channel | complete; read only the diff |
| 2102235 | checks in InitWithPath (Windows) | complete; read only the diff |
| 2102351 | alt-data without a producer marker | complete, no variants found |
| 2103045 | referrer when switching containers | complete; read only the diff (weak: Origin of a POST) |
| 2104069 | cookies and auth headers in logs | complete, no variants found |
| 2104364 | whitespace before unescaping in substituting protocols | complete, no variants found |
| 2104785 | storage access retry after OnStartRequest | complete, no variants found |
| 2105062 | stale DATA frame size, overclaiming writer | complete; weak leads for other streams |
| 2105312 | path in the wallpaper placeholder | complete, no variants found |
| 2106052 | downstream errors in nsDeflateConverter | complete; read only the diff |
| 2108563 | Happy Eyeballs for Alt-Svc validation with proxies | complete; read only the diff |
| 2108745 | origin serialization when clearing the cache | variant: see 2 |
| 2109312 | suspended cache writer bypassed | complete, no variants found |

## Not examined

- nsPipe3.cpp and EncryptingOutputStream weren't read; PartiallySeekableInputStream doesn't exist in this tree any more.
- neqo itself (only the glue and the handling of trailers and interim responses).
- Whether the parent validates the partition key that a child sends with its load info (matters for the reach of finding 1).
- Method CONNECT from a compromised child on proxied connections.
- Finding 1 with a real forged IPC message, and with an extension.
- Windows and macOS code beyond the diffs.
