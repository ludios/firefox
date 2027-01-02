# dom

Copy: `~/tmp/ffperf-wk/s6-dom`, branch `sec`, 14 commits on 1bb77efa6c1d. Until 06:31 the hashes changed by two rebases that folded test corrections in; the files are the same as in `s6-all`.

- 6H1 fixed (906aa8394e61): tests browser_persist_existing_folder.js and the content analysis test
- 7M2 fixed (d746e1694781), no test possible
- 6H2 fixed (7d416bf50a47): test browser_print_text_security.js
- new bug next to 6H2: hidden text beside visible text was shown in clear; fixed (706dd89553fc), WPT webkit-text-security-adjacent-text.tentative.html
- 6H4, ordinary bug (unreadable same-origin sheet): fixed (966d9c6e6e43), WPT stylesheet-same-origin-imported-by-cross-origin.html
- 6H4, principal of sheets that join a load: fixed (86bb230212d1), WPT stylesheet-same-url-base-url.html, xpcshell test_ext_contentscript_stylesheet_rules.js
- 6H5 fixed (fa4d134d476f), WPT nonce-hiding/nonces-from-inert-documents.html
- 7L1 fixed (a39ade3c32f3), reftest xul/text-crop-003.xhtml
- 7M3 fixed (250c82eeb0ac); Windows, neither built nor tested
- 6B2 fixed (9b0cfb6b4708); Windows, neither built nor tested (the merging code passed with a mock of the Windows API under ASan); gtest TestWinDND.ZoneIdentifiersOfSeveralLinks not run
- slot.assign() fixed (0ace11bb491d), WPT imperative-slot-api.html. Left: in a *named* shadow root, an assign() with the nodes that are slotted by name isn't remembered; matters only if the slot is moved into a manual shadow root later
- printing: aborted jobs no longer sent: fixed (fb074f42b7d7), gtest DeviceContextSpec.AbortDocument. Left: the watchdog of nsPagePrintTimer still prints what was done
- nsCUPSShim fixed (6048fb283f5d); libcups 2.4.19 and 2.4.20 have all functions
- new bug next to 6H1: a full disk at the last write of a file was ignored; fixed for complete pages (76ad5174fa99), test browser_persist_full_disk.js. Left: single files (Save Image As)

## Tests

- Without the fixes (objects of s5-all, source of s6-dom; `s6-dom-wpt-unfixed.log`, `s6-dom-ref-unfixed.log`): all 5 new or changed WPTs fail, and text-crop-003.xhtml fails.
- Build with the fixes: exit 0 (04:41). printing/tests: 0 unexpected. WPT compat, css/cssom, css/css-cascade, resource-timing, CSP nonce-hiding/script-src/style-src, imperative slots, the-link-element: 1 unexpected, resource-timing/initiator-type/video.html (to compare with s5-all). webbrowserpersist browser tests and the other save tests: all good except browser_save_filenames.js (same 25 failures as s5-all) and the new browser_persist_existing_folder.js (hung because everything came from the cache; test corrected, not rerun yet).
- Reproducers that no longer work: save_dataloss, print_masked, sheet_ext, sheet_coalesce, nonce_adopt (sixth audit), mc.py (seventh), my own sec_run.py and crop.py.
- New bug found: a full disk at the last write of a file (<= 32 KiB) was ignored, page reported as saved; fixed in the last commit for complete pages. Left: single files (Save Image As): the download counts as finished at OnStopRequest, before the file is closed.
- video.html fails on s5-all, too. 3rd build (05:40, exit 0): dom/webbrowserpersist/test/browser all pass, also browser_persist_existing_folder.js and browser_persist_full_disk.js; browser/components/downloads 3 known headless failures. With the unfixed browser as --appname, browser_persist_existing_folder (4 of 5 tasks), browser_persist_full_disk and browser_print_text_security fail.
- The folder test showed that a failed resource still let the persist go on and rewrite NAME.html, which was then deleted: now Cancel() in OnStopRequest (fixup of the first commit).
- Plain: layout/generic/test, dom/html/test/forms, dom/security/test/{csp,sri}, 7 of layout/style/test and dom/base/test: 0 unexpected. Chrome (webbrowserpersist, layout/style, layout/base, layout/xul/test): only test_printpreview.xhtml (runTest41) and test_bug987230.xhtml fail, on s5-all too.
- xpcshell downloads/test/unit: 0 unexpected with the Linux launcher tests skipped (they fail on s5-all, too, and end the files early). test_ext_contentscript_stylesheet_rules.js passes, fails with the unfixed browser.
- Reftests xul, printing, multicol, text, forms, text-transform: 16 failures, all in text (fonts), the same 16 on s5-all; text-crop-003 passes.
- browser_save_page_complete_content_analysis.js runs only on Windows by its manifest; with the run-if removed temporarily it passes on Linux, too, including the new task.
- Full disk (NAME.html as a symlink to /dev/full, save_full.py): unfixed: reported as saved, the user's files gone; now: NS_ERROR_FILE_NO_DEVICE_SPACE, the user's files are there, what was saved is gone.
- Crashtests layout/{xul,style,generic}: 1215 load, 0 unexpected. gtests DeviceContextSpec.*, *Print*, *CUPS*, *Buffered*: 55 tests, 0 failures. DeviceContextSpec.AbortDocument can't compile without the fix (it overrides the new method).
