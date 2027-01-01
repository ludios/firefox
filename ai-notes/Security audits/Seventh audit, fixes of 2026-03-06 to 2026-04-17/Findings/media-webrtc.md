# media-webrtc

Line numbers are for /home/at/tmp/secaudit7-src. Browser used: /home/at/tmp/secaudit7/ff/firefox (optimized). Scripts are in /home/at/tmp/secaudit7/work/media-webrtc/.

Premise check: this fork has no socket process, so there is no PMediaTransport. nICEr, nrappkit, DTLS and SRTP run on the socket thread of the content process, so a bug in them is page or network -> content process. What a compromised content process reaches in the parent is PStunAddrsRequest, PWebrtcTCPSocket, PUDPSocket, PCameras and PWebrtcGlobal.

## 1. WebRTC shows a page the user's real IP address while the VPN is on

Rating: CONFIRMED, reproduced with the browser's own IPPProxyManager. Trigger: [WEB], no interaction. Platforms: all that have IP Protection; also anyone who sets `media.peerconnection.ice.proxy_only_if_behind_proxy` by hand.

Severity guess: the same as the original bug, or a bit higher (sec-low to moderate, privacy). Any page can undo the fix with one line of script, and hiding the address is what the VPN is for. No memory safety is involved.

Original fix: bug 2026571, 3c79b69e2fe1. `IPPSessionPrefManager` sets the pref `media.peerconnection.ice.proxy_only_if_behind_proxy` to true while the proxy is in state ACTIVE. The fix only adds the pref. What the pref does (`PeerConnectionImpl::ShouldForceProxy`) wasn't changed, and it fails open.

### 1a. Documents that have no HTTP channel, or whose channel doesn't know about the proxy

dom/media/webrtc/jsapi/PeerConnectionImpl.cpp, `PeerConnectionImpl::ShouldForceProxy` (4415) and `GetChannel` (4854):

```
  nsCOMPtr<nsIHttpChannelInternal> httpChannelInternal = GetChannel();
  if (!httpChannelInternal) {
    return false;
  }
  bool proxyUsed = false;
  (void)httpChannelInternal->GetIsProxyUsed(&proxyUsed);
  return proxyUsed;
```

`false` means "not proxied", so the PeerConnection gets no `NR_ICE_CTX_FLAGS_ONLY_PROXY`, `nr_ice_component_initialize_udp` gathers over direct UDP, and the page's STUN server sees the real address and returns it as a srflx candidate. This is the answer for:

- about:blank frames, srcdoc frames, blob: frames (all run). By the same code also data: frames, `window.open("")` popups, file: documents and extension pages (read, not run). A page needs only `new iframe.contentWindow.RTCPeerConnection(...)`.
- A document that came from the HTTP cache. `HttpBaseChannel::GetProxyType` (HttpBaseChannel.cpp 6979) is `mProxyType.valueOr(PROXY_TYPE_DIRECT)`, and `nsHttpChannel::OnStartRequest` sets `mProxyType` (nsHttpChannel.cpp 9544) only under `if (NS_SUCCEEDED(mStatus) && !mCachePump && mTransaction)`. `HttpChannelChild` then copies "direct" from the parent.
- A document that a service worker answered (`InterceptedHttpChannel` never sets `mProxyType`).

Results of t-vpnleak.py (pref set, local HTTP proxy, fake STUN server that always answers 203.0.113.77):

| document | STUN requests that arrived directly | srflx shown to the page |
|---|---|---|
| page itself, http: frame, first load of a cacheable page | 0 | no |
| about:blank, srcdoc and blob: frames | 1 each | yes |
| the same cacheable page, second load (0 requests reached the proxy) | 1 | yes |
| page answered by a service worker | 1 | yes |

t-vpnstate.py gives the same for the page itself (0) and its about:blank frame (1) with the real VPN manager in state `active`, its real channel filter, and the pref set by `IPPSessionPrefManager` itself.

### 1b. The pref is reset while the VPN still holds all other traffic

toolkit/components/ipprotection/IPPSessionPrefManager.sys.mjs, `#handleStateChange`:

```
    if (lazy.IPPProxyManager.state === lazy.IPPProxyStates.ACTIVE) {
      this.start();
      return;
    }
    this.stop();
```

`stop()` resets the pref in every other state. But in ERROR, in PAUSED when it was ACTIVE before, and in ACTIVATING, `IPPProxyManager` deliberately keeps the channel filter so that nothing goes out directly (`#setErrorState` -> `#connection.fail()`, `#setPausedState` -> `#connection.suspend()`, `#start` -> `#createChannelFilter`). WebRTC's UDP doesn't go through that filter, so the pref is its only protection. A page that was loaded through the VPN and stays open just has to create a new RTCPeerConnection after the state changed; it can poll for that.

Results of t-vpnstate.py, for the page itself (not a frame):

- One failed pass rotation (the provider reports `network_error` once): state `error`, filter active, pref false. `fetch` from the page fails with NetworkError, as intended. A new RTCPeerConnection sends 1 direct STUN request and the page gets the srflx candidate.
- Quota used up at rotation: state `paused`, filter active, pref false. 1 direct STUN request arrives while the dialog "VPN paused: close tabs / continue without VPN" is still unanswered.

ACTIVATING (retry after an error, start at browser startup) follows from the same code but wasn't run.

### Attempts to refute

- TCP candidates go through `WebrtcTCPSocket` and the proxy filter, so they don't leak; only UDP does.
- mDNS hides host candidates in these runs but not srflx ones.
- `mForceProxy` is computed in `PeerConnectionImpl::Initialize`, and nothing later checks it again.
- Per-site exclusion works per frame document (loadingPrincipal), so a document on an excluded site is rightly direct. The cases above are on sites that are not excluded.
- HTTPS and MASQUE proxies map to a type other than DIRECT, so an ordinary network load is fine.
- At startup the listener is registered before the state can reach ACTIVE. If the browser crashes while the VPN is on, the pref stays set, which fails closed.
- Tabs that were loaded before the VPN was turned on can still gather directly, but their site already knows the address.
- known.md, the note of known holes, the fork's commits and the older reports have nothing on this.

Upstream: `origin/main` has the same code in both files. The fork's own changes in these files don't touch this.

### Minimal fix

1. In `ShouldForceProxy`, fail closed once the pref is on: without an HTTP channel, use the answer for the nearest in-process parent or opener document that has one, and otherwise return true.
2. In `nsHttpChannel::OnStartRequest`, when there is no transaction, set `mProxyType` from `mProxyInfo`, which is resolved before the cache lookup. For intercepted channels, treat an unset `mProxyType` as "proxied" in `ShouldForceProxy` (this needs a getter that can say "unknown").
3. In `IPPSessionPrefManager`, keep the pref as long as `IPPProxyManager.active` is true (the filter is in place), not only in state ACTIVE.

Setting `media.peerconnection.ice.proxy_only` instead, as comments in the bug suggested, closes 1a in one line but breaks WebRTC over UDP on excluded sites, and still needs step 3.

Run with:

```
timeout 110 nice -n 10 python3 /home/at/tmp/secaudit7/work/media-webrtc/t-vpnleak.py
timeout 110 nice -n 10 python3 /home/at/tmp/secaudit7/work/media-webrtc/t-vpnstate.py            # failed rotation
timeout 110 nice -n 10 python3 /home/at/tmp/secaudit7/work/media-webrtc/t-vpnstate.py quota
```

They use ports 31190 to 31193. The fake STUN server binds the machine's own LAN address; nothing leaves the machine.

## 2. WebCodecs Vorbis encoder: garbage output, and uninitialised heap memory is encoded

Rating: CONFIRMED (wrong output reproduced; the uninitialised read is from reading the code). Trigger: [WEB]. Platforms: wherever ffvpx's libvorbis encoder is used; only Linux was run.

Severity guess: low, mostly a functional bug. It stays in the content process, goes to the page that owns the encoder, and heap poisoning makes the leaked bytes mostly constant.

Original fix: bug 2023555, a776111f0e44, in the same function. That fix is present and right.

dom/media/platforms/ffmpeg/FFmpegAudioEncoder.cpp, `FFmpegAudioEncoder<LIBAV_VER>::EncodeOnePacket` (324):

```
    MOZ_ASSERT(mCodecContext->sample_fmt == AV_SAMPLE_FMT_FLTP);
    DeinterleaveAndConvertBuffer(aSamples.data(), mFrame->nb_samples,
                                 mConfig.mNumberOfChannels,
                                 mFrame->extended_data);
```

`extended_data` is `uint8_t**`, so the template in dom/media/AudioSegment.h (`DestT** aOutput`) picks `DestT = uint8_t`. It writes `nb_samples` unsigned 8-bit samples into a plane that holds `nb_samples` floats. The last three quarters of each plane stay as `av_frame_get_buffer` left them (`av_malloc`, not zeroed), and `libvorbis_encode_frame` copies whole planes as floats.

Path: `new AudioEncoder` with `codec: "vorbis"` (allowed by `IsAudioEncodeSupported`) -> `encode(AudioData)` -> `EncodeOnePacket` -> output chunks to the page.

Results: a 0.5 sine encoded as Opus decodes to RMS 0.351 (right). The same as Vorbis decodes to 48704 frames of RMS 0, with no error. Control: real Vorbis packets from dom/media/test/sin-441-1s-44100.ogg decode to RMS 0.398, so the decoder is fine.

Attempts to refute: the write is smaller than the plane, so nothing is written out of bounds. mozjemalloc poisons the first 256 bytes of a freed block, and these planes are about 272 bytes, so old data seldom survives; I didn't see any real data come out.

Upstream: same lines in `origin/main`.

Fix: pass `reinterpret_cast<float**>(mFrame->extended_data)`, and add a test that decodes the result.

Run with `timeout 100 nice -n 10 python3 /home/at/tmp/secaudit7/work/media-webrtc/t-vorbis.py` (control: `t-vorbisdec.py`).

## Weak leads and ordinary bugs

None of these is a confirmed security bug.

- nICEr `nr_stun_decode_message`: `attr_info->name = attr_info->name;` should read `attr->name`. As a result `nr_stun_process_request` lists known attributes as unknown, and a debug assertion there can fail.
- nICEr `nr_stun_get_message_client`: a username that starts with ":" matches the default client (length 0 compared). The right password is still needed.
- nrappkit `NR_reg_get_child_count`: writes a size_t through a cast `unsigned int*`. Dead in Firefox, because the `stun_server` and `turn_server` registry keys are never set.
- `nr_ice_set_local_addresses`: `default_addrs` can be read uninitialised (not traced to an effect).
- nriceresolver: STUN and TURN host names are resolved by the ordinary DNS service even when a proxy is in use (compare 5C4).
- `DataChannelConnection::HandleOpenRequestMessage`: `std::min(65535, (uint16_t)prValue)` truncates where it should clamp; same in `SendDataMessage`.
- `DataChannel` closed on the socket thread while `ConnectToTransport` has it out of `mChannels`: the closed channel stays and its id can be used again. Only a MOZ_ASSERT notices.
- `OnIncomingStreamsReset` with an empty list ("all streams") is ignored.
- An `RTCDataChannel` transferred to a worker that never receives it is never ended (leak).
- dcSCTP: the t2-shutdown timer keeps running after a peer restart during shutdown (DCHECK only).
- libwebrtc `RtpPacket::RemoveExtension` drops the CSRCs.
- libwebrtc `PacketBuffer::FindFrames`: packets with different descriptor types in one frame are only checked by RTC_DCHECK.
- `WebrtcGmpVideoEncoder::Encoded` uses `data->frame_config` before it checks `data.isNothing()`.
- `WebrtcVideoConduit::GenerateKeyFrame` has no `return` after the error "Rid not in use".
- `WebrtcGmpVideoDecoder::mDecoderStatus` and `WebrtcMediaDataEncoder::mCodecSpecific` are used on two threads without a lock (scalars).
- `PeerConnectionImpl::DoSetDescriptionSuccessPostProcessing`: in the redo path the `JsepSession::Result` is never assigned, so an error is lost.
- `PeerConnectionImpl::SetPeerIdentity`: no null check of `GetPipeline()` (null dereference at most).
- `WebrtcTCPSocketParent`: `mAuthProvider.forget()` on the socket thread races with `GetAuthPrompt` on the main thread (null dereference in the parent at most).
- `AggregateCapturer::OnCaptureEnded`: its runnable calls `SendCaptureEnded` without looking at `mDestroyed` (harmless).
- `MediaTrack::RemoveAllResourcesAndListenersImpl`: the order differs from what the comment in `VideoOutput::NotifyRemoved` promises (hardening).
- `RTCCertificate` from a structured clone: key and certificate aren't checked to belong together (only makes DTLS fail).
- `IPPSessionPrefManager`: after a crash with the VPN on, the pref stays set for good (fails closed, but WebRTC over UDP stays off behind any proxy).

## Every bug in the group

"Landed diff and siblings read" means the fix is in the tree and I read the code around it for other instances of the mistake.

| bug | what it was | result | depth |
|---|---|---|---|
| 2021768 | signed char as an index | complete, no variants found | landed diff and siblings read |
| 2021769 | encoded frame's ArrayBuffer stays attached | complete, no variants found | landed diff and siblings read |
| 2021770 | address strings in nICEr | complete, no variants found | all of nICEr's fixed strings and their callers read |
| 2021925 | PCameras | complete, no variants found | landed diff and siblings read |
| 2023271 | serialization of local addresses | complete, no variants found | landed diff and siblings read |
| 2023555 | EncodeOnePacket | variant: see 2 | read and run |
| 2024458 | gathering state events | complete, no variants found | landed diff and siblings read |
| 2024604 | certificates in structured clones | complete, no variants found | landed diff and siblings read |
| 2025494 | error fields written by two threads | complete, no variants found | landed diff and siblings read |
| 2025515 | VideoOutput removal matches too much | complete, no variants found (with the later fix 40e8adbe26f9) | landed diff and siblings read |
| 2025517 | disconnecting MediaEventSources across threads | complete, no variants found | landed diff and siblings read |
| 2025520 | STUN attribute arrays | complete, no variants found | all fixed arrays in stun_codec, stun_msg and stun_build read |
| 2026571 | IP address shown while the VPN is on | variant: see 1 | read and run |
| 2027148 | PCameras | complete, no variants found | landed diff and siblings read |
| 2027384 | PCameras device change listeners | complete, no variants found | landed diff and siblings read |
| 2027499 | RTP CSRC counts | complete, no variants found | landed diff read, still there after later vendoring; siblings read in part |
| 2027501 | dcSCTP gap-ack blocks | complete, no variants found | landed diff and dcSCTP read |
| 2028000 | stream attributes after a failed allocation | complete, no variants found | landed diff and siblings read |
| 2029449 | consent callbacks that destroy their context | complete, no variants found | landed diff and all nICEr timer callbacks read |
| 2029461 | truncated lengths in r_strdup | complete, no variants found | diff read in part; r_strdup is gone; r_data and the string helpers read |
| 2029776 | PacketRouter races | complete, no variants found | landed diff and siblings read |

## Also read, nothing found

- libwebrtc: all RTCP packet parsers, transport feedback, the RTP header extensions (including the dependency descriptor and the generic frame descriptor), the VP8, VP9, H.264, H.265 and AV1 depacketizers, the VP8, VP9 and generic reference finders, UlpfecReceiver, FlexfecReceiver and ForwardErrorCorrection, and NetEq's RED splitter.
- mdns_service/src/lib.rs, nICEr, nrappkit and the transport layers.

These were read, not fuzzed.

## Not examined

- libwebrtc: the rest of NetEq and the jitter buffer, RTX, simulcast, pacing and bandwidth estimation beyond the PacketRouter fix.
- Whether fixes of upstream libwebrtc are missing: the tree was vendored on 2026-12-03 from a recent upstream revision, and comparing neighbouring code showed nothing missing, but I had no newer upstream to compare with.
- Nothing was run under ASan or in a new debug build: neither was ready.
- Finding 1 in state ACTIVATING, in data: frames, in popups, for file: documents and for extension pages is from reading the code only.
