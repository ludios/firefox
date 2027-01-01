# platform-os-mobile

Line numbers are for `/home/at/tmp/secaudit7-src`. Findings 1 and 2 were reproduced with `/home/at/tmp/secaudit7/ff/firefox`. All else is from reading. Both findings concern the VPN (IP Protection). It is off by default here (`browser.ipProtection.enabled` is false); for somebody who never turns it on, neither matters, except that finding 1 also affects anyone who sets `media.peerconnection.ice.proxy_only_if_behind_proxy` by hand for another proxy, or whose extension sets it (`webRTCIPHandlingPolicy` = `disable_non_proxied_udp`).

## Findings

### 1. With the VPN on, any page can learn the real IP address through WebRTC from an empty frame, a cached page or a service worker

- Rating: CONFIRMED by test. The test starts the VPN's own channel filter with a local proxy, and sets by hand the pref that the VPN sets when it becomes active; the real service was not used.
- Who: [WEB], no click needed. All desktop platforms.
- Severity guess: moderate. It discloses what the VPN exists to hide, to any site, with a few lines of script. No memory safety.
- Original fix: bug 2025849, 279a692e2f4c (which hosts go around the VPN's proxy). This is a sibling in the same feature, not a hole in that fix: traffic that goes around the proxy although it must not.
- The VPN guards WebRTC with one pref, `toolkit/components/ipprotection/IPPSessionPrefManager.sys.mjs` 41:

  ```js
  return [["media.peerconnection.ice.proxy_only_if_behind_proxy", true]];
  ```

  `dom/media/webrtc/jsapi/PeerConnectionImpl.cpp` 4414, `ShouldForceProxy()`, then asks whether the document was loaded through a proxy, and answers "no" whenever it can't tell:

  ```cpp
  nsCOMPtr<nsIHttpChannelInternal> httpChannelInternal = GetChannel();
  if (!httpChannelInternal) {
    return false;
  }
  ```

- Variant a: a document without an HTTP channel (`about:blank`, `srcdoc`): `GetChannel()` (4854) returns null, so the connection isn't restricted. The page only needs `new frame.contentWindow.RTCPeerConnection(...)`. This has been so since at least 2019 (d65b3400a64c, bug 1569183).
- Variant b: a page that comes from the HTTP cache. `HttpBaseChannel::GetProxyType` (`netwerk/protocol/http/HttpBaseChannel.cpp` 6979) returns `mProxyType.valueOr(PROXY_TYPE_DIRECT)`, and `nsHttpChannel::OnStartRequest` (`nsHttpChannel.cpp` 9544) sets `mProxyType` only under `if (NS_SUCCEEDED(mStatus) && !mCachePump && mTransaction)`. This came with 72575ad073b1 (bug 2091707, 2026-11-13); before it, `GetIsProxyUsed` looked at `mProxyInfo`. A reload from the cache is enough.
- Variant c: a page that a service worker makes. Reproduced; I didn't trace which channel it gets.
- Path: the page makes the connection with its own STUN server -> `mForceProxy` is false -> ICE gathers host and server-reflexive candidates over UDP from the real interfaces -> the STUN server sees the real address, and the page gets it as an `srflx` candidate.
- Test: `cd /home/at/tmp/secaudit7/work/frontend-platform && nice -n 10 timeout 110 python3 vpn-webrtc.py` (ports 31206-31209, all on loopback). Results:

  | Document | Candidates | UDP straight to the STUN server |
  |---|---|---|
  | page from the network (control) | none | no |
  | `about:blank` frame | host, srflx | yes |
  | `srcdoc` frame | host, srflx | yes |
  | same page again, from the cache | host, srflx | yes |
  | page made by a service worker | host, srflx | yes |

  The service worker case needs its own run, because the worker takes longer to register: `python3 vpn-webrtc.py /home/at/tmp/secaudit7/ff/firefox sw-register,sw-register,from-sw,from-sw`.
- Refuted? The control shows that the pref works for an ordinary page, so the setup is right. The test sets `media.peerconnection.ice.loopback`, only so that the STUN server can be on loopback. WebTransport, the other source of UDP, was refused and sent nothing.
- Upstream `origin/main` has the same code in all three places.
- Fix: answer "proxied" when the answer isn't known. In `ShouldForceProxy()`, for a document without an HTTP channel use the embedding or opening document's answer, and return true if there is none. In `GetProxyType()`, when `mProxyType` is `Nothing`, derive it from `mProxyInfo` with `GetProxyTypeHelper` (that restores the behaviour before 72575ad073b1). Check separately what a page from a service worker needs. Returning true for every document without an HTTP channel is simpler, but would break WebRTC in such frames on sites that the user excluded from the VPN.

### 2. The VPN decides by the page that loads, not by the address that is loaded: Reader View images go out with the real IP address, and LAN addresses go to the proxy

- Rating: CONFIRMED by test.
- Who: [WEB] for Reader View, but the user must open it. Local file for the `file:` case. All desktop platforms.
- Severity guess: low to moderate (privacy). It undoes the VPN for the site that is being read.
- Original fix: bug 2025849, 279a692e2f4c: `http://[::1]` was sent to the proxy. The fix replaced `isLocal(uri)`, a check of the destination, by a check of `loadInfo.loadingPrincipal`. da6613bf06aa (bug 2034102, 2026-06-30) did the same to the check of the scheme. So the fix corrected the spelling problem and lost the destination.
- Code: `toolkit/components/ipprotection/IPPChannelFilter.sys.mjs` 312, `#principalForChannel`, returns the loading principal if there is one that isn't the system's. `IPPSiteRuleProviders.sys.mjs` 121-130 then excludes the request if that principal

  ```js
      !principal?.isNullPrincipal &&
      !principal?.schemeIs("http") &&
      !principal?.schemeIs("https")
  ```

  or `principal.isLoopbackHost || principal.isLocalIpAddress`. The comment there speaks of "traffic that can never be proxied", but the page's scheme says nothing about the traffic.
- Effect a, around the proxy: requests of any page whose principal isn't http(s), or that is on a local host. Seen in the test:
  - Reader View (`about:reader`): the article itself is fetched through the proxy, but its images are fetched directly. A site that gives each visitor's article its own image URL can join the VPN session to the real address.
  - a local HTML file (`file:`), e.g. a saved page or an attachment: direct.
  - a page on `localhost` that loads something from a public host: direct.
  - by calling `shouldProxy` only: pages of extensions (`moz-extension:`), `about:newtab`, `resource:`. So an extension's own requests don't use the VPN. Upstream may want that for some of these, but nothing in the code or docs says so.
- Effect b, to the proxy: a public page's request to `http://192.168.1.1/` or `http://10.11.12.13/` is sent to the VPN's proxy (`CONNECT 10.11.12.13:80`). That tells the proxy about the host, and the proxy may connect to its own network. Before 279a692e2f4c such requests were direct. Loopback addresses are safe: `nsProtocolProxyService::CanUseProxy` refuses a proxy for them whatever the filter says, which I also saw in the test.
- Other spellings: `localhost.`, `a.localhost.`, `[::ffff:127.0.0.1]`, `[::ffff:192.168.1.1]`, `[64:ff9b::7f00:1]`, `2130706433`, `0x7f.1`, `0.0.0.0`, `fe80::1` and `fd00::1` are all recognized when typed into the address bar. Not recognized, so sent to the proxy: 100.64.0.0/10 (carrier NAT, and Tailscale: `NetAddr::IsIPAddrLocal` leaves it out, though `GetIpAddressSpace` calls it private) and local names (`nas.local`, `router`, `x.home.arpa`), which the code before 279a692e2f4c partly excluded.
- Test: `cd /home/at/tmp/secaudit7/work/frontend-platform && nice -n 10 timeout 90 python3 vpn-principal.py` (ports 31206-31208). `DIRECT TLS ClientHello with SNI [b'article.example.com']` is the Reader View image; the one with `tracker.example.net` is the image of the local file.
- Refuted? I looked for another check of the destination: only `CanUseProxy`, for loopback. `test_IPPProxyableRuleProvider.js` expects `file:` and `about:` principals to be excluded, but gives as the reason that "only http(s) traffic can be proxied", which is about the channel.
- Upstream `origin/main` has the same files.
- Fix: in `shouldProxy`, first decide by the destination: if the scheme of `getChannelURIPrincipal(channel)` isn't http(s), or its host is local, return false (and add `IsIPAddrShared` to what counts as local). After that, let `IPPProxyableRuleProvider` have no opinion on a loading page whose scheme isn't http(s), so that the mode decides. Keep the loading page for the user's own rules per site.

## Weak leads

- Swipe with a touchscreen (`widget.swipe.touchscreen.enabled`, on by default): the runnable of a finished swipe calls `nsIWidget::SwipeFinished()` (`widget/nsIWidget.cpp`, about 2662), which drops whatever `mSwipeTracker` is by then, also that of a newer swipe; `HandleTouchInputAsSwipe` (about 1441) then uses a null `mSwipeTracker`. Null dereference only. Read, not reproduced. Fix: pass the tracker and compare.
- [CP] `ProfileGenerationAdditionalInformation::MaybeCreateJSStringFromSourceData`: a child that sends a "retrievable file" source with an empty path gives `filePath()` a null pointer, and `strstr` gets it. Null dereference in the parent, only while a profile is taken.
- `PR_DuplicateEnvironment` (used by `process_util_posix.cc` when a process is started) walks `environ` under NSPR's lock, not under `gEnvLock` of the interposer, so it can race with a library's `setenv`. Nothing that a page controls.
- `nsITRRSkipReason` is serialized as contiguous but has a gap (32 to 36). I know of no use of the value as an index.
- Known before, still there: a file portal that answers and then fails the method call (null `mPortalProxy`); no null check of `mParentWidget` in the GTK colour picker's `OpenNative` [CP].

## All bugs

| Bug | What it was | Result |
|---|---|---|
| 2025849 | VPN proxied `[::1]` | variant: see 1 and 2; read and tested |
| 2023882 | GTK file picker and print dialog destroyed during their nested loop | complete, no variants found; read `nsFilePicker.cpp` with the portal path, and looked for every other nested loop in widget/gtk |
| 2027298 | colour picker's callback used after its actor was destroyed during the nested loop | complete, no variants found; read both proxies, the parent actor and the GTK picker. GTK clipboard: not examined, the sixth audit read it |
| 2024466 | a finished swipe's runnable used a dangling widget | complete; weak lead |
| 2025384 | `SwipeTracker` freed during event dispatch | complete; weak lead |
| 2026288 | DMABUF format from a child didn't match the number of planes | complete, no variants found; read both `ImportSurfaceDescriptor` and the texture host. VA-API and V4L2 decoders: not examined, they are in the media agents' area |
| 2027341 | profiler: lengths of JS sources read from another process | complete, no variants found; read all readers in `ProfileAdditionalInformation.cpp` and the parent's chunk controller. Marker deserialization: not examined |
| 2027738 | crash reporter: timeout outlived its progress bar | complete, no variants found; it is the only timeout in `gtk.rs`, and it is now tied to the widget |
| 2022608 | `secure_getenv` raced with `setenv` | complete; weak lead |
| 2028274 | `KeyWatcher` closed a handle twice, callback after destruction | complete, no variants found; read the other users of `RegisterWaitForSingleObject` in our code (`AvailableMemoryWatcherWin.cpp`; `object_watcher.cc` only by its calls) |
| 2030385 | enum with gaps serialized as contiguous | complete; a script (`work/frontend-platform/enums.py`) listed 254 serializers and the explicit values of their enums. About half could not be matched to a definition or come from macros and generated code, and I didn't look at those one by one. Weak lead |
| 2021727 | macOS updater installed DMGs | read only the diff; macOS only. Windows maintenance service: not examined, covered by earlier audits |
| 1929005 | Android: app-link DNS lookup in spite of DoH | read only the list of files; no shared code |
| 1983353 | Android: old message-manager event dispatcher | read only the list of files; the shared part (`PushRecord.sys.mjs`) is ordinary. Desktop's listeners on the global message manager: listed, and read only the JSON viewer's, which checks its sender |
| 1992585 | Android: intent selectors | read only the list of files; no shared code |
| 2003171 | Android: GeckoView messages not checked | read only the list of files; no shared code |
| 2018513 | Android: RTL domain in the address bar | read only the list of files; desktop's `UrlbarValueFormatter.#scrollHostIntoView` keeps the registrable domain visible |
