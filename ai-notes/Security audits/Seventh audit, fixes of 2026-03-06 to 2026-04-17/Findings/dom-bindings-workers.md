# dom-bindings-workers

No security hole was found in this group. One ordinary bug is confirmed (an assertion that only debug builds have).

How it was examined: by reading the frozen tree (`/home/at/tmp/secaudit7-src`), by small static scripts, and by one dynamic test, `work/dom-bindings-workers/xc.py` with `www/a.html`. The page uses methods of another window's compartment (a same-origin popup) on streams, abort signals, events, history and Navigation API, IndexedDB, Web Locks, scheduler, WebCodecs, Web Audio, CryptoKey, ObservableArray and trusted types. 48 tests:

- optimized browser `ff`: all pass, and the bytes that come out of the streams are right.
- debug browser `ffdbg` (prime of 2026-12-29): 45 pass, no compartment mismatch; the byte tee tests hit finding 1 (two of the three were run there, the third, `teeByobEnq`, was not).
- debug browser with GC zeal 7,20 (170 collections in the first 4 s): the same 45 pass. With zeal 2,300 too, but that collected only 6 times in 4 s, so it says little.

There was no ASan build (`ffasan.ready` and `ffdbg-new.ready` didn't exist until the end).

## Findings

### 1. `JS::ArrayBufferClone` asserts that its source isn't a wrapper, but the byte stream tee passes wrappers

**CONFIRMED** (reproduced in the debug browser). **Not security**: only a wrong `MOZ_ASSERT`; release builds do the right thing. Worth fixing because it stops debug builds and fuzzers at a place where they look for the real bugs of bug 2026285. [WEB], all platforms, debug builds only.

Original fix: bug 2026285 (a8cf4320744d), values from another compartment in dom/streams.

`js/src/vm/ArrayBufferObject.cpp`, `JS::ArrayBufferClone`, line 4060:

    MOZ_ASSERT(srcBuffer->is<ArrayBufferObjectMaybeShared>());

Path: a page enqueues a chunk into a byte stream with the `ReadableByteStreamController.prototype.enqueue` of another window, so the chunk is made in that window's compartment. `PullWithDefaultReaderChunkStepMicrotask::Run` (`dom/streams/ReadableStreamTee.cpp`), or the microtask of the BYOB variant, enters the realm of the stream that was teed and calls `CloneAsUint8Array(cx, mChunk)` (`dom/streams/ByteStreamHelpers.cpp`). `JS_GetArrayBufferViewBuffer` unwraps the view and wraps its buffer into the current compartment, so `viewedArrayBuffer` is a cross-compartment wrapper, and `JS::ArrayBufferClone` gets it.

Tried to refute: that it is harmless in release builds was checked by reading (`JS::IsDetachedArrayBufferObject` uses `maybeUnwrapIf`, `JS::ArrayBufferCopyData` uses `maybeUnwrapIf`, reports "access denied" if that fails, and checks the range against the unwrapped lengths; the offset and length come from `JS_GetTypedArrayByteOffset`/`ByteLength`, which unwrap) and by the optimized browser, where both branches get the right bytes. The other two callers don't pass wrappers, as far as read: `CloneBuffer` in `dom/media/webcodecs/WebCodecsUtils.cpp` unwraps first, and `ReadableByteStreamControllerEnqueueClonedChunkToQueue` takes the descriptor's own buffer (the `detached` tests pass in the debug browser).

Upstream: the same code in `origin/main` (249bbe33a9a0).

Fix: `MOZ_ASSERT(srcBuffer->canUnwrapAs<ArrayBufferObjectMaybeShared>());`.

Reproduce (in `/home/at/tmp/secaudit7/work/dom-bindings-workers`): `python3 xc.py ffdbg "" "bytes%20tee" 70`.

## Weak leads

1. `ClonedErrorHolder::Init` (dom/ipc/ClonedErrorHolder.cpp) still takes `mResult = nsresult(result)` from the wire, also ErrorResult's internal codes (module `NS_ERROR_MODULE_ERRORRESULT`), which 4b3e088a325c refuses in `ErrorResult::DeserializeDOMExceptionInfo`. No path from there to `ErrorResult::Throw` was found (`Promise::TryExtractNSResultFromRejectionValue` and `nsXPCWrappedJS::CheckForException` are the consumers looked at). Fix: fail if `NS_ERROR_GET_MODULE(nsresult(result)) == NS_ERROR_MODULE_ERRORRESULT`. [CP]
2. `WriteFinishedPromiseHandler::WriteFinished` (dom/streams/ReadableStreamPipeTo.cpp): `error = Some(mError)` isn't wrapped into the realm of `aCx`, unlike in `ShutdownActionFinishedPromiseHandler`. All consumers that were read wrap it later.
3. `ErrorResult::NoteJSContextException` doesn't clear the union's data first; `AssignErrorCode` only asserts that in debug builds. No caller that throws twice was found.
4. `ReadableStreamFulfillReadRequest` (dom/streams/ReadableStream.cpp) has no return after `CloseSteps` when `aDone`: differs from the specification, no harm found.
5. `DigitalCredentialHandler`: `Follow(signal)` and then `Signal()->Aborted()` is a null dereference for a signal that is already aborted, but `CredentialsContainer` checks that first.
6. `ParamTraits<StructuredCloneData*>::Read` takes `supportsTransferring` from the wire: a BroadcastChannel message from a compromised content process that is flagged so is cleared by the first `SendNotify`, so the second `WriteIPCParams` release-asserts on an empty `Maybe`. Parent crash only, not tested. [CP]
7. `RuntimeService::RegisterWorker` calls `UnregisterWorker` while it holds `mMutex` if `Navigator::GetAppVersion` or `GetPlatform` fails: deadlock, practically unreachable.
8. `SpeechRecognition::OnDeletePhrases` after the cycle collector's unlink: at most nsTArray's bounds check.
9. `mozPersonalDictionarySave::Run` (extensions/spellcheck/src/mozPersonalDictionary.cpp): the early return of `MOZ_TRY(NS_NewSafeLocalFileOutputStream(...))` leaves `mSavePending` true and notifies nobody, so the next `Save` or `EndSession` (`WaitForSave`) blocks the parent's main thread forever. Needs a profile directory that can't be written. Not security, not tested. The `mon.Wait()` in `WaitForLoad` and `WaitForSave` also has no loop.
10. `TimeUnit` (dom/media/TimeUnits.h and .cpp) calls `mTicks.value()` in comparisons and conversions without `isValid()`. Since 42241e9b6af2 that is a release assertion: at most a crash of the content or media process with extreme media times. No concrete path was traced. [WEB]
11. `ModuleLoaderBase::OnLoadRequestedModulesRejected` (js/loader/ModuleLoaderBase.cpp): if it returned false after its release of the request, `StartFetchingModuleDependencies` would call it again and release twice. The false return looks unreachable. Fix: return true once the request is released.

## Bugs of the group

| Commit, bug | What it was | Result |
|---|---|---|
| 48b1ed7a2ce4 2005113 | cloned body given to `FetchBodyBase::mReadableStream` | complete, no variants found (diff, later rework 38e360c0d435 and the current body code read) |
| 17b2e8b47ee5 2018379 | serializer of `ErrorResult` trusted the wire | complete, no variants found; weak lead 1 |
| 557568e88c39 2022034 | number from the wire made into a JS value without canonicalizing NaN | complete, no variants found |
| 2d9471330fd5 2023544 | `InputStreamHolder` kept its raw owner's reference | complete, no variants found (diff and current file) |
| 57c3ee5f927e 2023545 | too many `MOZ_KnownLive` in the byte controller | complete, no variants found |
| 498490570b5d 2023608 | ObservableArray handler read from the wrong slot or through an Xray | complete, no variants found (also run across compartments) |
| 21b5c843375b, c277bde3e401 2023670 | input streams in messages that aren't transfers | complete, no variants found; weak lead 6 |
| 2b8d492c0e75 2023748 | flags of `mozPersonalDictionary` raced | complete, no variants found; weak lead 9 |
| cef9f6f237ad 2024346 | `RuntimeService::Cleanup` ran twice | complete, no variants found |
| 42241e9b6af2 2024396 | `CheckedInt::value()` is a release assertion now | complete, no variants found (script over the tree, suspicious callers read by hand); weak lead 10 |
| 0646386ee156 2024416 | ObservableArray callback on a dead owner | complete, no variants found; weak lead 8 |
| e3e5ae9641a1 2024443 | result thrown twice in `CryptoKey::GetAlgorithm` | complete, no variants found |
| 2090362e3a2d 2024446 | abort algorithm removed its own follower | complete, no variants found; weak lead 5 |
| f0a3544fce19 2024476 | `mNavigatorProperties` read without the lock | complete, no variants found; weak lead 7 |
| 9b5bf079cc0b 2024477 | stale XHR reused | complete, no variants found |
| 777e7c3c5633 2024478 | XHR died during its listeners | complete, no variants found |
| 94b3b34a6bab 2025332 | union data of `ErrorResult` not cleared | complete, no variants found; weak lead 3 |
| 769b34051d54 2025350 | size of a clone cut to 32 bits | complete, no variants found (the check was removed on purpose by 859dbf2ade6c, after e91bb40abc48 moved it into `JS_WriteUint32Pair`) |
| 8c0c8b9eb6fe 2025381 | reason of `AbortSignal` not wrapped | complete, no variants found (also run across compartments) |
| 764a9086e901 2025955 | raw `DOMEventTarget` in worker runnables | complete, no variants found |
| 12d428d3f6a3 2025960 | raw pointers in `WorkerDebugger` runnables | complete, no variants found (`RemoteWorkerDebugger*` not read in depth) |
| 6ba219064ac0 2025962 | callbacks after an AudioWorklet's JSContext was gone | complete, no variants found |
| a8cf4320744d 2026285 | values in dom/streams not wrapped | variant: see 1 (debug assertion only); all of dom/streams read and run across compartments; weak leads 2, 4 |
| 2e62f4f88a8e 2026310 | unrooted sequence in `ProcessProfileData` | complete, no variants found (static search, GC zeal run) |
| 50f8a659f295 2027158 | promise holders in `FetchEventOp` | complete, no variants found |
| db9ef8ccbcc7 2027318 | `RemoteSpellcheckEngineChild` destroyed wrongly | complete, no variants found |
| 519cd1caab8c, 6164ea4bacae 2027541 | raw pointer in `import.meta.resolve` | complete, no variants found; weak lead 11 |
| b603d9c5f525 2027697 | unchecked enum from the wire (`PropertiesFile`) | complete, no variants found (read only the diff) |
| 5661c7ad9d37 2028011 | function name that isn't a string in `exportFunction` | complete, no variants found |
| 4a9df9b0308c 2028528 | unrooted dictionary in `ReportingHeader` | complete, no variants found (static search) |
| 04e97a00b424 2030111 | `ScriptExecutorRunnable` dispatched twice | complete, no variants found |
| 14d1a3af3904 2031064 | EventSource in a worker without the worker's client info | complete, no variants found (ReportDeliver, Notification and PushManager not read in depth) |
| 842ae3933e8b 2031121 | unrooted value in `TrustedTypeUtils` | complete, no variants found (static search, GC zeal run) |
| 8fedc44fe87b 2031122 | order of rooting in `ConsoleInstance` | not security (false alarm) |
| eb5b634c606f 2031123 | eval in worklets in spite of trusted types | complete, no variants found |
| 7c48727238fc 2031904 | `FilteringWrapper` lacked a trap | complete, no variants found |
