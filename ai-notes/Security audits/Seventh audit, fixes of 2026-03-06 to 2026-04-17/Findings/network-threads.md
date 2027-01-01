# network-threads

Group: 25 bugs in 26 commits (WebSocket, TLS and PSM, DNS, singletons, thread pools, unloaded libraries, the sandbox broker, RTCDataChannel on workers, executable types). Lines refer to /home/at/tmp/secaudit7-src. "Upstream" is `origin/main` at 249bbe33a9a0. One finding was reproduced in a browser; everything else was found by reading.

## Findings

### 1. A message that arrives at a closed, unreferenced MessagePort in a worker crashes the tab (null dereference)

- **Rating: CONFIRMED, reproduced** with `/home/at/tmp/secaudit7/ff/firefox` (two runs of two, in the third round, after about two seconds). **Severity: low** (a page can crash its own content process; I found no use after free). [WEB], all platforms.
- **Original fix:** bug 2027427 (fb5cf1445ef0). `DataChannel` handed out a raw pointer to the worker's RTCDataChannel, and a garbage collection on the worker freed the object while it was in use. The root cause is shared: on workers, `WorkerJSRuntime::CustomGCCallback` (dom/workers/RuntimeService.cpp:944) runs `nsCycleCollector_collect()` synchronously at the end of each garbage collection, so any JS allocation can unlink DOM objects that the running C++ code still uses.
- **Variant:** `PostMessageRunnable::Run` and `DispatchMessage`, dom/messagechannel/MessagePort.cpp:57-133, together with `MessagePort`'s cycle collection, lines 143-161:

  ```cpp
  NS_IMPL_CYCLE_COLLECTION_UNLINK_BEGIN_INHERITED(MessagePort, DOMEventTargetHelper)
    if (tmp->mPostMessageRunnable) {
      NS_IMPL_CYCLE_COLLECTION_UNLINK(mPostMessageRunnable->mPort);
    }
  ```

  The reference that the runnable holds to the port is reported to the cycle collector and is cleared by it, also while the runnable is running. `Run()` checks `mPort` once at the top and then uses the member throughout.
- **Path:**
  1. A worker makes a MessageChannel, sets `port1.onmessage`, posts a big message to it, calls `port1.close()` and drops all references. `Dispatch()` has already taken the message out of `mMessages`, so `UpdateMustKeepAlive()` drops the port's reference to itself. Only the runnable and the garbage wrapper still hold the port.
  2. `Run()` calls `DispatchMessage()`, which calls `mData->Read(cx, &value, mPort->mRefMessageBodyService, …)`. Deserialising the message allocates, which starts a garbage collection and then the cycle collector.
  3. All references to the port are known to the collector, so the port is garbage: `mPort` becomes null.
  4. `mPort->DispatchEvent(*event)` (line 133) is called on null. Without that line, `mPort->UpdateMustKeepAlive()` in `Run()` would be next.

  The wrappers need an expando property (`ch.e = ch.port1.e = ch.port2.e = 1`). Without it the wrapper's reference is released by a deferred finalizer, later than the collection, and nothing happens (the runs without it didn't crash, two of them over 60 rounds).
- **Reproducer:** `/home/at/tmp/secaudit7/work/network-threads/port/` (`worker.js`, `index.html`, `run.py`): `nice -n 10 timeout 80 python3 run.py [firefox]`. It serves the page on port 31121. The title counts the rounds and stops at 3 when the process dies; `crashed` stays false in the output while systemd-coredump still writes the core. The core showed SIGSEGV at address 0 in `DispatchEvent` (`rdi` = 0), called from MessagePort.cpp:133, from `Run()` at MessagePort.cpp:69, on the "DOM Worker" thread.
- **What I did to refute a worse effect:** the event loop keeps the runnable and `mData` alive, `SharedMessageBody::Read` doesn't use the `RefMessageBodyService*` after it starts to deserialise, and the event dispatcher holds its own reference to the target. What remains is the null pointer. The main thread isn't affected, because there the cycle collector runs only from the event loop.
- **Upstream:** the same; MessagePort.cpp and RuntimeService.cpp are identical in `origin/main`. Not in known.md, fork-commits.txt or earlier findings.
- **Minimal fix:** in `Run()`, after the null check, `RefPtr<MessagePort> port = mPort;`, use `port` in the rest of `Run()`, and pass it to `DispatchMessage(MessagePort* aPort)`. The collector doesn't know about a reference on the stack, so the port stays alive.

I looked for the same mistake in the other code that runs on workers: BroadcastChannel, ServiceWorker actors, FontFace and FontFaceSet, XMLHttpRequest, CookieStore, IndexedDB requests and cursors, WebTransport, FileSystem, WebSocket, EventSource, WebGPU, Notification, PermissionStatus, PerformanceObserver, ReportingObserver, ReadableStream from an input stream. They hold a reference on the stack, or one that the collector doesn't know about. No other class reports a helper runnable's reference to the collector.

## Weak leads

None of these was reproduced. All are in upstream too.

- `.webloc` and `.url` aren't in the list that `nsLocalFile::IsExecutable` uses on macOS (xpcom/io/nsLocalFileUnix.cpp:2004-2020), although `.webloc` is in `sExecutableExts`, whose comment calls it a macOS type, and its siblings `.inetloc`, `.fileloc`, `.ftploc`, `.afploc` and `.atloc` are in both. So Firefox opens a downloaded `.webloc` on macOS without its own warning. Whether a `file:` or `smb:` URL in such a file still does anything on a current macOS needs a Mac. Already a weak lead in secaudit3 (network-streams-cache.md), still open.
- Types that are in neither `sExecutableExts` nor `kBinaryFileExtensions`, so they get neither Firefox's warning nor a reputation check: `.appinstaller`, `.ppkg`, `.msu`, `.vsto`, `.rdp`, `.theme`, `.themepack`, `.deskthemepack`, `.iqy`, `.oqy`, `.rqy`, `.dqy`, `.contact`, `.diagcfg`, `.job`, `.osd`, `.wll`, `.ppa`, `.one`, `.psm1`, `.pyz`, `.pyzw` (Windows); `.prefpane`, `.tool`, `.shortcut`, `.safariextz` (macOS); `.appimage`, `.run`, `.flatpakref`, `.flatpakrepo`, `.snap` (Linux). `.wsb`, `.website`, `.ps1`, `.scpt`, `.workflow`, `.slk`, `.vhd` and `.vhdx` are only in the reputation list. Mozilla decided in bug 2021749 to leave `.rdp`, `.ps1`, `.scpt` and `.workflow` as they are. `.appinstaller`, `.pyz`/`.pyzw` (their siblings `.py` and `.pyw` are in the reputation list) and `.iqy` are the ones that I'd add first.
- `DataChannel::OnMessageReceived` (netwerk/sctp/datachannel/DataChannel.cpp:1645-1647) calls `GetDomDataChannel()` again after `AnnounceOpen()` has run script. If the worker is terminated during the "open" handler, it returns null and `->DoOnMessageAvailable()` crashes the tab. Fix: keep one RefPtr and check after AnnounceOpen.
- `NSSSocketControl::ActivateSSL` doesn't check `mFd`: StartTLS after the socket was closed is a null dereference (only chrome code can use TCPSocket).
- `nsCUPSShim` (widget/nsCUPSShim.cpp:46-59) has `bool success = true; success |= …`, so a CUPS function that's missing from the library is never noticed and a null function pointer is called later. Fix: `&=`.
- `nsRFPService::FontIsAllowedByLocale` (toolkit/components/resistfingerprinting/nsRFPService.cpp:3587) reads `*sAllowedFonts` off the main thread without a lock, while `CalculateFontLocaleAllowlist` on the main thread may clear and refill it. The only such caller is the font list thread at start-up on Windows, so it needs a change of `intl.accept_languages` at that moment.
- `SerialPlatformService::GetInstance` copies its static pointer without a lock while the shutdown code clears it (shutdown race only).
- `nsLanguageAtomService::GetLocaleLanguage` could reach the main-thread-only `OSPreferences::GetInstance()` from a worker if nothing had initialised it on the main thread before; in practice something has.
- `WebSocketChannel::OnTransportAvailable`: `MOZ_RELEASE_ASSERT` on `mNegotiatedExtensions`, which `WebSocketChannelParent::RecvAsyncOpen` takes from the child. A compromised content process that was given a PTransportProvider (only DevTools' server-side WebSockets) can crash the parent.
- `WebSocketChannelParent::RecvAsyncOpen` can be sent twice and replaces `mChannel` while the old channel keeps the parent as its listener (mix-up only).
- `PMCECompression::Inflate`: `mMaxMessageSize` doesn't limit the decompressed size of a message (memory use only).
- `FileSystemManagerChild::RecvCloseAll` doesn't check `MutableAccessHandlePtr()` for null, although the loop for writable streams does (not traced).
- `DNSRequestParent` takes any `trrServer` from a content process. Because `TRR::StoreIPHintAsDNSRecord` stores hints in the cache of the default server, such a process can set the RESOLVE_IP_HINT entry of any host in any partition; certificates are still checked. `SaveAdditionalRecords` would allow the same for ordinary entries, but `network.trr.add_additional_records` is false.
- Functional only: `HostRecordQueue::AddToEvictionQ` and `FlushEvictionQ` remove by key and can remove a newer record. An RTCDataChannel that's transferred but never received leaks and makes getStats() hang. `Http3TransportLayer` getters return NS_OK without writing the out parameter. `SandboxBroker::ThreadMain` leaks one descriptor when a child sends a malformed request. On Windows, `_DNSQuery_A_SingleLabel` stores the first four bytes of an AAAA record as an IPv4 address (pref off by default).

## Bugs of the group

"Read" means that I read the fix in the tree and the code around it, and looked for other places with the same mistake.

| Bug | What it was | Result |
|---|---|---|
| 2021666 | `.search-ms` not treated as executable | complete for that type (read); see weak leads for missing types |
| 2021749 | `.command` not treated as executable on macOS | complete for that type (read); see weak leads, `.webloc` |
| 2021776 | stale fragment state after a ProcessInput error | complete, no variants found (read); the socket-process path no longer exists |
| 2022256 | VerifySSLServerCertParent dispatch at shutdown | complete, no variants found (read); the class no longer exists |
| 2023958 | DNSPacket::FillBuffer length above the maximum | complete, no variants found (read) |
| 2024244 | lifetime of TLSServerSocket's connection info | complete, no variants found (read) |
| 2024250 | nsHttpChannel released off the main thread, race on a weak reference | complete, no new variants found. Read all custom Release() in netwerk, and listed every class with both a thread-safe refcount and weak references; Http2StreamBase was fixed by bug 2098776, and the HTTP/3 classes are already known |
| 2024251 | addr_info changed while a DNS record iterates over it | complete, no variants found (read) |
| 2024255 | missing addr_info_lock | complete, no variants found (read) |
| 2024265 | nsSocketTransport's ECH config without a lock | complete, no variants found (read); I found no C++ caller in netwerk that asks GetInterface for the DNS record |
| 2024666 | TLSTransportLayer::Close off the socket thread | complete; the siblings are known or already fixed in the fork (read) |
| 2024760 | IsPersistentFramePtr off by one | complete, no variants found (read) |
| 2024761 | WebSocketChannelChild::Release, count from 0 to 1 | complete (read) |
| 2024778 (and 2026152, a formatting commit) | select() with large descriptors | complete, no variants found (searched the whole tree) |
| 2027310 | ShowProtectedAuthPrompt and the caller's stack | complete, no variants found (read security/manager/ssl) |
| 2027322 | operation number in the sandbox broker's log | complete, no variants found (read the Linux broker, reporter, logging and profiler; the Windows dispatcher, our policy files and the IPC tag checks; macOS has no such numbers) |
| 2027323 | libsecret unloaded while used | complete, no variants found (all dlopen and dlclose users; the Kerberos library is never unloaded) |
| 2027427 | RTCDataChannel freed by a collection on the worker | complete; variant: see 1 |
| 2028292 | mListenerMT race in WebSocketChannel | complete (read) |
| 2028728 | psm::SyncRunnableBase, spurious wake-up | complete, no variants found (read) |
| 2029061 | GetSingleton of moz-* handlers off the main thread | complete; only the harmless leads above (searched for static singletons in the tree) |
| 2029063 | nsThreadPool's mIsAPoolThreadFreePtr | complete, no variants found (read) |
| 2029911 | MozSrc and resource handlers' GetSingleton | complete, see 2029061 |
| 2030105 | DetachCallback under a read lock | complete, no variants found (read) |
| 2030370 | SocketProcessBridge, BackgroundDataBridge | not examined, because the code no longer exists (removed with bug 2077172) |

Not read: TRRQuery.cpp, and TRRService.cpp beyond its singletons and shutdown. Nothing was tried on Windows or macOS.
