# Fixes by `sw` (copy `~/tmp/ffperf-wk/s6-sw`, branch `sec`, 10 commits on 3b41efbb3730)

"Unfixed" below is `s5-all`, `~/tmp/secaudit7/ff`, or `s6-sw-old` on aclank: my tests with the old C++ files.

| Finding | Commit | What | Fails without the fix |
|---|---|---|---|
| 6G1 | 83b36e374f26 | `ShouldPrepareForIntercept`: a worker script goes to a service worker only if the URL is same-origin with the loading principal | browser_test_child_requests.js (4 checks read "secret"), ctl.py |
| new | 4b34650f912e | `DispatchFetchEvent`: a request with a controller but no client crashed the parent | no test: a script can't set the controller |
| 7E1 | c428ee170f12 | `Register` uses the parsed URLs; `ServiceWorkerRegistrationDataIsValid` refuses line breaks in any field, for the writer and the reader | browser_register_line_breaks.js, gtest, t-sw.py |
| 6M1 | 1087ddd35b7b | `IncreaseSize`, `LockedUpdateUsages`, padding size of the cache `Manager` | gtest, cp_pad.py |
| 6M2 | fa1ec2fa6b30 | wait for the close of a manager that failed to open | gtest, t2.py (the old one crashed in `RecvGetFileHandle`) |
| 6E3 | b311a24d6e32 | vendored crates return errors | test_invalid_input.html; mls-peer.py, mls-export.py (a build that still had the old crates crashed in them) |
| 6E4 | 4f07aa2047eb | storage key as for IndexedDB, needs storage access | browser_partition.js, mls-partition.py |
| 7D1 | e8d50f6664cd | strong reference on the stack | test_messageChannel_worker_collected.html, run.py |
| 6H3 | 529bf7fa4c42 | only an open port lowers the count | browser_webserial_sharing_icon.js, serial_indicator.py |
| FileReaderSync | a0a6684ac29f | NotReadableError | test_fileReaderSync_huge_blob.html, frs.html |

Notes:

- **Incremental builds don't notice changes to vendored crates** (6E3): make looks only at path dependencies, and Cargo takes vendored crates as unchanged. In an existing objdir, remove `x86_64-unknown-linux-gnu/release/libgkrust.a` and `.fingerprint/mls-{platform-api,rs-crypto-nss}-*` there, or clobber. Checked: then Cargo compiles both crates.
- 6G1: what was readable is less than the finding says: worker scripts need a JavaScript type (`EnsureMIMEOfScript`), so not HTML pages. NeckoParent.cpp is unchanged: without an interception, `ChildMayReadResponse` checks such loads with CORS.
- 6M1: existing databases are read as before.
- 6E3, left: `RecvCreateMLSTransaction` checks neither the pref nor private browsing, so a compromised process reaches MLS although pages need a token.
- 6E4: stored keys of top-level pages stay valid; frames in other sites start anew.
- 6H3, left: the late teardown of a tab's previous page in another process could lower the count of the new page (small window).

## Tests on the fixed build (s6-sw)

- gtests (service worker registrar, quota, OPFS, cache, MessagePort): all pass.
- plain mochitests of dom/{serviceworkers,workers,webserial,indexedDB,cache,quota,fs,file,messagechannel,mls,worklet,broadcastchannel,push} and dom/security/test/general, chrome mochitests, xpcshell (also cleardata, extensions with workers): no unexpected result.
- browser-chrome of the same directories, plus antitracking tests for workers and containers: only failures that s5-all has too (browser_switchTab_across_user_context.js, browser_usercontextid_tabdrop.js).
- Fission off, dom/{serviceworkers,workers,messagechannel,mls,webserial}: only browser_intercepted_channel_process_swap.js and browser_serviceworker_fetch_new_process.js fail, as on s5-all.
- WPT service-workers, workers, worklets, fs, storage, webmessaging, serial: 14 unexpected results, the same as on s5-all.
- 5 dom/notification tests fail or time out on both builds.
