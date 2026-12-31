# Findings: media

(references are to `/home/at/tmp/secvar2-src`; most serious first)

## 1. Null dereference in HTMLMediaElement::FireTimeUpdate when a media fragment end outlives its decoder

- Rating: CONFIRMED (reproduced: content process segfault at address 0 in the test browser, twice). Severity: low, a page can only crash its own process.
- Found next to bugs 2079061 / 2074194 (media element lifetimes); not the same mistake.
- `dom/media/mediaelement/HTMLMediaElement.cpp`, `HTMLMediaElement::FireTimeUpdate`, line 7960:

      if (mFragmentEnd >= 0.0 && CurrentTime() >= mFragmentEnd) {
        Pause();
        mFragmentEnd = -1.0;
        mFragmentStart = -1.0;
        mDecoder->SetFragmentEndTime(mFragmentEnd);
      }

  `mFragmentEnd` is only set or reset in `ProcessMediaFragmentURI`, which only runs from `MetadataLoaded` with a decoder. A new load doesn't reset it.
- Path: `v.src = blobURL + "#t=0,0.4"`, wait for loadedmetadata, `v.srcObject = canvas.captureStream(); v.play()`. When the stream's time passes 0.4, `UpdateSrcStreamTime` calls `FireTimeUpdate` with a null `mDecoder`. Reproducer: `/tmp/secvar2/work/media/www/frag2.html` (`python3 /tmp/secvar2/work/media/frag.py frag2.html 8`).
- Upstream origin/main has the same code.
- Side effect without a crash: a stale end time also stops a later resource.
- Fix: reset `mFragmentStart = mFragmentEnd = -1.0` in `AbortExistingLoads` (or `ResetState`), and test `mDecoder` before the call.

## 2. A TURN redirect to a loopback or link-local address is used although the code decides not to use it

- Rating: CONFIRMED (reproduced in the test browser). Severity: low, defence in depth: a TURN server can make the browser open a TCP connection to a port on 127.0.0.1 or 169.254/16, but no data is sent and I see nothing that the page could observe (it gets `icecandidateerror` 300 at once, before the connection's outcome is known).
- Found next to bugs 2061331 / 2061508 / 2078902 (nICEr); not the same mistake.
- `dom/media/webrtc/transport/third_party/nICEr/src/stun/turn_client_ctx.cpp`, `nr_turn_stun_ctx_handle_redirect`, lines 305-315:

      while (!alternate_addr && !nr_stun_message_get_attribute(...index++, &attr)) {
        alternate_addr = &attr->u.alternate_server;
        if (nr_stun_transport_addr_check(alternate_addr, ctx->stun->mapped_addr_check_mask)) {
          r_log(... "not trying %s, since we are configured not to use addresses of this type (eg; loopback)" ...);
          continue;
        }

  The two other rejections in the loop set `alternate_addr = 0` first; this one doesn't, so the loop ends with the refused address selected.
- Path: page adds an ICE server `turn:attacker?transport=tcp`; that server answers Allocate with error 300 and ALTERNATE-SERVER 127.0.0.1:PORT. The address is copied into `tctx->turn_server_addr`, a new socket is created and `nr_socket_connect(tctx->sock, &tctx->turn_server_addr)` runs. Only then `nr_stun_client_start` refuses the peer ("Peer address is bogus"), so the Allocate request isn't sent. For UDP nothing at all is sent.
- Reproducer: `timeout 80 python3 /tmp/secvar2/work/media/turn.py` (local TURN stub on the LAN address, page `www/turn.html`). `turn:127.0.0.1:29955?transport=tcp` in the page's own list: no connection. The same address by redirect: connection accepted on 127.0.0.1, 0 bytes received, closed after about 1 s.
- Why it matters: addresses of this type in the page's own server list are refused in `nr_ice_candidate_check_stun_turn_address` (`ice/ice_candidate.cpp:609`), so the redirect gets around that check. The parent (`WebrtcTCPSocketParent::RecvAsyncOpen`) only checks the port (`IsWebrtcPortAllowed`).
- Second effect: a valid ALTERNATE-SERVER after the refused one is never tried.
- Upstream origin/main has the same code.
- Fix: `alternate_addr = 0;` before that `continue`.

## 3. PipeWire screen capture reads `pw_` after it was freed (public libwebrtc fix not vendored yet)

- Rating: CONFIRMED (every link read; not run, it needs a portal session and a race). Severity: low. It is a use after free in the parent process, but only one pointer is read from the freed object and nothing is done with it.
- Found while checking whether the libwebrtc updates (bug 2081535) lack siblings.
- `third_party/libwebrtc/modules/desktop_capture/linux/wayland/shared_screencast_stream.cc`, `SharedScreenCastStreamPrivate::CaptureFrame`, line 818:

      MutexLock latest_frame_lock(&latest_frame_lock_);
      if (!pw_ || !pw_->stream || !latest_available_frame_) {

  `StopAndCleanupStream` clears `latest_available_frame_` under that lock, but runs `pw_.reset()` (line 801) without it.
- Path: the user ends the sharing in the desktop's own UI; the portal's "Closed" signal arrives in `ScreenCastPortal::OnSessionClosedSignal` -> `BaseCapturerPipeWire::OnScreenCastSessionClosed` -> `StopScreenCastStream`. The subscription uses GLib's default main context (no `g_main_context_push_thread_default` in the tree), so this is the parent's main thread, while `DesktopCaptureImpl::CaptureFrameOnThread` calls `CaptureFrame` on the "DesktopCapture" thread.
- What I tried to refute it: `capturer_failed_` is only set after the cleanup, so it doesn't help. The effect is small because `latest_available_frame_` is already null whenever `pw_` is freed, so the function returns right after the bad read. The similar unlocked uses in `UpdateScreenCastStreamFrameRate` / `UpdateScreenCastStreamResolution` would be worse (they signal an event on the freed loop), but nothing in Firefox calls `SetMaxFrameRate` / `UpdateResolution`.
- Upstream origin/main has the same code. libwebrtc fixed it on 2026-12-17: 3aee3a8085d4 "[Wayland] Fix use-after-free in CaptureFrame()"; the tree's base is af168e84bf (2026-12-03).
- Fix: take that commit: test only `latest_available_frame_`.

# Weak leads

Audio:
- `MediaEngineWebRTCAudio.cpp`, `AudioInputProcessing::PacketizeAndProcess`: a failed packetizer `Input()` is ignored in release, but the chunk is still appended to `mChunksInPacketizer`, so principals would shift (OOM only).
- `AudioConverter.h`, 3-argument `Process(aOutBuffer, aInBuffer, aFrames)`: resamples from `aInBuffer` instead of the mixed output; upmix plus resample would read out of bounds. No caller does that (hardening).
- `OpusTrackEncoder::Encode` writes up to 7682 samples after a smaller `SetLength`; stays below the AutoTArray's inline capacity of 9600 (fragile, not a bug).
- `FFmpegAudioDecoder::PostProcessOutput` indexes the frame's planes with the channel count of the codec context, not of the frame. They are equal for the single-threaded decoders used here; the frame's own count would be safer.
- `AppleATDecoder.cpp`: USAC error paths in `SetupDecoder` leave `mConverter` set without the cookie; `mAudioConverter` isn't recreated when the channel count changes after an error; `SetupChannelLayout` reads `mChannelBitmap` from a buffer that was just zeroed (functional only).
- `android/RemoteDataDecoder.cpp`, `HandleOutputFormatChanged`: checks the new channel count, but not a sample rate of 0.

Video:
- `AppleVTEncoder::CreateCVPixelBuffer`, planar path: ignores the origin of `mPictureRect`, so a cropped VideoFrame is encoded from the top left corner (functional only).
- `FFmpegVideoUtils.h`, `SetChromaPlaneGeometryFromAVFormat`: no YUVJ444P, treated as 4:2:0 in the copying path (wrong colours only).
- `DAV1DDecoder::InvokeDecode`: error returns without `dav1d_data_unref` and with the entry left in `mDecodingBuffers` (leak only).
- libwebrtc `libvpx_vp9_decoder.cc`, `Configure`: `2 * Width * Height` overflows int for 65535x65535; result is clamped anyway (fixed in libwebrtc 715b53d8c91f, not vendored yet).

EME and GMP:
- `MediaKeySystemAccessManager` unlink still rejects promises, the pattern of 2090592 (harmless: Promise methods return early once unlinked).
- `MediaDrmRemoteCDMParent::CreateCryptoInfo` (Android): `uint32_t totalSubSamplesSize` can wrap, so subsample sizes above the sample size reach `AMediaCodec_queueSecureInputBuffer`; the platform checks again. `Destroy()` uses `sCbMap->find` although `sCbMap` can be null when the first `RecvInit` failed.
- `GMPServiceParent.cpp`, `ExtractHostName`: `RFind(":")` cuts an IPv6 literal without a port, so "forget this site" misses its GMP storage; `MatchBaseDomain` returns false when the first file has no host, without looking at topLevelOrigin (privacy only).
- `EMEMediaDataDecoderProxy::Shutdown` doesn't disconnect `mKeyRequest` / `mDecodeRequest`; a key that becomes usable later could call Decode on a decoder that was shut down. Not verified; the reader normally flushes first.

FileBlockCache:
- `FileBlockCache::Flush` clears pending changes from a background task, so blocks that MediaCache writes right after `FlushInternal` are dropped and later reads return old file contents, possibly another resource's block. Only `cacheservice:empty-cache` triggers it. A failed `WriteBlockToFile` (disk full) is also ignored and the stale block read later.

WebRTC transport:
- `ice_candidate_pair.cpp`, `nr_ice_candidate_pair_start`: registers the STUN client again without deregistering the former handle when a failed pair is checked again or an `actual_pair` was registered before, so `nr_ice_candidate_pair_destroy` leaves an entry with a freed client in `isock->stun_ctxs`. Not reachable as a use after free: pairs are only destroyed together with their sockets (`nr_ice_remove_media_stream`, `NrIceCtx::Destroy`), except in `ice_unittest` (`destroy_peer_ctx`). Hardening: deregister first.
- `ice_component.cpp`, `nr_ice_component_consent_refreshed`: cancels `consent_timeout` without zeroing it; if creating the new timer fails (XPCOM shutdown only), the stale handle is cancelled again.
- STUN attributes after MESSAGE-INTEGRITY are honoured (`nr_stun_decode_message`), although RFC 5389 15.4 says to ignore them: someone on the path can append USE-CANDIDATE or a role attribute to a valid check.
- An isock stays in `component->sockets` with a null `stun_server` if `nr_stun_server_ctx_create` fails; `nr_stun_server_remove_client(NULL, ...)` would dereference it (OOM only).

# Bugs of the group

Depth: "read" = the fix, the code around it and the siblings named; "diff" = only the diff.

| Bug | What it was | Result |
|---|---|---|
| 2045379 | sample counts in audio packetizer / resampler paths (real fixes 356865dc0655, c12c5f7804a0) | complete, no variants found; weak leads (read) |
| 2050150 | NV12 destination stride too small for a chroma row, encoder frame-size parity (11398bfa55c5, cc4b52c57717) | complete, no variants found; weak leads (read) |
| 2059164 | AudioSegment resample sizes not checked (73aeb6c2eb44) | complete, no variants found (read) |
| 2059965 | mapped AppleVT inputs submitted without a copy (e52670d68dfa) | complete, no variants found (read) |
| 2059999 | media engine of a remote decoder could belong to another manager | complete, no variants found (read; I didn't list every `nullable` IPDL parameter) |
| 2061216 | audio channel count and rate limits in WebCodecs and AppleATDecoder | complete, no variants found: `PDMFactory` checks the configuration for all platforms (read) |
| 2061258 | dav1d error path in frame / tile initialization | complete, no variants found; fixed upstream in 1.5.5, survives vendoring (read) |
| 2061331 | nICEr socket / STUN server leaks | complete; variant: none, but see 2 (read) |
| 2061460 | coded geometry of native VideoFrames, format conversion | complete, no variants found (read) |
| 2061508 | removal of the stund 0.96 mode | complete, no variants found (read) |
| 2061793 | DTLS use_srtp cipher choice | complete together with 8307129ae71c, which is in the tree (read) |
| 2069804 | libvpx VP8 chroma motion vector outside the window (real fix: libvpx update ef723865eee0) | complete, no variants found (read) |
| 2071647 | object freed during promise resolution in MediaKeySystemAccessManager | complete, no variants found (read) |
| 2071733 | FFmpeg shmem buffers against frame planes (2a50cba249b9) | complete, no variants found (read; hardware frame paths not examined) |
| 2073647 | WebCodecs constructors and values from another compartment | complete, no variants found (read) |
| 2073653 | RTCEncodedFrame buffer | complete, no variants found (read) |
| 2074194 | MediaDecoder freed during metadata events | complete; see 1 (read) |
| 2074894 | Opus user comment patch level | not security |
| 2076000 | video visibility notifications handled synchronously | complete, no variants found (read) |
| 2076414 | DOMMediaStream listener list changed during iteration | complete, no variants found (read) |
| 2078631 | tests for the compartment mismatch of 2073647 | complete, no variants found (read) |
| 2078902 | nICEr function used as a timer callback without clearing the timer handle | complete; every timer handle in nICEr / nrappkit read; weak lead |
| 2078983 | RTCEncodedFrame buffer | complete, no variants found (read) |
| 2079058 | principal of a media resource | complete, no variants found (read) |
| 2079061 | media element freed during timeupdate / pause (9f8119a9bf91) | complete; see 1 (read) |
| 2079171 | MediaDecoder PlaybackEnded handling, lifetime | complete, no variants found (read) |
| 2079781 | `mPendingPlayPromisesRunners` changed during iteration | complete, no variants found (read) |
| 2081535 | libwebrtc: decoders reused after SetDecoders() | not security (functional regression fix), memory-safe in the tree; see 3 for a missing later fix |
| 2083628 | EMEDecryptor / MediaChangeMonitor decoder used without a strong reference | complete; weak leads (read) |
| 2083629 | FileBlockCache change index popped after block I/O | complete; weak lead (read) |
| 2084078 | GMP origin matching, file length limit (ebbb7328f589, 91a4f5a90b67) | complete; weak leads (read) |
| 2089755 | remote decoder actor accepted messages in the wrong state | complete, no variants found (read) |
| 2089759 | nullable media codec IPDL parameters | complete, no variants found (read) |
| 2090592 | ImageDecoder promises at cycle collection | complete with 2090661, which is in the tree; weak lead (read) |
| 2091337 | test only | not security |

Nothing in the group is currently backed out on origin/main.

Not examined: hardware frame paths of FFmpegVideoDecoder (VA-API, CUDA, DMABuf pool); the cubeb resampler; the tests of 2050626; bug 2074202 (named in my task, but its commits are in the group network-streams-cache); `nICEr` interface enumeration and `nr_socket_multi_tcp` listening sockets (off by default) only skimmed.
