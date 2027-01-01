# storage-files (audit 7; 32 commits, 28 bugs)

Lines are those of /home/at/tmp/secaudit7-src (b7849d4f0b61). Later commits on origin/main were looked up for every bug: only re-landings after backouts and added tests, so no follow-up fix is missing.

Almost all of this is reading. The only test that I ran is a differential test of the URL setters (see 2027976 below), in the optimized Linux browser `ff`. I ran nothing with assertions or ASan: `ffasan` and `ffdbg-new` didn't exist when I last looked (2027-01-01 13:05).

## Findings

None. No incomplete fix and no variant that I could trace to memory corruption, a sandbox escape or a leak across origins. What is left are the weak leads below; 3b and 4 are parent crashes that a compromised content process can cause at will or in one configuration.

## Weak leads

1. [CP] LocalStorage NG, sibling of 2022478 (a message in the wrong state), `dom/localstorage/ActorsParent.cpp`: `Snapshot::CheckpointAndNotify` doesn't check `mFinishReceived`, `Database::RecvAllowToClose` doesn't check `mSnapshot`, and `Database::RegisterSnapshot` accepts a second snapshot (each only has a `MOZ_ASSERT`, or nothing). Traced: a null dereference in the parent (`Database::mDatastore`, `Datastore::mConnection`) or writes of the own origin that aren't counted. No dangling pointer: `Snapshot` keeps the `Datastore` alive, and `mFlushTimer` dies with the connection. Fix: the same `NS_WARN_IF(...) return IPC_FAIL` as in `RecvFinish`.
2. [CP] IndexedDB: streams of blobs that never end can occupy the 20 connection threads that all sites share (denial of service).
3. [CP] Entries API, near 2022276: (a) a symlink inside a granted directory is followed if the child names it, though listings skip symlinks; (b) `GetDirectoryListingTaskParent::IOWork` has `MOZ_CRASH("Unrecognized filter")` on a string that the child supplies, so one message ends the parent. Fix for b: return `NS_ERROR_DOM_SECURITY_ERR`.
4. [CP] `widget/ClipboardContentAnalysisParent.cpp` `GetClipboardImpl`, near 2027754: with `aCheckAllContent` and an empty list of types, the loop that would reject an unsupported clipboard type doesn't run; afterwards `mCaches[kFindClipboard]`, null on Linux and Windows, is dereferenced. Only where content analysis is active (enterprise). Null dereference.
5. `widget/nsBaseClipboard.cpp` `ClipboardDataSnapshot::GetDataSync`: the loop uses `mClipboard->` after native reads that can spin the event loop; a nested `GetValid` can set `mClipboard` to null. Null dereference.
6. [CP] `dom/file/StreamBlobImpl.cpp` `EnsureCloneableStream`: `segmentSize = aLength + 1`, with `aLength` from the child's `IPCBlob.size`. A small claimed size with a large stream gives one allocation per few bytes in the parent (memory use many times the data). UINT64_MAX wraps to 0, which only gives an empty blob (`nsStreamCopierOB::DoCopy` copies 0 bytes and the copy ends). Fix: a lower bound such as 4096.
7. Hardening: data that a page controls goes to the general JS arena instead of the one for ArrayBuffer contents: `FileReader::ReadFileContent` (`js_pod_malloc`; `FileReaderSync` does it right), and `JS_malloc` in dom/streams/UnderlyingSourceCallbackHelpers.cpp, dom/encoding/TextEncoderStream.cpp, dom/indexedDB/Key.cpp, dom/webtransport/api/WebTransport.cpp. Upstream too.
8. DOM Cache: I didn't verify that `Manager` is always `Closing` when `Context` is canceled after a failed `OnQuotaInit`; if not, a promise never settles.

Not security, but bugs:

9. `nsStandardURL::SetFilePath` keeps `filepath = str.get()` from before `str.BeginWriting()`. If `str` shares its buffer with the argument, the backslashes are replaced in a copy that nobody reads. Reproduced: `u.pathname = "\\a\\bbb..."` on an http URL gives `/a/bbb` for a short string and `/%5Ca%5Cbbb` for one of 65 characters. Same order upstream since bug 1873955. The old buffer stays alive through the argument, and `%5C` is no separator, so nothing worse follows. Fix: take the pointer after the loop.
10. `RemoteLazyInputStream::CloneWithRange` without an actor (after reading began) applies `mStart` a second time to the stream that is already sliced: wrong data, never outside the slice.
11. `nsZipFind::FindNext` logs a name without a terminator with `%s` when the nsZipArchive log is on.

## Every bug in the group

"Complete" means: the fix is in the tree, covers its own case, and I found no variant.

| Bug | What | Result | Depth |
| --- | --- | --- | --- |
| 1164141 | test for a truncated inner JAR (nsZipArchive) | complete, no variants found | offsets in nsZipArchive, nsJARInputStream |
| 2014581, 2023090 | Key.cpp iterator past the end; tests | complete, no variants found | all of Key.cpp, Key.h |
| 2014597 | transaction inactive while cloning | complete, no variants found | diff + callers |
| 2019004 | OPFS access handle closed twice | complete, no variants found (known: 6M2) | both channels, data manager |
| 2020817 (4 parts) | strings without a terminator | complete, no variants found | commit text and file list only, plus my own search for `.BeginReading()`/`.Data()` passed to C string functions |
| 2021894 | DatabaseFile of another database | complete, no variants found | `VerifyRequestParams`, all uses of `DatabaseFile` |
| 2021904 | RemoteLazyInputStream sizes, SlicedInputStream | complete; weak leads 6, 10 | both files and the blob actors, read completely |
| 2021922, 2022567, 2027976 | nsStandardURL segments from a child or a stream | complete, no variants found | `Deserialize`, `ReadPrivate`, parser, `BuildNormalizedSpec`, all setters, `net_CoalesceDirs`; test below |
| 2022090 | ObjectStoreAddOrPut goes on after a failure | complete, no variants found | the operation's state machine and its siblings |
| 2022276 | FileSystemSecurity path checks | complete for the text checks; weak lead 3 | read; Windows rules by reading only |
| 2022478 | LocalStorage request state machine | complete; weak lead 1 | all `Recv*` of PBackgroundLS* |
| 2023950 | AF_LOCAL paths without NUL | complete, no variants found | diff + callers |
| 2023965 | nsSyncStreamListener::Available | complete; the trigger needs privileged JS | diff + all `ReadSegments(fn, this, ...)` |
| 2024220 | databases() order | complete, no variants found | also DOM Cache queries, OPFS listings, the table of names |
| 2024253 | nsDownloader | complete, as 2023965 | as 2023965 |
| 2024429 | raw metadata in OPFS callbacks | complete, no variants found | diff + callbacks of the child |
| 2024440 | SharedArrayBuffer as a key | complete, no variants found | all `[AllowShared]` users outside canvas and WebGPU; byte streams |
| 2025349 | DOM Cache StreamList | complete; weak lead 8 | StreamList, Manager, Context, actors |
| 2025401 | IndexedDB savepoints and file references | complete, no variants found | `UpdateRefcountFunction`, `FileInfo` |
| 2025415 | cached Blob wrapper in a clone | complete; the fork's f36b8271d34f is right too | read |
| 2025420 | RefMessageBodyService | complete, no variants found | also BroadcastChannel, MessagePort, other static raw pointers in dom, netwerk, storage, ipc |
| 2025942 | log buffer off by one | complete, no variants found | diff + function |
| 2026284 | mozStorage RemoveFunction | complete, no variants found | create, remove, enumerate; PBackgroundSDB and PBackgroundStorage |
| 2027265 | nsJARURI without a terminator | complete, no variants found | read |
| 2027300 | nsTransferable cache file | complete, no variants found | nsTransferable; macOS and Windows callers only searched |
| 2027754 | re-entrant clipboard callbacks | complete; weak leads 4, 5 | nsBaseClipboard, both request actors, GTK; macOS and Windows only searched |
| 2028005 (2 parts) | likeCompare | complete, no variants found | all SQL functions in storage/ |
| 2028731 | FileReader size | complete; weak lead 7 | FileReader, FileReaderSync |
| 2029767 | cloned nsPipeInputStream | complete, no variants found | all of nsPipe3.cpp |

## Test of the URL setters

`nice -n 10 timeout 115 python3 -I /home/at/tmp/secaudit7/work/storage-files/t-url-setters.py SEED` applies random setters and compares every getter with a fresh parse of the resulting string. In three batches, about 127,000 calls through `nsIURIMutator` and 525,000 through the `URL` object that pages have: `SanityCheck` never failed (nor in an earlier run of the first kind alone). Through the `URL` object, http, https, ws, wss and file URLs never differed. The differences were in chrome:, resource: and moz-extension: (`;` in a host; `%2e` and `%2f`, which their `NewURI` decodes) and in unknown schemes with a path that begins with `//`. I followed the `%2f` one: `SubstitutingProtocolHandler::ResolveURI` refuses escaped `..` segments and backslashes, and pages hand URLs over as strings, so it leads nowhere.

## Not examined

- macOS and Windows clipboard code, nsDataObj: only searched (earlier audits read them).
- 2020817: I didn't review its 485 changed lines one by one.
- Shared buffers in WebGL and WebGPU: left to the group gfx-canvas-webgl.
- Nothing was run against IndexedDB, LocalStorage, DOM Cache, OPFS or the clipboard.
