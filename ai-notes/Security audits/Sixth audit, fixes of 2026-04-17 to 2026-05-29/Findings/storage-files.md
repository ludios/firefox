# storage-files (25 commits, 22 bugs)

Lines are those of /home/at/tmp/secaudit6-src. Scratch: /home/at/tmp/secaudit6/work/storage-files/.

## Findings

### 1. A huge padding size (or file size) from a content process wraps the quota counters that all sites share: no quota any more, or the data of other sites gets evicted [CP]

- **Rating**: CONFIRMED, reproduced in `ff` with a patched content process and a control run; every link of the padding path read. The second path (OPFS) is read only.
- **Severity guess**: low to moderate. A compromised process of one site can (a) write without limit until the disk is full, and (b) make the browser delete the best-effort storage (IndexedDB, Cache API, OPFS, localStorage) of every other site that isn't open, and refuse all new storage until a restart. No memory corruption, nothing is read. All platforms.
- **Original fixes that are incomplete**: bug 2015467, 7d64b59da468 "Validate cache response body padding size for invalid non-negative values", and its sibling bug 2058001, 0863c9ac9305 "validate quota object size". Both only refuse negative numbers. (They aren't in my list; I came to them from bug 2025940, the eviction fix, whose counters they feed.)
- **Variant**:
  - `dom/cache/Manager.cpp`, `CachePutAllAction::OnAsyncCopyComplete`, line 1008: `QM_TRY(OkIf(e.mResponse.paddingSize() == InternalResponse::UNKNOWN_PADDING_SIZE || e.mResponse.paddingSize() >= 0), NS_ERROR_UNEXPECTED);`. The sum after it is only guarded by `MOZ_DIAGNOSTIC_ASSERT(INT64_MAX - ...)`, which is off in this fork and in upstream's releases.
  - `dom/cache/FileUtils.cpp`, `BodyMaybeUpdatePaddingSize`: `if (!quotaObject->IncreaseSize(*aPaddingSizeInOut))`.
  - `dom/quota/CanonicalQuotaObject.cpp`, `IncreaseSize`, line 182: `AssertNoOverflow(mSize, aDelta); int64_t size = mSize + aDelta;` (a debug assertion). With INT64_MAX the sum is negative, and `LockedMaybeUpdateSize` says for `mSize > aSize` without `aTruncate`: `return true;`. So the limit is passed and nothing is counted.
  - When the entry is deleted, `DecreaseUsageForDirectoryMetadata(..., INT64_MAX)` -> `QuotaManager::DecreaseUsageForClient` -> `OriginInfo::LockedDecreaseUsage` (`dom/quota/OriginInfo.cpp`, line 131) subtracts it from the usage of the origin, of the group and from `mTemporaryStorageUsage`, the usage of all sites together. All are `int64_t`, so they are now about -2^63.
  - Second path: `RemoteQuotaObjectParent::RecvMaybeUpdateSize` (`dom/quota/RemoteQuotaObjectParent.cpp`, line 22; a sync access handle or writable stream of OPFS) checks `aSize >= 0` only. `LockedUpdateUsages` then compares `LockedGroupUsageWithReservations() + aDelta > quotaManager->GetGroupLimit()` and `newTemporaryStorageUsage + ... <= mTemporaryStorageLimit`. With `aSize = INT64_MAX` and a group usage above the size of the file (metadata.sqlite is enough), both sums are negative and both checks pass, with the same effect for as long as the handle is open.
- **Input to effect**: the process puts an opaque response with the padding 2^63-1 into its cache and deletes it: its own group and the global usage are about -2^63, and nothing is refused any more. Then it puts one with the padding 2^62 (this is now within the "limit"), and puts and deletes one with 2^63-1 again: the global usage wraps to about +2^62. From then on each write of any site finds the global limit exceeded, and `CanonicalQuotaObject::LockedEvictAndRetry` -> `CollectOriginsForEviction` deletes the least recently used origins that aren't open, over and over, without ever getting below the limit. The attacker can drive that with writes from a second site of its own.
- **Reproduce**: `cd /home/at/tmp/secaudit6/work/storage-files/t; timeout 60 python3 cp_pad.py` (with `nopatch`: control run). The script overwrites `InternalResponse::GetPaddingSize()` in the content process of `http://evil.localhost` through `/proc/PID/mem`, with the content sandbox off so that this is possible; nothing in the parent is touched. The address of the function is that of this build of `ff`. The limit is 200 MB for all sites, 40 MB per site. Output, shortened:

  | | patched process | control |
  |---|---|---|
  | evil writes 60 MB | `60 MB written`, usage `0/40960000` | `38 MB written QuotaExceededError` |
  | after the second round: usage of evil | `4611686018490512000/40960000` | |
  | victim (closed tab) on disk, before another site writes | 20533 KB | 20533 KB |
  | another site writes 3 MB | `QuotaExceededError` | `3 MB written` |
  | victim on disk afterwards | **0 KB** | 20533 KB |

- **Tried to refute**: the group limit doesn't help, because the overflow is in the sum before the comparison. `LockedMaybeRecordTemporaryStorageUsageUnderflow` only sends telemetry. A restart counts the usage again, which ends the eviction, but the deleted data is gone. (If an entry with the padding 2^63-1 is still on disk and `CacheQuotaClient::InitOrigin` scans the origin again, its usage exceeds INT64_MAX as `uint64_t` and becomes negative in `OriginInfo`, so the missing limit may come back; read, not tested.) A web page can't do it alone: `paddingSize` isn't visible to scripts, and file sizes in OPFS end at 2^53. Persisted origins, extensions and origins with an open tab aren't evicted.
- **Upstream**: same code in origin/main (249bbe33a9a0). Not in known.md, the notes or the earlier reports.
- **A third path** (read by the main session, after a review): `OnAsyncCopyComplete` checks and counts the padding only if the response is opaque and has a body. `db::CachePut` (`dom/cache/DBSchema.cpp`, from line 2054) stores the child's number for any response, behind diagnostic assertions only, and deleting the entry subtracts it. So a response of another type, or one without a body, lowers the counters without ever having raised them.
- **Minimal fix**: three checks. First, for the third path: in `CachePutAllAction`, set the padding of a response that isn't opaque to `UNKNOWN_PADDING_SIZE`, and that of an opaque one without a body to 0. Second, the sums where the counters are: in `CanonicalQuotaObject::IncreaseSize`, `if (aDelta > INT64_MAX - mSize) return false;`, and in `OriginInfo::LockedUpdateUsages` and `LockedUpdateUsagesForEviction`, first `if (aDelta > quotaManager->mTemporaryStorageLimit) return Some(false);` (`return false;`), after which no sum can overflow. Third, in `CachePutAllAction`, refuse a padding above what `BodyGeneratePadding` can give (`kMaxRandomNumber` + `kRoundUpNumber`), or take the number from the database if the entry is a copy. `UpdateDirectoryPaddingFile` (`dom/cache/FileUtils.cpp`) has a typo of the same kind: `if (INT64_MAX - currentPaddingSize < aDecreaseSize)` guards `currentPaddingSize += aIncreaseSize;`.

### 2. A web page can crash the parent process: an OPFS data manager whose open failed is handed out as if it were open [WEB]

- **Rating**: CONFIRMED, reproduced twice in `ff` (optimized), once with default prefs and nothing but page script; every link read.
- **Severity guess**: low. Null dereference in the parent (`mDatabaseManager` is a null `unique_ptr`, the virtual call reads address 0), so denial of service of the whole browser, no memory corruption. All platforms, no user interaction; not in private windows, because `dom.fs.privateBrowsing.enabled` is false.
- **Original fix**: bug 2036936, ab92ccadd3e3 "mRegCount race": the registration count of `FileSystemDataManager` was changed on two threads. That fix is right; this is another hole in the same life cycle (state, registrations, close).
- **Variant**: `dom/fs/parent/datamodel/FileSystemDataManager.cpp`.
  - `BeginOpen()`, last `->Then`, line 862: `if (value.IsReject()) { self->mState = State::Initial; self->mOpenPromiseHolder.RejectIfExists(...)`.
  - The manager is still in `gDataManagers` then. It only leaves after the runnables of the rejected promise have run and dropped their `Registered<>` (`Unregister()` -> `IsInactive()` -> `BeginClose()`), which takes at least one more round trip through PBackground's event queue, more with several waiters.
  - `GetOrCreateFileSystemDataManager()` (line 199) tests `IsOpening()` and `IsClosing()` only; anything else, also `State::Initial`, falls through to `return CreatePromise::CreateAndResolve(Registered<FileSystemDataManager>(std::move(dataManager)), __func__);`.
  - `CreateFileSystemManagerParent()` then binds a `FileSystemManagerParent` to it and calls `RegisterActor()`. The only checks there are `MOZ_ASSERT(mState == State::Open)` and `MOZ_ASSERT(mDirectoryLockHandle)`, both debug only. (If the open failed before the directory lock was granted, `mDirectoryLockHandle->Invalidated()` is a second null dereference.)
  - The child's next request, for example `RecvGetFileHandle`, calls `mDataManager->MutableDatabaseManagerPtr()->GetOrCreateFile(...)` on null.
- **Input to effect**: the page makes opens of its OPFS database fail, and calls `navigator.storage.getDirectory()` from many workers at spread times. Making the open fail needs no luck: the page fills its own quota first. Opaque responses in the Cache API are charged with random padding, so 10 GiB of quota are used up in about 40 s with very little on disk, and ordinary small responses fill the last kilobytes. The first page of `metadata.sqlite` then doesn't fit any more.
- **Reproduce** (ports 30660 and 30661):
  - default prefs: `cd /home/at/tmp/secaudit6/work/storage-files/t; timeout 110 python3 t2.py ff 0 95 fill.html`. After about 60 s: `filled 18294,NS_ERROR_FILE_NO_DEVICE_SPACE,...:3005`, then `rc -11`.
  - faster, with a tiny `dom.quotaManager.temporaryStorage.fixedLimit`: `timeout 58 python3 t2.py ff 1 40`.
  - The core dumps of both show the thread `StreamTrans #N` of the parent in `RecvGetFileHandle` <- `PFileSystemManagerParent::OnMessageReceived` <- `DispatchAsyncMessage`.
- **Tried to refute**: with workers that all retry in lockstep there is no crash (nobody arrives between the failure and the close), with a quota that suffices there is none either, so it is the failed open and the timing. One run of `ffdbg` with the tiny limit didn't hit the window within 44 s. `Registered<>` keeps the object alive, so I see no use after free: `BeginClose()` runs once, when the last registration or actor is gone.
- **Upstream**: same code in origin/main (249bbe33a9a0), since bug 1786465 (5208ab18d674, 2022). Not in known.md, the notes or the earlier reports. Upstream also counts the WAL of `metadata.sqlite` (the fork doesn't since f6622a0f5348), so the open fails there at least as easily.
- **Minimal fix**: in `GetOrCreateFileSystemDataManager()`, before the last return of the first block, reject when the manager isn't open, as the callers that waited for the open are rejected:

  ```cpp
  if (!dataManager->IsOpen()) {
    // The open has failed and the manager is about to close itself.
    return CreatePromise::CreateAndReject(NS_ERROR_FAILURE, __func__);
  }
  ```

  Keeping the error of the failed open in a member gives the page the right exception (`QuotaExceededError`). A new state `Failed` instead of `Initial` would make it readable. Turning the two `MOZ_ASSERT` of `RegisterActor()` into release assertions isn't a fix.


## Weak leads

Read only, unless a line says otherwise. None of these is a finding.

1. `GetAllOptionsFromQueryOrOptions` (dom/indexedDB/IDBGetAllOptions.cpp) runs getters of the page after the `IsActive()` check of `getAll()`. Tested with `t1.py getall.html`: after `getAll({get count() { tx.commit(); return 1; }})` the transaction completes, and the request gets neither "success" nor "error". No effect on security found. [WEB]
2. IndexedDB, 2014858: the error path of `HandlePreprocessInternal` can lead to two `SendContinue`, for which the parent would kill the own content process. [WEB]
3. `OpenDatabaseOp::SendUpgradeNeeded` moves `mVersionChangeTransaction` out before steps that can fail, while a raw pointer stays in `Database::mTransactions`. Only after an OOM or with a dead actor.
4. LocalStorage NG: in `Datastore::AttemptToUpdateUsage`/`UpdateUsage` (dom/localstorage/ActorsParent.cpp) an `aMinSize` of INT64_MAX plus the preincrement wraps to a negative number, so the 5 MB limit of the own origin is gone; `Snapshot::Checkpoint` doesn't compare `mUsage` with `mPeakUsage`. No effect on the counters that the sites share. [CP]
5. IndexedDB: `GetMetadataForObjectStoreId` doesn't check that the object store is in the scope of the transaction. Own origin only. [CP]
6. `FileReaderSync::ReadAsArrayBuffer` (dom/file/FileReaderSync.cpp) returns null without an exception for a blob of 4 GiB or more (`aRv.Failed() || !blobSize.isValid()`). Reproduced with `t1.py frs.html`: null dereference in the page's own content process. Also upstream. Fix: throw. [WEB]
7. `RemoteLazyInputStream::CloneWithRange` without an actor seems to apply `mStart` twice. Wrong data at most; not verified.
8. `RemoveCookiesWithOriginAttributes` and `RemoveCookiesFromExactHost` notify observers while they hold a raw `CookieEntry*`. No observer that changes cookies found.
9. RLBox on 32-bit: `impl_get_unsandboxed_pointer` checks only the first byte of an object, so a 4-byte write can go 3 bytes past the end of the sandbox heap. Needs a compromised sandbox.
10. `SlicedInputStream::Clone()` (fork, 10c31a0d3c7e) takes `curPos` from `Tell()` of the clone without a bound. Behind `mStart + mLength`, `Read()` would underflow `aCount`. No stream found that does this; a clamp would be cheap.
11. `QuotaObject::Serialize` ignores a failing `parentEndpoint.Bind(actor)`, after which `FileSystemStreamCallbacks::mRemoteQuotaObjectParent` would dangle. Only while IPC shuts down.
12. `nsBufferedStream::Seek` truncates `absPos - mBufferStartOffset` to `uint32_t`, and `nsStorageInputStream::Seek` truncates its position in the same way: wrong data after a seek of more than 4 GiB, no memory error.
13. DOM Cache: `Manager::BaseAction::CompleteOnInitiatingThread` skips `Complete()` if the listener is gone. Then `CacheDeleteAction` and `StorageDeleteAction` don't release the body files, their padding or the orphaned cache until the next start. Usage too high, nothing more.
14. DOM Cache: `QuotaInitRunnable::Run` returns from STATE_CREATE_QUOTA_MANAGER without completing if `principalMetadata` fails, so the context would hang. No way found to reach it.
15. `DeallocPCacheStreamControlParent` does `delete aActor` on an actor with a reference count. Dead code.
16. `nsStorageStream::Write` doesn't check `mWriteInProgress`. A write after `Close()`, which has shrunk the last segment, appends a new segment behind the short one, and a reader then reads past the end of the short one. Only privileged code has the stream, and none of its users (listed by text search) was seen to write after `Close()`. [PA]
17. SQL: `promiseKeywordsCache` (toolkit/components/places/PlacesUtils.sys.mjs) and four queries in PlacesSyncUtils.sys.mjs quote with `JSON.stringify`, and SQLite doesn't know `\"`. GUIDs can't contain a quote. A keyword can, but it gets there only if its URL in `moz_places` is invalid, and the statement can only delete other keywords. Bound parameters would be simpler.

## Every bug of the group

"Complete" means that I read the diff, the code around it and the siblings that the brief names, unless the line says less.

| Bug | What it was | Verdict |
|---|---|---|
| 2022722 | IndexedDB: serial numbers of LoggingInfo from the child | complete, no variants found |
| 2014858 (2 parts) | IndexedDB: requests deferred while the transaction is inactive | incomplete, but the gaps are known from the third and fourth audit; weak leads 1-3 |
| 2025940 | quota: origin evicts itself under pressure | fix is right; variant: see 1 (the counters that it relies on) |
| 2025412 | OPFS: dangling metadata pointer in the move callback | complete, no variants found |
| 2036936 | OPFS: race on `mRegCount` | fix is right; variant: see 2 (same state machine) |
| 2027255 | MutableBlobStorage: reference to the actor | complete, no variants found |
| 2036571 | MutableBlobStorage: length of WriteRunnable | complete, no variants found |
| 2031028 (2 commits) | RemoteLazyInputStreamStorage: streams that can't be cloned | complete, no variants found; weak leads 7 and 10 |
| 1784128 | nsFileStreams: counts above 2 GiB | complete, no variants found (other callers of PR_Read and PR_Write looked at) |
| 1860195 | ChannelEventQueue/HttpChannelChild: string released twice | complete, no variants found |
| 2010738 | PlacesPreviews: SQL built from strings | complete; other interpolated SQL looked at by text search only: weak lead 17 |
| 2016375 | Snappy chunk sizes (test; the fix is 7f3472ccfe11) | complete, no variants found |
| 2016498 | `Span::Subspan` overflow (test; the fix is 4f587d556153) | complete; callers of `Subspan` with sizes from outside looked at, `From`/`To`/`FromTo` only in the storage directories |
| 2022369 | cookies: use-after-free in RemoveOldestCookies (test; the fix is bfd859794be2) | complete, no variants found; weak lead 8 |
| 2027312 | RLBox: unchecked tainted pointers in hunspell | complete on 64-bit; weak lead 9. The glue of OTS, expat, graphite, ogg and soundtouch wasn't examined |
| 2028005 (2 commits) | `likeCompare`; profile path that content controls in PBackgroundStorage | complete, no variants found |
| 2032427 | CRX header in nsZipHandle | complete, no variants found |
| 2032604 | NUL in names of jar entries | complete, no variants found |
| 2033854 | InputStreamReader: out parameter not set on failure | complete, no variants found |
| 2035963, 2039238 | `MOZ_EMPTY_BASES` | not security: on Windows an empty base gets a byte of its own inside the object, so only the size changes and UBSan gives a false alarm (read only the diffs) |
| 2037801 | geckodriver: extraction of a profile | complete, no variants found |

## Not read

- IndexedDB in the parent: cursor operations, file actors and maintenance only in part. DOM Cache: DBSchema, DBAction and the child side not read. SimpleDB: not read again (earlier audits did).
- The RLBox glue of OTS/woff2, expat, graphite, ogg and soundtouch. LZ4 in startupcache, and the content decoders in netwerk/streamconv (the callers in dom/compression and IOUtils are read and right).
- Callers of `Span::From`/`To`/`FromTo` outside storage.
- Finding 1: the second path (`RemoteQuotaObjectParent::RecvMaybeUpdateSize`) and the state after a restart are read, not reproduced. Finding 2: the debug browser didn't hit the window, so there is no assertion message, only the core dumps of the optimized browser.

## Fork commits read and found right

34fb3da392b3, 5cf124bd8836, 0efa5dc8916d, eb4243060198, ad3a18de2f83, f36b8271d34f, b8b39f615dbe, dfb8977f53e6, 100823cd63d8, b95e4d1a397a, 8dfa047e6027, e026aef79469, 0271baa70735, 10c31a0d3c7e (but weak lead 10), 53b0009cdcb9, 6a07da1ec3dd, 756ef0de8951, 17a5071c5a1b, f6622a0f5348, 93265659e609, 1d3dc2e9858d, aef3ef353aa8, 02f2b9432a91, 1e65e29a2622, 7a8e543aadc0, 9ad15c58bcdc, 23fa3d4f3a1f, 291fb426d5eb, 0daba0375ca6, 88fde9bc9a6d, 89f958fd9007, bd7f621a5b00, cfc645c19501, 20627c74758c, 75acec567dfd, 287f11dfef52, a69fd096e8c8, b1457713cc69, 28c9ed522c33, e241cbf962d5, 429123af711f, 0fce384cbfdd, ce7f9add4bcd, 38d43f5d4be6, 575ca84f472c, e549dc5b3b71, 0ad781d7a709, ba8011a1b39f, 811bb17ae00a, 3645bfe902f3, 5d8fd2fb8f05, ec2116be5932, 813c44be1473, e41707afe1f4, f32e9db2be88; only the first part of the diff: e4b0a0249908, f4124ef6d06b.
