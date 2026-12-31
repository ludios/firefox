# net

Working copy ~/tmp/ffperf-wk/sec-net, branch `sec`. 17 commits on top of 8c8fbd5f298c and the coordinator's CacheWorkerRef fix (bd7f621a5b00 here, bd7f621a5b00 on prime, to be left out). The last one was made after the coordinator had taken 0271baa70735, and only changes a test.

	3c7ac9d68edb Always write the framing headers of a request in the parent (finding 1)
	585428a6f94f Don't reuse the connection after an unknown transfer coding (finding 4)
	65a29f0c447d Don't reuse a connection with data left after the response
	c2de07ad73a9 Keep a carriage return at the end of a read of the response head
	bd5c24c81198 Clear the disk cache for all of several origins (finding 2)
	3d90545d7172 Clear the rest of an origin's cache if one entry has a bad URL
	9a78f29bc8c0 Check the redirects of Early Hints preloads against CSP (finding 3)
	5640873bd0e6 Resolve the path before looking for /proc in file: URLs (finding 5)
	a69fd096e8c8 Refuse encrypted streams from IPC that can't be decrypted
	0bf685d0052e Release HTTP connections on the socket thread only
	03908daa172c Don't crash if a TLSTransportLayer is released late in shutdown
	0d4e3d137e2d Count private IPv4 addresses behind NAT64 and 6to4 as private
	0af083a2c3c3 Fix the comparison of Unix socket addresses and of ::1
	e241cbf962d5 Clone a buffered stream at its own read position
	e026aef79469 Clone a sliced stream at its own read position
	0271baa70735 Don't lose the callback of a sliced stream that arrives in pieces
	bcbadffdc168 Send the length "017" of test_body_length.js through a socket

## Findings (all five confirmed by reading; none refuted)

- 1 (request framing): nsHttpTransaction::Init always writes the framing headers itself. Transfer-Encoding is removed; a valid Content-Length still caps the body, anything else is replaced by the length of the body; without a body Content-Length is removed. Test: netwerk/test/unit/test_http1_framing.js.
- 2 (clearing the cache by origin): AddContext reuses a pending eviction only if context, pinning, origin and base domain are all equal, and only a clear of everything drops pending ones; WasEvicted looks at origin and base domain. Test: netwerk/test/unit/test_cache2-47-clear-several-context-evictor.js.
- 3 (redirected Early Hints preload): each redirect is checked against the policies of the 103, and again against those of the page before the page gets the preload. Test: netwerk/test/browser/browser_103_csp_redirect.js.
- 4 (Transfer-Encoding without chunked at the end): the connection isn't reused. Content-Length still ends the body for unknown codings, for servers that send that and keep the connection open. Test: test_http1_framing.js.
- 5 (file:///proc/): the check resolves `.` and `..` in the path, with symlinks before `..`, and covers /dev/fd and /dev/std*. Also found while testing: links in /proc itself (/proc/self/exe, /proc/self/cwd, /proc/self/root, /proc/self/fd/N) weren't blocked, also not upstream, because nsFileChannel::Init replaces the URL of a link with its target before the check; fixed too. Test: netwerk/test/unit/test_file_proc.js.

## Weak leads fixed

- ParseHead and a carriage return at the end of a read (test_http1_framing.js).
- CanReuse and mInputOverflow (test_http1_framing.js).
- DecryptingInputStream::Deserialize: refuses a base stream that isn't seekable, and block sizes that EncryptedBlock can't use. Also those that aren't a multiple of the basic block size: they would hit the release assert in Span::First. Test: TestEncryptedStream.cpp.
- nsAHttpConnection::Release: releases on the socket thread, like Http2StreamBase since bug 2098776. TLSTransportLayer::DispatchRelease: null check. No test: needs a race, or shutdown.
- DNS.cpp: private IPv4 inside 64:ff9b::/96, 64:ff9b:1::/48 and 2002::/16, and fec0::/10, count as private; IsLoopbackAddr no longer matches other addresses than ::1; comparison of Unix socket addresses. Tests: TestLocalNetworkAccess.cpp, TestDNS.cpp.
- nsBufferedInputStream::Clone: the clone of a partly read stream starts at the same place. Test: TestBufferedInputStream.cpp.
- SlicedInputStream: a clone of a partly read slice started at the same byte but counted from 0, so it could read past the end of the slice; and a wait for a slice that doesn't start at 0 lost its callback if the skipped part came in pieces. Tests: TestSlicedInputStream.cpp.
- ClearOriginInternal: an entry without a usable origin no longer ends the whole clear. No test: no known way to make such an entry.

## Weak leads left or dropped

- HTTP/2 header list limit: config/milestone.txt is 164.0a1, so this fork's builds define NIGHTLY_BUILD and have the limit. Nothing to do.
- TRRService::Get() off the main thread: the pointer is cleared and the TRR thread joined at xpcom-shutdown-threads, and the object is freed later. What is left is a possible null dereference at shutdown between two calls of Get(), with about 35 callers. Not small.
- HTTP/3 forwarding transfer-encoding and connection, `:status`: neqo refuses those headers and validates the status. Dropped.
- nsBufferedInputStream::Serialize of a partly read stream: string streams are sent whole whatever their position, so there is no defined position to keep. Left.
- CONNECT from a child: nothing in the HTTP code makes a tunnel because of the method, and the request target is a path or an absolute URL, not host:port. Dropped.
- TransparentRedirectTo: only a test calls it. Left.
- InputStreamLengthWrapper: a child can send a wrong positive length just as well as a negative one, and the HTTP path doesn't trust it. Left.
- Start of Content-Range: the server only mixes up its own content. Left.
- nsStorageInputStream::Seek: only a position 4 GB off is taken for another one, and it stays within the data. Left.
- SlicedInputStream::Deserialize sets mExactLength late: Length() still looks at it, only AsyncLengthWait asks the wrapped stream. Left.
- Not examined further: ReadSegments under the mutex, overclaiming readers and writers, nsMultiplexInputStream::ReadSegments, NonBlockingAsyncInputStream, Http3TransportLayer refcounting (only for HTTP/3 proxies), redirect count of hint preloads, Origin of a POST when switching containers.

## New, not fixed

- HttpChannelParent::DoAsyncOpen and RecvRedirect2Verify also apply a `Host` header from the child. A compromised child could so fetch https://victim/ with the Host of another site on the same server (where the server accepts that), and the parent would cache the answer under victim's URL. Read only, not tried. Not simply refused, because "Edit and Resend" of the DevTools sets request headers in the content process, Host included.
- nsBufferedStream::Seek cuts `absPos - mBufferStartOffset` to 32 bits, so a seek by a multiple of 4 GB can land in the buffer. Wrong data, not memory corruption. Read only.

## Reproducers

Run on 2026-12-25 against the build of sec-net, and again on the final build, copies in aclank:/tmp/netfix-repro: none of the five works any more. framing.js: every request declares what is sent, and the request after an unknown transfer coding goes out on a new connection. clear.js with p1/p3: `host`, `two` and `base` clear exactly the origins that were asked for. hints.py: evil.js on port 18102 is never requested. proc.js: all spellings are refused.

## Tests

New tests, without the fixes (build `ipc`, and `sec-net-old`: prime plus only my gtests) and with them (build `sec-net`, whose source equals 0271baa70735):

- test_http1_framing.js: 7 of 8 tasks fail without; all pass with. The eighth, a body sent again for a 307 or an auth retry, is there to show that this still works.
- test_cache2-47-clear-several-context-evictor.js: 3 of 4 tasks fail without (two base domains worked before); all pass with.
- test_file_proc.js: test_file_proc_blocked, test_symlink_followed_by_parent and test_jar_proc_blocked fail without; all pass with.
- browser_103_csp_redirect.js: test_redirect_forbidden_by_both and _by_page fail without; all pass with. The other two guard against blocking too much. The other browser_103_csp*.js pass.
- gtests: the 7 new or extended ones fail without (TestSlicedInputStream 2, TestBufferedInputStream 2, TestDNS 1, TestNetAddrLNAUtil 1 with 8 failed cases, DOM_Quota_EncryptedStream 1), nothing else does; with them 57 + 6063 + 282 tests pass (DNS, address space, streams, quota encryption, Http*, happy eyeballs, URLs).

Suites on the build `sec-net` (source of 0271baa70735):

- xpcshell netwerk/test/unit, unit_ipc, httpserver/test, netwerk/cookie, cleardata, dom/cache: 976 checks, 13 files failed; see the comparison below.
- xpcshell webRequest, DNR and cookies tests of the extensions: all pass.
- mochitest netwerk/test/browser: all pass but browser_test_local_network_access_notification.js (timeout; see below).
- mochitest netwerk/test/mochitests, beacon, fetch, dom/xhr, dom/file, forms: 47317 subtests, all pass.
- mochitest DevTools network monitor, the resend, edit, new request, post data and upload tests: all pass.
- wpt loading/early-hints, beacon, fetch/api/basic, fetch/content-length, fetch/h1-parsing, fetch/connection-pool: 2130 checks, all as expected.

Comparison of the failures, run one after the other on `ipc` (unchanged) and on `sec-net`, both with my test files:

- Fail in the same way on both: test_essential_domain_fallback.js, test_http2-proxy.js, test_http3_proxy_alt_svc_validation.js, test_retry_0rtt.js, test_retry_illegal_parameter.js, test_trr_idle_time.js, browser_test_local_network_access_notification.js.
- Failed only in the big parallel run, pass on both when run alone: test_httpssvc_ech_with_alpn.js, test_http2-proxy-failing.js, test_pbm_cleanup.js.
- test_body_length.js was mine: it sent "Content-Length: 017" through a channel, which now goes out as "17". Fixed in the test (bcbadffdc168), passes.
- Not run on `ipc`: test_network_connectivity_service.js and test_udp_multicast.js (the sandbox has only a loopback device), test_node_execute_npm.js (the npm module left-pad is missing).

## What the owner could notice

- Extensions (webRequest, DNR) can't send Transfer-Encoding, or a Content-Length that isn't a number, any more.
- A connection is closed after a response with an unknown transfer coding (gzip, identity) or with data after its end.
- file: URLs of links in /proc, and file:///dev/fd, /dev/stdin, /dev/stdout and /dev/stderr, are refused. `firefox /dev/stdin < page.html` used to load page.html.
- Private addresses behind NAT64 and 6to4 count as private: Local Network Access asks for permission, and DNS over HTTPS answers with them are refused.
- (Not true any more: a forbidden redirect of a hinted preload was reported twice. See the review round.)

## Doubts

- No tests for nsAHttpConnection::Release, the null check in TLSTransportLayer and ClearOriginInternal.
- The commits were built and tested together, not one by one.

## Review round (2026-12-26)

Branch `rev` in the same working copy, 19 commits on top of f16c626c214f:

	5c11d7fcf301 Find the IPv4 address behind all prefixes in 64:ff9b:1::/48
	2847ce105fc8 Know the private addresses behind the NAT64 prefix of the network
	f7a9dc03f6de Tell the addresses of abstract Unix sockets apart
	10c31a0d3c7e Don't open a file to clone a rewound slice of it
	429123af711f Let the clone of a buffered stream know its position
	b1457713cc69 Refuse to seek in an encrypted stream with an incomplete block
	383549c7eeba Only remove one carriage return at the end of a header line
	950bfa71bc86 Don't reuse a connection after a chunked coding we didn't decode
	68930f829d92 Send one CSP report for a blocked redirect of an early hint
	0b0a6c01df33 Block /proc behind a directory with a very long path
	cc5238ee04ce Release connections without looking up the socket thread
	242bcfeec686 Finish clearing the disk cache of a site after a restart
	947c1cfc0f8f Check the partition of a cache entry before its URL
	9edd4b9fc50f Don't log the destruction of a connection twice
	926b2f219dcb Don't reuse a connection after dropping data that followed a response
	4a03cdc1b36e Let a TLS transport layer be closed after the socket thread is gone
	0bb974edcb47 Say in the docs which redirects Early Hints preloads follow
	28c9ed522c33 Don't claim that the size of an encrypted block is trusted
	df15f99372c5 Drop an argument that explicitSetUploadStream() doesn't have

### Real, but left

- SlicedInputStream::AsyncWait keeps its callback if the wrapped stream refuses to wait at all. As upstream for the main path; nothing then calls the callback.
- EarlyHintPreloader: a forbidden redirect of a preload that the page already uses doesn't give the page a `securitypolicyviolation` event or a report-to report, because the parent has no document. Before 9a78f29bc8c0 nothing was checked or reported there at all. Needs a message to the content process.
- The console message of the Connection Allowlists can still appear twice for one redirect.
- NAT64: the prefix of the network is unknown until the lookup after startup or a network change has answered, only /96 is detected, an IPv4 address that ends in 0 inside 64:ff9b:1::/48 can be taken for one with a shorter prefix, and the socket process doesn't get the prefix (it's off).
- nsBufferedInputStream around a stream that didn't start at 0: Tell() is wrong, as upstream.
- The descriptions in web_request.json still promise that an extension's request headers are sent as they are, which isn't true for Transfer-Encoding and Content-Length.
- No test for ClearOriginInternal; test_http1_framing.js depends on 100 ms pauses to get separate reads.

### Wrong, or no harm

- SlicedInputStream: the requested count cut to 32 bits is only a hint for the wrapped stream.
- EncryptedBlock with a block size that isn't a power of two: nothing needs that any more since b1457713cc69.
- isProcPath without "/dev/fd/" in the list: on Linux that is a link, and the path is resolved piece by piece.

The remaining findings of the text reviewer are about style, the wording of commits that are on prime, and comments that leave something out without being false.

### Tests

The final build is `sec-net` on aclank, made from `b11s` (exit 0, source equals the tip df15f99372c5).

- gtests (TestDNS, TestNetAddrLNAUtil, TestSlicedInputStream, TestBufferedInputStream, DOM_Quota_*, other streams and pipes, Http*, HappyEyeballs, URLs): 5576 run, 0 failures. The new or extended ones: NAT64PrefixOfNetwork, IPAddressSpaceCategorization, UnixSocketAddressEquality, CloneAfterRewind, CloneAfterEndOfFile, CloneAfterRead, UnalignedEnd. They weren't run without the fixes, as that would have needed one more build and link.
- xpcshell, 47 files of the touched code (framing, cache2 evict and clear, NTLM and other auth, proxy CONNECT, early hints, DoH, /proc, private browsing storage): one failure, test_network_connectivity_service.js, which fails at the same assertion on `ipc` (the sandbox only has a loopback device). So nothing tests the new lines in NetworkConnectivityService.cpp but test_trr_nat64.js, which sets the prefix with a pref. 3 files are skipped (debug or Windows only).
- browser_103_csp_redirect.js and seven other browser_103_*.js: all pass. This was the build before the last change to CacheFileContextEvictor.cpp.
- No "Processing error" in any log.
- New tests on `sec-final` (prime without this round): fail there as they should: test_http1_framing.js (chunked after a carriage return, "\r\r\n" split between reads, reuse after excess data during NTLM), test_trr_nat64.js, test_file_proc.js, browser_103_csp_redirect.js (two reports), test_cache2-47 (test_restart_during_eviction times out). The wrong order of the fields in the notes of the disk cache itself was only checked by reading, because the old code never reads them twice in one process.
- The first version of the restart test crashed in 1 of 6 runs: an eviction still in the queue at shutdown ran without its iterators. That can only happen when a test restarts the cache, as a real shutdown stops evictions first. Fixed in 242bcfeec686; 60 of 60 runs pass since.
- No tests: cc5238ee04ce, 9edd4b9fc50f and 4a03cdc1b36e (need a race, a debug build or the end of the shutdown), and 947c1cfc0f8f.

### What the owner could notice

- Devices with a private address behind the network's own NAT64 prefix now need the Local Network Access permission, and DNS over HTTPS answers with them are refused.
- A clear of a site's disk cache that was interrupted by a restart is finished after the restart. Before, its notes were dropped and the entries stayed.
- One CSP report instead of two for a forbidden redirect of a hinted preload.
