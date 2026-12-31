# network-storage: variant analysis

All file:line references are for /home/at/tmp/secaudit4-src (prime 15afc8cb2a25).

## Findings

### 1. CONFIRMED (reproduced in the test browser): a 205 response ends at its header for Firefox but not for a proxy, so a site can forge responses of other http:// origins on a shared proxy connection

Severity guess: sec-moderate, as the original (needs a plain HTTP proxy and an http:// victim in the same network partition, e.g. an iframe). Upstream origin/main has it too.

- Original: bug 2059199, 56484cfaf5d5: a NUL byte in a chunked trailer made Firefox end a body before the proxy did.
- Variant: netwerk/protocol/http/nsHttpTransaction.cpp, nsHttpTransaction::HandleContentStart, `case 204: case 205: case 304: mNoContent = true;`, later `if (mNoContent) { mContentLength = 0; }`. RFC 9112 section 6.3 lets only 1xx, 204 and 304 (and responses to HEAD) end at the header whatever the other fields say. A 205 is framed by Content-Length / Transfer-Encoding like a 200; RFC 7231 even names `Transfer-Encoding: chunked` with an empty body as a valid 205. Proxies that follow the RFC therefore relay a body.
- Path: a page of attacker.example, loaded through an HTTP proxy, fetches a resource that answers `205` with `Content-Length: N`, header only. Firefox completes the transaction at once and returns the connection to the pool, which for plain http:// through a proxy is shared by all origins of the partition. Nothing has been sent yet that CanReuse() could see. The page then loads http://victim.example/ in frames; one request goes out on that connection. Now the attacker's server sends the N bytes, which are a complete HTTP response, and Firefox takes them for the victim's response. SetLastTransactionExpectedNoContent(true) also lets it skip junk in front of the forged status line.
- Reproduced: work/network-storage/t205.py and proxy205.py (a proxy with exactly the framing of RFC 9112 section 6.3 and two servers). With 205: `status 205 after 32 ms`, and one of three frames ran the attacker's script with origin http://victim.example. With 200 or 204 in place of 205: fetch ends when the body does / the proxy drops the body, and all frames are real. Prefs changed: the proxy, HTTPS-First off.
- Tried to refute: the fork's checks for excess data (65a29f0c447d, 926b2f219dcb) only see data that has arrived before the connection is reused; 585428a6f94f (transfer codings) isn't reached because it is in the else branch of mNoContent.
- Fix: in HandleContentStart, for a 205 on HTTP/1 (`mConnection->Version() < HttpVersion::v2_0`) call `mConnection->DontReuse()` unless the response has no Transfer-Encoding and a Content-Length of 0. The body can still be ignored.

### 2. CONFIRMED (reproduced in the test browser): the header of a part of multipart/x-mixed-replace widens the Content-Security-Policy of the response and lifts its X-Frame-Options

Severity guess: sec-low to sec-moderate. A CSP / X-Frame-Options bypass, but only on a site where the attacker controls the body and the Content-Type of a response and the site relies on the two headers (hosting of user files). Upstream origin/main has it too.

- Original: bug 1918301, f68816f95e4b (test only; the fix is older): a part of a multipart document got more than the outer response allows (principal of the PDF viewer).
- Variant: netwerk/streamconv/converters/nsMultiMixedConv.cpp:1036-1056, nsMultiMixedConv::ProcessHeader, HEADER_CONTENT_SECURITY_POLICY: `resultCSP = mRootContentSecurityPolicy; ... resultCSP.Append(";"); resultCSP.Append(mContentSecurityPolicy);` and then `httpChannel->SetResponseHeader("Content-Security-Policy"_ns, resultCSP, false)` on the base channel. Joined with `;` the two become one policy. A directive that both have keeps the root's value (the first wins), but one that only the part has is added, and it replaces the `default-src` fallback of the root: `default-src 'none'` + `script-src 'unsafe-inline'` runs scripts. Two policies must both allow a load, which is what `,` means (CSP_AppendCSPFromHeader splits there).
- X-Frame-Options: FramingChecker::CheckFrameOptions ignores the header when the policy has `frame-ancestors` (ShouldIgnoreFrameOptions). `frame-ancestors *` in the part therefore switches off `X-Frame-Options: DENY` of the response.
- Path: upload a file with Content-Type `multipart/x-mixed-replace; boundary=bb` and the body `--bb / Content-Type: text/html / Content-Security-Policy: script-src 'unsafe-inline' / (empty line) / <script>...`; the site serves it with `Content-Security-Policy: default-src 'none'`; the victim opens it; the script runs with the origin of the site.
- Reproduced: work/network-storage/multicsp.py, response with `default-src 'none'`: as text/html the script is blocked, as a part without a policy it is blocked, as a part with `script-src 'unsafe-inline'` the title becomes `RAN http://127.0.0.1:30250` and the policy of the document in the parent is one policy with both directives. multixfo.py, response with `X-Frame-Options: DENY` in a frame of another site: only the part with `frame-ancestors *` is shown.
- Tried to refute: the test dom/security/test/csp/test_multipartchannel.html only covers directives without a fallback (img-src), so nothing depends on `;`. A `sandbox` directive of the root survives (duplicates are dropped), so sites that send `sandbox` are safe.
- Also: a part without the header keeps the policy of the part before it, because the header is only reset when a part has one (the comment says it is reset for each part).
- Fix: append `", "` instead of `";"`. For X-Frame-Options: check the outer response before the header is changed, e.g. call nsContentSecurityUtils::PerformCSPFrameAncestorAndXFOCheck(mChannel) in nsMultiMixedConv::OnStartRequest, or leave X-Frame-Options in force when only a part has `frame-ancestors`.

### 3. CONFIRMED (reproduced in the test browser): "Allow for Session" for a site doesn't clear its subdomains at shutdown, and clears the parent domain instead

Severity guess: sec-low (privacy). Upstream origin/main has it too.

- Original: bug 2061521, 846b6f3c2074: HasRootDomain accepted wrong hosts when clearing by site.
- Variant: browser/modules/Sanitizer.sys.mjs:1381-1385, extractMatchingPrincipals: `return Services.eTLD.hasRootDomain(matchHost, principal.host);`. hasRootDomain(input, host) is true when `input` is `host` or below it, so the arguments are the wrong way round: matchHost is the host of the permission. The comment above says that the principals below matchHost are meant.
- Path: the user doesn't clear data at shutdown in general, but has set example.com to "Allow for Session" (cookie permission ACCESS_SESSION, which applies to subdomains everywhere else, e.g. in isCookieSession). sanitizeOnShutdown then selects only the principals equal to or above example.com. Storage of www.example.com (IndexedDB, localStorage, service workers) stays on disk, as do its cookies that were set before the permission. The other way round, a permission for www.example.com deletes the data of example.com, for which the user set nothing.
- Reproduced: work/network-storage/sess.py. Session-only for https://example.com: left are cookies and IndexedDB of www.example.com and other.example. Session-only for https://www.example.com: left is only other.example.
- Tried to refute: the subdomain tests (browser_cookiePermission_subDomains*.js) all set sanitizeOnShutdown, where every principal is considered, so this path isn't covered.
- Fix: `Services.eTLD.hasRootDomain(principal.host, matchHost)`.

## Weak leads (from reading only)

1. [CP] modules/libjar/nsJARURI.cpp nsJARURI::ReadPrivate: lacks the AreJARPartsCanonical check that Deserialize has, and `mJAREntry = do_QueryInterface(supports);` is followed by a check of a stale rv, so an entry that is no nsIURL leaves mJAREntry null and GetSpec dereferences it (parent crash through E10SUtils.deserializePolicyContainer/deserializeReferrerInfo). Sibling of 2060191. Fix: do_QueryInterface(supports, &rv) plus the canonical check.
2. [CP] dom/security/nsCSPContext.cpp ReadImpl: null mSelfURI/mLoadingPrincipal only asserted; the child's JSON principal isn't validated.
3. [CP] netwerk/base/nsSimpleNestedURI.cpp ReadPrivate keeps the inner object that was read instead of re-creating it as Deserialize does.
4. [CP] Unlimited recursion in ReadObject / URIParams (base in base): parent stack overflow, crash only.
5. [CP] WebSocketChannelParent::RecvAsyncOpen: aInnerWindowID isn't checked against the sender, so a child can show invented frames to the DevTools listener of another window.
6. [CP] WebTransportSessionProxy::OnStopRequest failure path clears mPendingEvents on the main thread; no concrete bad last release found.
7. [CP] WebSocketChannelParent::RecvAsyncOpen twice on one actor replaces mChannel; no effect found.
8. [CP] dom/simpledb/ActorsParent.cpp AllocPBackgroundSDBConnectionParent only calls IsValidPersistenceType: it doesn't check that the type fits the principal (IndexedDB does) nor the SimpleDB pref, so a web process can use PERSISTENT storage for its own origin, which has no quota (disk filling).
9. [CP] dom/quota/OriginOperations.cpp PersistOp: the persistent-storage permission is only checked in the child, so a process can mark its own origin as persisted (left over from 2054702).
10. netwerk/protocol/http/nsHttpChannel.cpp OpenCacheEntryInternal: the "FETCH" part of the cache key covers TYPE_FETCH and XHR but not TYPE_INTERNAL_FETCH_PRELOAD, although fetch() and XHR consume such preloads. Only the reading direction of 2059207, needs CORS and the same top-level site. Fix: add the type to the list.
11. HTTP/1: `Transfer-Encoding : chunked` (space before the colon) is ignored by nsHttpHeaderArray::ParseHeaderLine, and ParseResponseContentLength (strtoll) accepts `+5` and a leading VT. RFC-conformant proxies fix or refuse both; a lenient one would frame differently. Fix: DontReuse for such responses.
12. nsHttpChannel.cpp: a 304 that withdraws No-Vary-Search leaves the old metadata on the cache entry. Minor.
13. netwerk/protocol/http/Http3WebTransportStream.cpp Reset(): the runnable that the pending task dispatches does `self->mSession->ResetWebTransportStream(...)` without the null check that Reset() itself has; Close() sets mSession to null, so a session that closes between the two crashes the parent (null pointer only, race). Fix: `if (!self->mSession) return;`.
14. docshell/base/nsDocShellLoadState.cpp: mUserNavigationInvolvement is written by Serialize() but not read by the constructor from IPC, and the copy constructor drops it, too. Only wrong values in navigate events; no security effect found.
15. netwerk/cache2 (CacheStorageService.cpp:824, CacheFileIOManager.cpp:3623, CacheFileContextEvictor.cpp:246): clear-by-site compares GetHost() (`::1`) with the site (`[::1]`), so cache entries of an IPv6 host are only cleared where it is the partition. ClearDataService.sys.mjs hasSite adds the brackets.
16. ClearDataService.sys.mjs CertCleaner.deleteBySite passes `{}` instead of the origin attributes of the override, so exceptions made in private windows stay; deleteByHost passes port -1, so only port 443 is cleared.
17. ClearDataService.sys.mjs CookieCleaner.deleteBySite calls clearOriginDictionary only for `https://` + the site itself, not for subdomains, and Dictionary.cpp has no clear by origin attributes (XXX bug 1984198). The Available-Dictionary hash of www.example.com (usable as an identifier) can survive clearing cookies; harmless when the cache is cleared too, because Prefetch then fails.

## Bugs of the group

| Bug | What it was | Result |
|---|---|---|
| 2050864, 2053608, 2060191, 2051013, 2061863 | URL deserialization | complete; leads 1-4. Read all ReadPrivate/Deserialize of the URI classes |
| 2059018 | class whitelist for ReadObject | complete; read all of PBackground.ipdl, the constructors in BackgroundParentImpl.cpp and NeckoParent.cpp (but not ExtensionProtocolHandler, to which it hands moz-extension: requests); lead 8 |
| 2054702 | group usage given to a content process | complete, no variants found (read the whole PQuota parent); lead 9 |
| 2058001 | negative or forged file sizes from the child | complete, no variants found |
| 2059183 | estimate() showed the usage of other origins | complete, code rewritten since |
| 2059199 | NUL in chunked trailers | fix complete; variant: see 1; lead 11 |
| 2059207 | cache entries shared between fetch and other loads | complete; lead 10 |
| 2063384 (2 commits) | No-Vary-Search and the id extension of the cache key | complete, no variants found; lead 12 |
| 2059235 | DNS leak with a SOCKS proxy (Happy Eyeballs, Alt-Svc) | complete, code rewritten since; read the proxy paths of Happy Eyeballs, its Rust engine, speculative connects, TRR, WebTransport, ICE |
| 2061301 | callback destroyed while it runs | complete, no variants found (read the other stored callbacks of netwerk/protocol/http and the shutdown of the HTTP/2 and HTTP/3 sessions); lead 13 |
| 2054662 | WebSocket event listener for another window | complete; lead 5 |
| 2058660 | WebTransport race | complete, code rewritten since; lead 6 |
| 2061397 | WebSocketChannelChild::Release race | complete |
| 2060220 (2 commits) | members lost when a LoadInfo is copied | complete, no security variants found (compared all members with the copy constructor, and the order of the arguments of LoadInfoArgs and ParentLoadInfoForwarderArgs by script); lead 14 |
| 2061794 | redirects hidden by a service worker | complete, no variants found (read the consumers in images, CSS, media, scripts, Early Hints) |
| 2061521 | suffix comparison of hosts | complete; variant: see 3; leads 15-17. Read all callers in C++ and JS and the other suffix comparisons in netwerk, dom, caps, toolkit |
| 1918301 | PDF viewer principal kept for the next part (test only here) | fix complete: JSON viewer and the PDF fallback check for parts, the converter for AI tabs only accepts ai: URLs; variant: see 2 |
| 2060419 | fallback domains used for page loads | complete, no variants found (read the diff and its callers) |

"Complete" means that I read the fix and the code around it in the frozen tree. Only findings 1-3 were run in a browser; everything else is from reading. Not examined: ExtensionProtocolHandler::NewStream/NewFD, HTTP/2 and HTTP/3 framing beyond the shutdown paths, captive portal, connectivity check and OCSP requests (not checked separately for proxy bypass).
