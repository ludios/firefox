# network-platform: variants of networking, stream, telemetry and platform fixes

Tree read: /home/at/tmp/secaudit8-src (3f28fee8843e). All 14 commits and the 13 public bug files of the group were read, plus bug 1989340. Everything below comes from reading code. No build, browser or test was run.

## Findings

None confirmed, and none likely.

## Note: GSSAPI delegation (bug 1989340, fix reverted)

Not a hole in the default configuration. `REQ_DELEGATE` is set only for URIs that match `network.negotiate-auth.delegation-uris`, which is empty by default, and the host must also be one that negotiate auth is allowed for.

What is left for somebody who does fill in that pref: `extensions/auth/nsAuthGSSAPI.cpp` requests `GSS_C_DELEG_FLAG`, so the ticket-granting ticket is forwarded to every listed host, whether or not the KDC marked the service "ok-as-delegate". libkrb5 may also canonicalize the service name through DNS, depending on krb5.conf.

The reverted fix (a7dfc5d5320a, reverted by 7709f0a26aeb because of bug 2013451) could not work: `ret_flags & GSS_C_DELEG_FLAG` is returned only if delegation was requested, so checking it before requesting turned delegation off.

A good fix: request `GSS_C_DELEG_POLICY_FLAG` (32768, RFC 5896; MIT krb5 and Heimdal both have it) in place of `GSS_C_DELEG_FLAG`, behind a pref, as Chrome does with AuthNegotiateDelegateByKdcPolicy. The library then delegates only if the service ticket has ok-as-delegate. Sites whose KDC doesn't set the flag would lose delegation, hence the pref. Windows SSPI (`ISC_REQ_DELEGATE`) enforces the KDC's policy already.

## Weak leads

- [CP] `SlicedInputStream::Clone()` (xpcom/io/SlicedInputStream.cpp, fork commit 10c31a0d3c7e) takes `mCurPos` from the clone's `Tell()` without comparing it with `mStart + mLength`; `Read()` would wrap. Not reachable as far as traced, since fresh clones report 0. Hardening only.
- [CP, Windows] `ParamTraits<Telemetry::CombinedStacks>::Read` doesn't validate `mNextIndex` and `mMaxStacksCount`. Safe today, because received data is only ever the source of `AddStacks`.
- [CP] `InputStreamLengthWrapper::Deserialize` doesn't validate `params.length()`. The consumers read (HTTP upload, WebSocket) tolerate a wrong length.
- [CP] `nsMIMEInputStream::Deserialize` accepts params without a stream but with `startedReading = true`: null dereference in the parent, crash only.
- [CP] Deeply nested `InputStreamParams` might exhaust the parent's stack. Not checked, crash only.
- [a server] `Http2Session::CleanupStream` uses the raw `aStream` after `CloseStream(aStream)`. Not shown to be reachable with the last reference.
- [a server] `Http2Session::Finish0RTT` and `Http2StreamBase::Finish0RTT` use the stream and the racing transaction across adoption without strong references; HTTP/3 takes them since bug 2045847. Safe today, because the establisher's queued runnable keeps the transaction alive. Hardening only.
- [a server] WebTransport over HTTP/2 (`network.webtransport.http2.enabled`, off by default): `Http2WebTransportStream::TakeOutputCapsule` and `WriteMaintenanceCapsules` call `mSendStreamPipeIn->AsyncWait`, which is null for incoming unidirectional streams, so a server could crash the parent. Worth fixing before the pref is turned on.
- `nsTextFormatter::cvt_S` (xpcom/string/nsTextFormatter.cpp) measures the whole string before applying the precision, as `cvt_s` did before bug 2013230. No caller uses a precision with a string. Hardening only.

## Ordinary bugs

- `nsBufferedStream::Seek` (netwerk/base/nsBufferedStreams.cpp, twice) truncates `absPos - mBufferStartOffset` to uint32. Upstream too.
- `DecryptingInputStream::Seek`, after a failed `ParseNextChunk`, restores the base stream's position but not `mPlainBuffer`.
- `StartupCache::GetBuffer` (startupcache/StartupCache.cpp) gives `MMAP_FAULT_HANDLER_BEGIN_BUFFER` the output buffer (`uncompressed.Elements()`) instead of the mapped input, so a truncated cache file still crashes. Sibling of bug 1164141, crash only, upstream too.
- `StartupCache::LoadArchive`: `offset + compressedSize > end - data` can wrap in uint32 (corrupt local file only).
- `Http2Session::RecvHeaders` compares `mAggregatedHeaderSize + frameSize` with the limit before it resets `mAggregatedHeaderSize`, so large headers of one response count against the next one and can end the session. Upstream too.
- HTTP/2: HEADERS without END_HEADERS for an unknown or cancelled stream, followed by CONTINUATION, ends the whole session.
- `nsZipFind::FindNext` logs a name that isn't null-terminated (logging only).
- `Http2WebTransportSession::OnOutputStreamReady`: after partial writes `dataSent = mWriteOffset - mStartOfData` is cumulative and counted again, so `SenderFlowControlBase::Available()` can wrap (pref off, flow control only).
- `WinWLANLibrary::~WinWLANLibrary` (netwerk/wifi/win/WlanLibrary.cpp) calls `(*mWlanCloseHandlePtr)(mWlanLibrary, mWlanHandle)`, which passes the module as the handle; it should be `(mWlanHandle, nullptr)`. The handle leaks. Upstream too.
- macOS `nsNetworkLinkService::Init`: its error paths leave the shutdown observer registered with `mStoreRef` released but not nulled, so `Shutdown()` releases it twice (only if system calls fail at startup). Upstream too.
- `nsStorageInputStream::Seek(int32_t, int64_t)` (xpcom/io/nsStorageStream.cpp) passes the 64-bit position to `Seek(uint32_t)`, so 4 GiB and more is truncated, not refused. Upstream too.

- `MicrosoftEntraSSOUtils` (netwerk/protocol/http/MicrosoftEntraSSOUtils.mm): the object owns its `SSORequestDelegate`, whose `mCallback` owns the object, and `InvokeCallback` doesn't break the cycle. Each request that asks the broker leaks an `nsHttpChannel` (macOS, `network.http.microsoft-entra-sso.enabled`, off by default). Upstream too.
- `_DNSQuery_A_SingleLabel` (netwerk/dns/GetAddrInfo.cpp, Windows, `network.dns.dns_query_single_label`, off by default) also gets AAAA records, but makes an IPv4 address from the first four bytes of each. Upstream too.
- `GeckoViewInputStream.read` (Android, Java): after an `IOException`, the next call returns the previous chunk again. Its native caller stops at the error. Upstream too.

## Candidates that were refuted

- Use after free when a racing HTTP/2 connection with early data is adopted: see the weak lead about `Finish0RTT`. The connected callback is dispatched, and its runnable holds the establisher and so the transaction.
- Microsoft single sign-on headers (`x-ms-RefreshTokenCredential`, Windows and macOS) sent on to another site by a redirect: `HttpBaseChannel::SetupReplacementChannel` copies request headers only for internal redirects and HSTS upgrades.
- Other `about:` and internal protocol handlers doing work in a content process before the security check, like about:cache: they do it in the callback of AsyncOpen, or refuse.
- Fork commits of this area that were read for mistakes, without finding any: 424f7aaffec3, 7351cbfbf740, ee34d21ecb04, 93f17bd141f0, efb8b6788f71, 9cc62369d06d, 9b6d202accf6, 9aa453b82bac, 5aba4e608858, 9a35c6784d0b, b37826755d65, fccc33a9cba5, a4e05345e0b0, 359ab17a94b1, 6189e023dec0, 8dfa047e6027, 0bf685d0052e, 6a7dfc48c2c9, 926b2f219dcb, 950bfa71bc86, 383549c7eeba, c2de07ad73a9, 65a29f0c447d, 585428a6f94f, b95e4d1a397a, 20c6d301ff13, e7a2a8ffaebc, a05d6130193b.

## Not reached

- The Rust side: neqo, and the client certificate modules (osclientcerts, ipcclientcerts).
- The child side of the PKCS#11 process, `nsBinaryStream`, `CacheFileOutputStream`, `FileSystemEncryptedFileStreams`, TRR beyond the packet parser.
- Fork commit 59f6d4d185de (NSS initialization for the random generator).
- Running anything on Windows, macOS or Android. Those parts are from reading only.

## Table

| Bug | What | Result |
| --- | --- | --- |
| 1164141 | SIGBUS handling for nested JARs | complete; one sibling weakness, StartupCache (crash only, see ordinary bugs) |
| 1577576 | CONTINUATION on stream 0 | complete, no variants found |
| 2013230 | `%.*s` read past the precision | complete; `nsTextFormatter` has the same pattern but no caller reaches it |
| 2015220 | about:cache reachable in content processes | complete, no variants found |
| 2015266 | CombinedStacks::AddStacks bounds | complete, no variants found |
| 2016164 | macOS EAPOL keys, CoreWLAN | workaround for a bug in Apple's library; complete as far as it can be read |
| 2016368 | CombinedStacks module index from IPC | complete; weak lead on the other two fields |
| 2016374 | SlicedInputStream::Deserialize | complete, no variants found |
| 2016375 | SnappyUncompressInputStream | complete, no variants found |
| 2016901 | nsSSLIOLayerHelpers pref observers | complete, no variants found |
| 2017844 | count argument of OnDataAvailable messages | complete, no variants found |
| 2019302 | Telemetry IPC enums | complete, no variants found |
| 2019309 | HTTP version and method type enums | complete, no variants found |
| 1989340 | GSSAPI delegation (reverted) | no hole by default, see the note |
