# media group

The letters are in order of discovery; the sections are in order of seriousness. CONFIRMED by reading means that every link of the path was read in the code. Only H was reproduced in a browser (Linux); A to C need Windows, E needs hardware.

No fix of this group is backed out at the moment, but the related bug 2054725 is (F). The fork's own commits don't touch dom/media/mp4, gmp, eme, ipc or systemservices.

Not reached: MFTEncoder, DXVA2Manager and FFmpegVideoEncoder were not read in full; libvpx was not compared with the libaom fix (2082053); ExternalEngineStateMachine was read only for messages after shutdown (fine); PCameras only for frame buffers, allocation and start.

## F. The check that a GMP node ID belongs to the content process that asks for it was backed out and not relanded, and bug 1889169 now depends on it

- Rating: CONFIRMED by reading. Severity: moderate (breaks the site separation of CDM identity and storage; needs a compromised content process).
- Original fixes: bug 2054725 (b003f0d0f62a "Validate GMP launch node-id origins against the content process remote type", 09660d16d174 "Remove the unused GMP getNodeId callback API"), landed 2026-08-05, reverted 2026-08-06 by 100490def163 because of test_eme_createMediaKeys_iframes.html. origin/main has no reland and HEAD has no such check. Not in the group list; found while following bug 1889169. It is the same mistake as bug 2032435 (0faa41ef154b, principal of PMedia GetPrincipalKey not validated).
- Variant, `dom/media/gmp/GMPServiceParent.cpp`:
  - `GMPServiceParent::RecvLaunchGMP`: `mService->GetNodeId(aNodeIdVariant, nodeIdString)`, with the origins (or a finished node ID string) as the child sent them.
  - `GMPServiceParent::RecvGetGMPNodeId`: `nsresult rv = mService->GetNodeId(aOrigin, aTopLevelOrigin, aGMPName, id); aResolve(id);`. 2054725 had removed this message as unused; bug 1889169 part 4 (608da0f8377a) uses it to hand out the ID that names a site's MediaFoundation CDM store.
- Path: compromised content process for site A sends GetGMPNodeId(B's origin, B's top-level origin, MF CDM name) and gets B's ID. It sends that ID in PMFCDM Init. `MFCDMParent::RecvInit`, `ResolveStore` and `GetSiteStoreDir` (dom/media/ipc/MFCDMParent.cpp) check only the syntax (`IsValidGMPNodeIdSalt`), so A's CDM opens B's persistent store. For Widevine and ClearKey through GMP the same works with LaunchGMP: A gets a bridge to the plugin process that has B's node ID and storage.
- Refutation tried: looked for remote type or principal checks in GMPServiceParent, GeckoMediaPluginServiceParent::GetNodeId, the actor's creation, and MFCDMParent: none.
- Fix: reland 2054725 with the iframe test fixed, and apply the check to RecvGetGMPNodeId too. For a node ID passed as a string, the parent has to remember which IDs it gave to that process (also for MFCDMParent).

## A. MFMediaEngineParent accepts the CDM of another content process

- Rating: CONFIRMED by reading. Severity: low to moderate (Windows with MOZ_WMF_CDM; needs a compromised content process; protected output stays on a protected surface).
- Original fix: bug 2102183 (02fce669f8d1, media engine actors only in the media engine utility process) and its sibling bug 2059999 (a07b9d35bb51), which added `MFMediaEngineParent::IsMediaEngineIdAllowed(aId, aManager)` so that a decoder can't name the media engine of another content process. The engine to CDM link has no such check.
- Variant: `dom/media/ipc/MFMediaEngineParent.cpp`, `MFMediaEngineParent::RecvSetCDMProxyId` (line 809 on):

      mProxyId = Some(aProxyId);
      RefPtr<MFCDMParent> cdmParent = MFCDMParent::GetCDMById(aProxyId);
      if (!cdmParent) {

  Nothing compares the CDM's manager with the engine's. IDs count up from 1, and one MF_MEDIA_ENGINE_CDM utility process serves all content processes. `MFCDMParent::mManager` (MFCDMParent.h, set in the constructor) is stored and never read.
- Path: compromised content process A creates its own PMFMediaEngine, sends SetCDMProxyId(n) with small n, and gets content process B's MFCDMParent. Its engine is attached to B's CDM proxy and keys (GetMFCDMProxy, then SetContentProtectionManager / SetCDMProxy). On a hardware reset error, `RecoverProtectedPlayback` calls `cdmParent->OnHardwareContextReset()`, which closes B's sessions and recreates B's CDM. NS_ERROR_DOM_MEDIA_CDM_NOT_FOUND_ERR also tells A which IDs exist.
- Refutation tried: looked for a check in GetCDMById, in the other users of mProxyId (same file, four more `GetCDMById(*mProxyId)`), and in the manager: none. MFCDMChild and MFMediaEngineChild both use the manager for RemoteMediaIn::UtilityProcess_MFMediaEngineCDM, so a same-manager check keeps normal use working.
- Fix: give MFCDMParent a check like IsMediaEngineIdAllowed (compare its mManager with the engine's mManager) and do it before setting mProxyId.

## G. The node ID directory of a site is named by a 32-bit hash without a key, and the stored origins are never compared

- Rating: CONFIRMED by reading; the collisions were reproduced with a script that mirrors the hash (not in the browser). Severity: low to moderate (one site can get another site's CDM identity and storage; no compromised process needed, but the site must be allowed to use EME).
- Original fix: bug 1889169 (per-site MediaFoundation CDM stores), which rests on this ID to separate sites. The hash itself is old.
- Variant: `dom/media/gmp/GMPServiceParent.cpp`, `GeckoMediaPluginServiceParent::GetNodeId`:

      const uint32_t hash =
          AddToHash(HashString(aOrigin), HashString(aTopLevelOrigin));

  The directory is `gmp/$platform/$gmpName/id/$hash`. If it has a `salt` file, the salt is returned; the `origin` and `topLevelOrigin` files next to it are written but not compared. `mTempNodeIds` (private browsing) has the same 32-bit key.
- Path: HashString is a fixed function (mfbt/HashFunctions.h, no key), so the owner of a domain can choose a subdomain whose pair hashes like that of another site, with about 2^32 cheap steps. After that both sites have the same node ID: same plugin process, same storage, same MF CDM store. By accident: `/tmp/secvar/work/media/pairhash.py` finds 4 colliding pairs among 200000 generated .example names. Clearing one site's data also acts on the wrong origins.
- Refutation tried: looked for a comparison in GetNodeId, ReadSalt and EnsureMFCDMStorageDir: none; the origin files are read only when data is cleared.
- Fix: name the directory by a SHA-256 of both origins, or compare the stored origins on a hit and use a temporary ID when they differ. For private browsing, key the table by the strings.

## E. An AV1 frame with missing tiles is output from a surface that was never written (VAAPI, Vulkan)

- Rating: LIKELY. Missing link: whether the driver hands out new surfaces with old GPU memory of the same process in them. Severity: moderate at most (information leak between origins that share the RDD process), nothing if drivers clear.
- Original fixes: bug 2105917 (e9df92988cea, AV1 tile group end), 2104887 (8ef1732efc09, initializes the D3D11VA pool), 2104888 (0c9cc13c9066, VP9).
- Variant:
  - `media/ffvpx/libavcodec/cbs_av1_syntax_template.c`, tile_group_obu: `fc(tile_bits, tg_start, priv->tile_num, num_tiles - 1);` accepts a tg_start above the expected tile number, where the AV1 spec requires equality. av1dec.c ends the frame once the last tile was seen. A frame whose only tile group is (tg_start = N-1, tg_end = N-1) is therefore finished, output and kept as a reference with tiles 0 to N-2 never submitted.
  - `media/ffvpx/libavutil/hwcontext_vaapi.c` (vaapi_pool_alloc) and `hwcontext_vulkan.c` don't initialize new surfaces; the D3D11VA pool now does.
- Path: page video, demuxer, RDD process, av1dec with VAAPI (Linux), VideoFrame drawn to a canvas by the same page and read back.
- Refutation tried: the bounds of tg_start / tg_end are fine after 2105917, so this is not a memory safety bug. The VP9 failure path neither outputs the frame nor touches the references.
- Fix: reject a tile group whose tg_start isn't the next expected tile (small, and covers all hwaccels); clear VAAPI and Vulkan surfaces on allocation as for D3D11VA.

## H. The overflow check of mozilla::Box is folded away like the one in bug 2014872: a 64-bit box size crashes the content process

- Rating: CONFIRMED, reproduced. Severity: low (deliberate crash of the content process by any page with a video; no memory corruption found).
- Original fix: bug 2014872 (overflow check in MediaResourceIndex::ReadAt).
- Variant: `dom/media/mp4/Box.cpp`, `Box::Box`:

      int64_t end = static_cast<int64_t>(aOffset) + static_cast<int64_t>(size);
      if (end < static_cast<int64_t>(aOffset)) {
        // Overflowed.
        return;
      }

  The sum is signed, so clang drops the check. Seen in the disassembly of the b9 build: `add rdx,rcx`, then no comparison with the offset.
- Path: a box with `size == 1` and a 64-bit size of INT64_MAX at offset >= 1 gets a negative `mRange.mEnd`. That passes `mChildOffset > boxRange.mEnd` (compared as unsigned) and both Contains checks (signed, "end <= parent end"). For a leaf box, `Box::ReadAsSlice` computes a length of about INT64_MAX. If the stream's length is known (plain `src=`), nothing caps it and `BumpAllocator::Allocate` asks an infallible nsTArray for it.
- Reproducer: `/tmp/secvar/work/media/box/`: `patch.py` changes the tfhd box of a small fragmented file (`frag.mp4` to `bad.mp4`), `src.html?f=bad.mp4` plays it. The good file plays; the bad one kills the content process with MOZ_CrashSequence < EnsureCapacityImpl<nsTArrayInfallibleAllocator> < Box::ReadAsSlice < BoxReader < Tfhd < Moof::ParseTraf < Moof < MoofParser::RebuildFragmentedIndex < MP4TrackDemuxer. Through MSE (`t.html`) there is no crash, because the stream has no length and the read is capped at kMAX_BOX_READ.
- Is it worse than a crash? Followed the wrapped range through ReadAsSlice, Read, ReadCompleteBox, mInitRange / Metadata, mMediaRanges and MP4ContainerParser: every use ends in a failed read, an allocation that fails or aborts, or a comparison that is false. With diagnostic assertions, `MOZ_DIAGNOSTIC_ASSERT(mStart <= mEnd)` in Interval fires first.
- Fix: test before the sum, `if (size > uint64_t(INT64_MAX) - aOffset) return;`. A search for other signed "sum, then compare" checks in dom/media, image, netwerk/base and gfx/layers found none.

## B. Null dereferences in MFMediaEngineParent for messages after the engine is gone or for a track that doesn't exist

- Rating: CONFIRMED by reading. Severity: low (near-null crash of the CDM utility process, which all content processes share).
- Original fixes: 2102183, 2097853, 2106391 (state of the media engine and its streams).
- Variants, `dom/media/ipc/MFMediaEngineParent.cpp`:
  - `RecvNotifyEndOfStream`: `MOZ_ASSERT(mMediaSource); ... mMediaSource->NotifyEndOfStream(aType);`. mMediaSource is null before InitMediaEngine, after Shutdown, and after `DestroyEngineIfExists` ran because of an error; in the last case an honest child may still send it.
  - `RecvSetPlaybackRate`: `mMediaEngine->SetPlaybackRate(mPlaybackRate)` without the `if (mMediaEngine)` that Play, Pause, Seek, SetVolume and SetCDMProxyId have.
  - `GetMediaEngineStream`: `auto* stream = mMediaSource->GetAudioStream(); return new MFMediaEngineStreamWrapper(stream, stream->GetTaskQueue(), aParam);`, and `stream->AsVideoStream()->...` for video. Null when the engine was initialized without that track; reached from PRemoteDecoder construction with the child's own engine ID.
  - `dom/media/platforms/wmf/MFMediaSource.cpp`, `MFMediaSource::NotifyEndOfStream`: only `MOZ_ASSERT(mAudioStream)` / `MOZ_ASSERT(mVideoStream)` before the dereference.
- Refutation tried: no caller checks the track; the assertions are debug only.
- Fix: null checks that return IPC_OK() / nullptr / early.

## C. RemoteMediaDataEncoderParent::RecvEncode appends null audio frames

- Rating: CONFIRMED by reading. Severity: low (near-null crash of the RDD or utility process, needs a compromised content process).
- Original fix: bug 2089761 (f13178c3fa9d).
- Variant: `dom/media/ipc/RemoteMediaDataEncoderParent.cpp`, audio branch of RecvEncode:

      frames.AppendElement(
          remoteAudioArray->ElementAt(i).downcast<MediaData>());

  `ArrayOfRemoteAudioData::ElementAt` (RemoteMediaData.cpp) returns nullptr for an invalid array, a malformed entry (needs more data than its buffer has), or OOM. The video branch checks for null; this one doesn't. FFmpegAudioEncoder then has only `MOZ_ASSERT(aSample)`.
- Fix: null check and `aResolver(MediaResult(NS_ERROR_INVALID_ARG, __func__))` as in the video branch.

## D. The OOM cleanup in nr_reg_register_callback passes the wrong pointer

- Rating: CONFIRMED by reading. Severity: low (only when an allocation fails while r_log registers its callbacks; no page input reaches it). A correctness bug in the fix.
- Original fix: bug 2092933 (0f766e7078e8).
- Variant: `dom/media/webrtc/transport/third_party/nrappkit/src/registry/registrycb.cpp`, nr_reg_register_callback:

      if ((r=r_assoc_insert(nr_registry_callbacks, name, len, assoc, 0, nr_reg_assoc_destroy, R_ASSOC_NEW))) {
        nr_reg_assoc_destroy(&assoc);

  `nr_reg_assoc_destroy(void *ptr)` does `return r_assoc_destroy((r_assoc**)&ptr);`, so it wants the `r_assoc*` itself. Given `&assoc`, it treats the stack slot as an r_assoc, and frees what it finds there and then the stack address. The code before the fix had the same mistake.
- Fix: `nr_reg_assoc_destroy(assoc);`.

## I. Any content process can erase the device ID keys of all sites (PMedia::SanitizeOriginKeys)

- Rating: CONFIRMED by reading. Severity: low (loss of data, no disclosure; needs a compromised content process).
- Original fix: bug 2032435 (GetPrincipalKey in the same protocol now validates the principal; that fix is complete).
- Variant: `dom/media/systemservices/MediaParent.cpp`, `Parent<Super>::RecvSanitizeOriginKeys(aSinceWhen, aOnlyPrivateBrowsing)` acts for all origins without a check. On Android it also removes the MediaDrm provisioning of all these origins (`MediaDrmRemoteCDMParent::UnprovisionMediaDrmOrigins`).
- Callers: `MediaManager::SanitizeDeviceIds` (all keys; used by ClearDataService in the parent only) and MediaManager::Observe for "last-pb-context-exited" (private browsing keys only). The first never needs the message.
- Fix: remove the message, since the parent calls the function directly, or at least refuse `aOnlyPrivateBrowsing == false` from a content process.

## Weak leads

- ImageDecoder.cpp CheckOutstandingDecodes: the last `else` branch has no `++i`, so the loop never ends when all known frames are decoded and the frame count isn't complete (hang of the page's own process).
- EncodedAudioChunk adopts a transferred buffer with aligned start but without the end padding that AlignedBuffer promises to decoders; harmless while decoding is out of process.
- WebCodecsUtils.cpp CopyExtradataToDescription: result of JS::NewArrayBufferWithContents used without a null check (OOM; same kind as 2090661 part 1).
- ParamTraits<ArrayOfRemoteAudioData*>::Read lacks the `mSamples.Length() == mBuffers.Count()` check of ArrayOfRemoteMediaRawData (accesses are bounds-checked, so a safe crash).
- speex_resampler_init unchecked in MediaBufferDecoder.cpp, WaveShaperNode.cpp, DynamicResampler.cpp (OOM only; same kind as 2075986).
- MFMediaEngineVideoStream::mIsEncrypted is a plain bool used from several threads.
- MFCDMParent's constructor only asserts that it knows the key system; CoTaskMemAlloc results unchecked in BuildCapabilitiesArray / BuildCDMAccessConfig.
- nr_ice_component_finalize frees sockets that candidates still point to, but has no callers: delete it.
- nICEr: strdup/malloc results unchecked in ice_media_stream.cpp, ice_ctx.cpp, stun_proc.cpp, turn_client_ctx.cpp, ice_parser.cpp, addrs.cpp (OOM only; not followed further).
- NrIceCtx::stream_ready / stream_failed / stream_disconnected / stream_gathering / msg_recvd still only assert that FindStream succeeded, unlike stream_checking after 2093665; no path with a removed stream found.
- HTMLMediaElement::UpdateSrcStreamVideoPrincipal only relaxes the principal: a late frame of the previous track, whose VideoOutput is still being detached, could arrive after the change; needs a race of milliseconds and no practical path was found.
- HLSDecoder::HadCrossOriginRedirects always returns false (known upstream as bug 1478843), so A to B to A redirects of HLS segments aren't treated as cross-origin in canvas, ImageBitmap and VideoFrame.
- WMFVideoMFTManager::CreateBasicVideoFrame returns with the buffer still locked when the stride is <= 0 or the plane size overflows; for IMF2DBuffer the end of the planes isn't compared with the buffer length.
- WMFMediaDataEncoder::ConvertToNV12InputSample uses uvStride = width, which ConvertToYUV420 rejects for an odd width (functional bug: every frame fails).
- AppleVTEncoder WriteNALUs has only a MOZ_ASSERT for the unit size (the data comes from VideoToolbox).
- GMPServiceParent::RecvLaunchGMP never calls aResolve when SendInitGMPContentChild fails (2054725 had fixed that too).
- CamerasParent::RecvReleaseFrame puts whatever the child sends into the ShmemPool; one frame too many hits the bounds check of nsTArray in ShmemPool::Put, a safe crash of the parent process by a compromised content process. The pool should refuse it with IPC_FAIL.
- SpeechRecognitionParent::RunHWInferenceBoolQueries tracks each query in one request holder, so two pending queries on one actor trip the diagnostic assertion in Track (utility process, Nightly only; whether honest content can do it wasn't checked).

## Table

| Bug | What it was | Result |
|---|---|---|
| 1889169 | per-site MediaFoundation CDM stores, links followed when clearing storage | variant: see F and G (the parts themselves are complete; reland of all 7 verified) |
| 2014872 | overflow check in MediaResourceIndex::ReadAt | variant: see H (Ogg, FLAC, MP3, ADTS, WebM, WAV and MoofParser arithmetic read: fine) |
| 2032435 | principal not validated in PMedia GetPrincipalKey | variant: see F and I |
| 2048327 | VideoFrame copies converted to RGB | complete, no variants found |
| 2061237 | WMF software stride from the wrong width | complete, no variants found (AppleVT, AOM, dav1d, VPX, Android, VideoData and encoder copies read) |
| 2061283 | external engine state machine state handling | complete, no variants found |
| 2068323 | uninitialized voice properties | complete, no variants found (read only the diff) |
| 2071063 | race in lazy backend creation | complete, no variants found (read only the diff) |
| 2071733 | plane bounds of FFmpeg frames | complete, no variants found |
| 2074894 | test only | not security |
| 2075986 | resampler overflow and init failure | complete; weak leads |
| 2076555 | mCORSMode kept on MediaSource attachment | complete, no variants found |
| 2079061 | element freed during time marches on | complete (read only the diff) |
| 2080941 | timeupdate during pause | diff read |
| 2081449 | principal of srcObject video | complete; weak lead |
| 2082053 | libaom configuration, control errors | complete (read only the diff); libvpx not examined |
| 2083363 | GMP file times in milliseconds | complete, no variants found |
| 2083621 | replaceTrack | complete (read only the diff) |
| 2084078 | file left open in ReadFromFile | complete, no variants found |
| 2086248 | principal and data source of the HLS decoder | complete, no variants found; weak lead |
| 2087643 | worklet recursion on a small stack | complete, no variants found |
| 2088355 | SpeechRecognition permissions policy | complete, no variants found (available, install and start all check it) |
| 2088644 | ChannelMediaDecoder state after owner notification | complete (read only the diff and callers) |
| 2089358 | audio configuration check in PDMFactory | complete (read the diff) |
| 2089761 | remote encoder message handling | variant: see C |
| 2090661 | WebCodecs transfers and cross-compartment buffers | complete; weak leads |
| 2091590 | decoder cloning across documents | complete as landed (part 1 was backed out and relanded as part 2) |
| 2092933 | OOM cleanup in nrappkit | variant: see D |
| 2093201 | dropped pool candidates still listed in their socket | complete, no variants found |
| 2093665 | stream removed while being checked | complete; weak lead |
| 2097420 | CDM proxy used without the lock | complete, no variants found |
| 2097422 | task queue of the stream dropped too early | complete, no variants found |
| 2097853 | raw stream pointer from lookup | variant: see B (null, not lifetime) |
| 2101576 | WMF software frame geometry | complete, no variants found; weak lead |
| 2102183 | media engine actors in the wrong process | variant: see A |
| 2104887 | D3D11VA pool not initialized | variant: see E |
| 2104888 | VP9 tile info read after start_frame | complete, no variants found |
| 2105917 | AV1 tile group end | variant: see E |
| 2106391 | media engine shutdown order | complete, no variants found |
| 2108914 | key ID count check | complete, no variants found |
| 2083098 | GeckoChildProcessHost child handle (named in the task) | complete (read only the diff of part 1) |
| 2054725 | GMP node ID origins not validated (not in the group list) | currently backed out: see F |
