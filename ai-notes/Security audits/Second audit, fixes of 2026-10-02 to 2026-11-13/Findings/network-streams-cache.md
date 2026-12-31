# network-streams-cache

File and line references are for `/home/at/tmp/secvar2-src`. "[CP]" means that the attacker already controls a content process. Reproducers are in `/tmp/secvar2/work/network-streams-cache/t/`.

## Findings

### 1. FetchParent gives a content process the bodies of cross-origin responses [CP]

- **Rating**: CONFIRMED, reproduced (`t/fetchparent.py`, `t/srv.py`; build of 2026-12-26 without the pending commits; the files concerned don't differ in the audited tree in a way that matters).
- **Severity guess**: high for site isolation (sec-high class: any cross-site response that is fetched with cookies can be read), nothing without a compromised content process.
- **Original fix**: bug 2045704 (`c238e4215cd4`), which refuses LoadInfo types that a content process forges, and the first audit's fixes for #79 and #81 (`nsContentSecurityManager::ChildMayReadResponse`, `mWithholdBody`, the type checks in `HttpChannelParent::DoAsyncOpen`). All of these live in `HttpChannelParent` only.
- **Variant**: `dom/fetch/FetchParent.cpp`, `FetchParent::RecvFetchOp` (~100-345). It validates the principal and refuses only navigation types and `TYPE_INTERNAL_FORCE_ALLOWED_DTD`. `aArgs.request().contentPolicyType()` is otherwise used as is by `FetchDriver::HttpFetch` in the parent for `NS_NewChannel`.
- **Path**: compromised process sends `PFetch::FetchOp` with mode `no-cors` and a type such as `TYPE_INTERNAL_XMLHTTPREQUEST`, `TYPE_WEB_IDENTITY`, `TYPE_SAVEAS_DOWNLOAD` or `TYPE_OBJECT` -> `HttpBaseChannel::ShouldBlockOpaqueResponse` (`netwerk/protocol/http/HttpBaseChannel.cpp` ~3490-3565) returns false for these external types, and `ShouldFilterOpaqueResponse` filters only fetch, ping and beacon -> `FetchParent::OnResponseAvailableInternal` -> `InternalResponse::ToParentToChildInternalResponse` (`dom/fetch/InternalResponse.cpp` ~167) serializes `GetUnfilteredBody` and the unfiltered headers and URL list -> the child has the whole body.
- **Tried to refute**: with the honest type (`TYPE_FETCH`) the same request gives an empty body and no headers, so ORB does protect this path otherwise. With types 11, 33, 43 and 57 the full JSON body of the cross-origin victim came back. The same request through `HttpChannelChild` gives NetworkError. PFetch is on by default (`dom.workers.pFetch.enabled`), and is used for fetches in workers and keepalive fetches of the main thread.
- **Upstream**: has it too.
- **Also**: `cookieJarSettings`, `isThirdPartyContext` and `isOn3PCBExceptionList` come from the child unchecked in the same message (from reading only).
- **Fix**: in `RecvFetchOp`, when the actor's process is a content process, refuse each `contentPolicyType` whose external type isn't `TYPE_FETCH` (the constructor of `Request` already resets it to `TYPE_FETCH`; only chrome code overrides it). As a second line, run the check of `ChildMayReadResponse` in the parent before `ToParentToChildInternalResponse` is given an unfiltered body.

### 2. The proxy's password and HTTP auth credentials reach every content process [CP]

- **Rating**: CONFIRMED, reproduced (`t/proxyauth.py`, `t/proxy.py`).
- **Severity guess**: moderate. A compromised process of any site learns the credentials of the user's proxy, with Basic in plain text. Needs an authenticating HTTP proxy.
- **Original fix**: bug 2061509 (`42b66c408816`, "Do not serialize Set-Cookie headers").
- **Variant**: `netwerk/protocol/http/HttpChannelParent.cpp`, `HttpChannelParent::OnStartRequest` (~1440-1500). It sends the request's headers to the child after it removed only `nsHttp::Cookie`. `ParamTraits<nsHttpHeaderArray>` (`PHttpChannelParams.h` ~181) strips only Set-Cookie.
- **Path**: `nsHttpChannelAuthProvider::SetAuthorizationHeader` puts `Proxy-Authorization` and `Authorization` in the same `mRequestHead` -> `OnStartRequest` -> `SendOnStartRequest` with `requestHead->Headers()` -> `HttpChannelChild::mRequestHead`.
- **Tried to refute**: observed in the content process of `http://evil.example`: `Proxy-Authorization: Basic ...` in the clear on the document's channel and on image loads, and `Authorization` for a page with HTTP auth. WWW credentials are at least partitioned by top-level site; proxy credentials aren't.
- **Upstream**: has it too.
- **Fix**: clear `Authorization` and `Proxy-Authorization` in `cleanedUpRequestHeaders` too, unless the child set them itself (keep the child's own `Authorization`).

### 3. The process of `http://example.com` can write Secure, `__Host-` and `__Secure-` cookies of `https://example.com` [CP]

- **Rating**: CONFIRMED by reading.
- **Severity guess**: low. It breaks the promise of cookie prefixes; the cross-scheme separation of site isolation is the only thing at stake.
- **Original fix**: bug 2054666 (cookie service: what the parent accepts from the child).
- **Variant**: `netwerk/cookie/CookieServiceParent.cpp`, `CookieServiceParent::SetCookies` authorizes with `ContentProcessHasCookie(baseDomain, OA)`, which is true for any access, also `eNonSecureOnly`. `CookieValidation::ValidateForHost` then takes "potentially trustworthy" from the child's `aHost`. `WindowGlobalParent::RecvSetCookies` compares only base domains.
- **Tried to refute**: the sibling `CookieStoreParent::SetRequestOnMainThread` does require `eAll`; `RecvGetCookieList` is safe since `ValidatePrincipal` fails for the https principal.
- **Upstream**: has it too.
- **Fix**: require full access in `SetCookies` when the cookie is Secure (or when `aHost` is https).

## Weak leads

- `HttpChannelParent::RecvDocumentChannelCleanup` sets `mChannel = nullptr` at any time; later `OnDataAvailable`/`OnStopRequest` dereference it (null dereference in the parent by a misbehaving child).
- `dom/serviceworkers/ServiceWorkerScriptCache.cpp:854` fills `InternalHeaders` with guard None in the parent, so `Set-Cookie` (also HttpOnly) of the script's response is stored in the DOM cache that the site's process reads.
- `CookieStruct.schemeMap` and `isPartitioned` (without Secure or a partition key) from the child aren't checked in `SetCookiesFromIPC`.
- `CookieServiceParent::SetCookies` computes `requireHostMatch` and then passes false to `ValidateForHost`; no effect found, since a public suffix's cookie key isn't consulted for its subdomains.
- Bug 2083626 (`modules/libjar/nsZipArchive.cpp`, `nsZipArchive::BuildFileList`): the offset-4 layout is still accepted for every archive that has no End Of Central Directory record. `centralOffset` starts as 4, the scan leaves it alone when it finds no `ENDSIG`, and the loop accepts `ENDSIG64` as terminator. Reproduced with `t/zip4.py`: `nsIZipReader` opens and tests `t/e64.zip`, which has no end record (Python's zipfile refuses it). No effect found, because parent, child and signature check now all parse it alike; the mismatch between processes that the fix is about is gone. Fix: set `centralOffset` to 0 before the scan.
- Bug 2078279 (`netwerk/base/nsFileStreams.cpp`, `nsFileStreamBase::DoOpen`, `NO_MAGIC_FILES`): only `PROC_SUPER_MAGIC` is refused. A symlink to `/proc/self/fd/N`, where N is a memfd (shared memory) of the parent, opens with the magic of tmpfs and passes (magic and readable content verified with a Python test, not in the browser). The user would have to pick such a link by itself, since `GetFilesHelper` skips links inside a directory.
- Bug 2076744 (`netwerk/dns/nsDNSService2.cpp`, `nsDNSService::PreprocessHostname`): `.onion` is checked before `NS_DomainToASCIIAllowAnyGlyphfulASCII`, so a name in full-width letters that reaches the resolver without going through nsStandardURL (PAC `dnsResolve`, STUN/TURN host) becomes `.onion` after the check. The page itself picks such a name, so little leaks; the callers weren't traced to the end. `BasePrincipal::GetIsOnion` and the hiding of the onion source in `nsHttpChannel.cpp` don't strip a trailing dot (pref off by default).
- `netwerk/protocol/http/HttpConnectionUDP.cpp` (~358-380) never sets `ANONYMOUS_CONNECT_ALLOW_CLIENT_CERT` for HTTP/3 (function only: client certs are withheld, not leaked).
- `SlicedInputStream::Seek(NS_SEEK_END)` takes `Available()`, which is the rest of the slice, for its total length: wrong position after a partial read, still inside the slice. `DecryptingInputStream::Clone` and `Serialize` of a partially read stream start again at 0.
- `netwerk/streamconv/converters/nsHTTPCompressConv.cpp`: gzip and deflate ignore the count that `iStr->Read` returns, so a short read would inflate stale bytes of the buffer. No caller with short reads found.
- `netwerk/cache2/Dictionary.cpp`: `DictionaryOrigin::AddEntry` with `aNewEntry == false` would call `oldEntry->Write(mEntry)` with a null `mEntry`, but is dead code, as the only caller of `ParseDictionary` passes true. `GetEncodedString` steps past a trailing `\` in the metadata (needs a corrupted disk cache).
- `nsViewSourceChannel::Open` calls itself without end (stack overflow); only a synchronous open by chrome code gets there.

## Every bug in the group

"Diff" means that I read the diff and the code right around it. "Traced" means that I also read the callers or siblings that are named.

| Bug | What it was | Result |
|---|---|---|
| 2003766 | several Content-Type headers, wrong type after a load from the cache (fix `7b2a8b4bb6f2`, test in this period) | complete, no variants found; traced (`GetOriginalHeader` stays valid while the callback changes the array) |
| 2029718 | storage statements destroyed off the main thread while JS helpers keep raw pointers | complete, no variants found; traced (`Finalize`, `Connection::Release`, both finalizers) |
| 2045704 | LoadInfo and channel flags from the child unchecked | variant: see 1 |
| 2054644 | alt-data across origins (test) | complete, no variants found; traced |
| 2054666 | cookie base domain from the child | variant: see 3, and weak leads |
| 2057104 | nsStandardURL length after encoding | complete, no variants found; traced (all setters, `Deserialize`, nsSimpleURI) |
| 2059961 | WebTransport callbacks on a stale target after `RetargetTo` | complete, no variants found; diff |
| 2061509 | Set-Cookie serialized to the child | variant: see 2, and the ServiceWorkerScriptCache lead |
| 2072437 | cache entry check against the cache-wait timer | complete, no variants found; traced |
| 2073015 | macOS policies from sources that a standard user can write | complete, no variants found; read all commits and the other readers of preferences; not run (no Mac) |
| 2073584 | NTLM state shared between channels | complete, no variants found; diff |
| 2073679 | upload streams that say they can be cloned (4 commits) | complete, no variants found; siblings were covered by the first audit; weak lead on `Seek` |
| 2074202 | lifetime of the WebRTC transport handler | complete, no variants found; read the lifetime, init and shutdown parts and `StopGapEventTarget`, only skimmed the mechanical rest |
| 2074772 | `MOZ_SYSTEM_CONFIG_DIR` moves the policy directory | complete, no variants found; other uses of `XPCSHELL_TEST_PROFILE_DIR` only matter to code that is already privileged |
| 2075411 | seekable streaming upload body that can't be cloned | complete, no variants found; diff |
| 2075726 | principal that child-written alt-data is bound to | complete, no variants found; traced |
| 2076695 | nsTimer released at count 1 while it fires | complete, no variants found; traced, and read five other `Release` methods with a case for count 1 (gfxCharacterMap, CacheFileChunk, WebSocketChannelChild, HttpChannelChild, storage `Connection`) |
| 2076704 | TRR event target changes during a lookup | complete, no variants found; diff |
| 2076744 | `.onion` names not in canonical form | weak lead only |
| 2077182 | blocked local ports | complete, no variants found; traced (Marionette and RemoteAgent; WebRTC's TCP path from memory) |
| 2077262 | DictionaryCache off the main thread | complete, no variants found; traced |
| 2077263 | No-Vary-Search tables after shutdown | complete, no variants found; traced |
| 2077264 | CacheIndexIterator unregistered too late | complete, no variants found; diff |
| 2077265 | CacheFileIOManager instance and shutdown state | complete, no variants found; diff |
| 2077490 | `mProgressSink` read on the retargeted thread | complete, no variants found; traced (nsJARChannel, nsBaseChannel, nsHttpChannel) |
| 2078279 | file streams on files in `/proc` | weak lead only |
| 2078599 | cycle collector: zero refcounts, reentrance (9 parts) | complete, no variants found; read all parts. The fork has no commits of its own in `nsCycleCollector.cpp`; `425cd120bda5` and `43b9d542eff6` (weak maps) agree with the fixes, `a9a68642958a` only turns off diagnostic asserts |
| 2078946 | TLS short writes retried with other data | complete, no variants found; traced (HTTP/2 output queue, early data) |
| 2078992 | request pacing events | complete, no variants found; diff |
| 2079046 | HTTP/2 session freed while streams are added | complete, no variants found; traced (other callers, HTTP/3) |
| 2079068 | lazily cached nsIFile in nsStandardURL | complete, no variants found; diff |
| 2079172 | cycle collector's black flood (4 parts) | complete, no variants found; read all parts |
| 2079254 | priority of cache file dooms | complete, no variants found; traced (`DoomFileByKey`) |
| 2079259 | stream of the base channel, serialization of DecryptingInputStream | complete, no variants found; diff, siblings in the first audit |
| 2079465 | trailer of cache files while they are written | complete, no variants found; diff |
| 2079692 | `OnUpgradeFailed` off the main thread | complete, no variants found; diff and `OnTransportAvailable` |
| 2079715 | type hint wins over a Content-Type | complete, no variants found; traced. The hint of `<object type>` still counts without any Content-Type, as the HTML spec asks |
| 2080118 | wrong QI of the continuation state | complete, no variants found; diff |
| 2080420 | Early Hints preloads matched to the wrong consumer | complete, no variants found; traced |
| 2081949 | stale state when an entry is checked again | complete, no variants found; traced |
| 2082139 | alt-data readers after a failed write | complete, no variants found; traced |
| 2083626 | optimized jar layout for any archive | weak lead only (still accepted without an end record, no effect found) |
| 2084311 | OneCRL bundle not loaded at init | complete, no variants found; read `RemoteSecuritySettings.sys.mjs` (first landing was backed out, relanded as `2fcb729c3560`) |
| 2085481 | cache entry check against cancel | complete, no variants found; traced |
| 2086816 | weak crypto in QWACs | complete, no variants found; read the trust domain and the checks of the 2-QWAC binding |
| 2088537 | alt-data bound to the remote type of the writer | complete, no variants found; traced |
| 2088539 | nsHTTPCompressConv: data against stop | complete, no variants found; traced |
| 2089571 | alt-data reported for a body from the network | complete, no variants found; traced |
| 2090113 | view-source channel in the load group before the open | complete, no variants found; diff and the channel |
| 2090279 | notifications during the GC callback | complete, no variants found; diff (backed out, relanded as `5b4cc561b247`) |
| 2090776 (known period) | dictionaries for unreadable responses | complete, no variants found; diff and all registrations |
| 2092000 | origin attributes lost in TLSTransportLayer | complete, no variants found; traced (tunnels, HTTP/3); weak lead on HTTP/3 flags |
