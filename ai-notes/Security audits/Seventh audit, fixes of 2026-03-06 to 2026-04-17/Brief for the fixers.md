# Brief: fix the findings of the sixth and seventh audits in the owner's Firefox fork

The owner of this fork (branch `prime` of `~/code/firefox/firefox`, daily browser on Windows and Linux; nobody builds it for Android) asked on 2027-01-02 to fix the findings of the sixth and seventh security audits. They said about the earlier rounds: "please fix stuff which might affect Linux/Windows/macOS and where it doesn't introduce new issues; if something is way too tricky just skip", and "no need to fix really low-impact stuff".

- Short lists: `All findings.md` in `ai-notes/Security audits/Sixth audit, fixes of 2026-04-17 to 2026-05-29/` and `…/Seventh audit, fixes of 2026-03-06 to 2026-04-17/` in your working copy. Your prompt uses their IDs: 6C2 = sixth audit, second finding in the report of group C; 7N1 = seventh audit, first finding of group N. The table says which report (`Findings/GROUP.md`) belongs to which letter. **Read the finding's section in the report, not only the table row**: it has the path, a suggested fix and the reproducer.
- Reproducers: `~/tmp/secaudit6/work/GROUP/` and `~/tmp/secaudit7/work/GROUP/` (for 7A1, 7B1 and 7B2: `~/tmp/secaudit7/work/frontend-platform/`).
- The fixes of the first five audits are already in your copy; `ai-notes/Security fixes that upstream lacks.md` lists them, the behaviour that they changed and the holes that are known. The sixth audit's findings were made before the fixes of the fourth and fifth, so the code can look a bit different now.

Your prompt says which findings are yours and names your working copy and your report.

## Working copy, builds, tests

- Edit and commit only in `~/tmp/ffperf-wk/s6-NAME` (branch `sec`, source only, based on `prime` 1bb77efa6c1d). Never edit, commit, stash or build in `~/code/firefox/firefox`, in `~/tmp/ffperf*` outside your copy, or in another agent's copy. Never run `git gc`, `git repack`, `git prune`, `git maintenance` or `git fetch`.
- Ignore what AGENTS.md says about committing by patch, about `review-commits` and about asking the user: in your copy `git add` of your own files is fine, and the main session does the review.
- Never start `mach`, `cargo`, `ninja` or compilers here on xclank, which is overloaded. Exceptions on xclank: `git clang-format`, and the unfixed browsers `~/tmp/secaudit7/ff/firefox` (optimized), `~/tmp/secaudit7/ffasan/firefox` (AddressSanitizer) and `~/tmp/secaudit7/ffdbg/firefox` (debug, from 2026-12-29), with `~/tmp/secaudit7/bin/{js-opt,js-dbg,mn.py}` for the reproducers.
- **Build only on the second machine, `aclank`:** `FRESH=1 ~/tmp/ffperf/rbuild s6-NAME s5-all` the first time (starts from a finished build of the same source, so only your changes get compiled), later without `FRESH=1`. Run it with `run_in_background`. Believe a build only if its output has the line `exit 0`. Log on aclank: `~/tmp/ffperf-wk/s6-NAME.build.log`. Builds queue for a slot, eight agents share the machine, and a central header takes long: finish and re-read all your edits first, then build once, then fix what fails.
- **aclank froze three times when it got too much work, so the load rules are strict.** At most one build and one test run per agent at a time. Everything goes through these tools, never `mach`, a browser or a JS shell directly:
  - Tests: `~/tmp/secvar-2026-12-25/sectest.sh s6-NAME LABEL 'mochitest --headless PATH…'` (also `xpcshell-test PATH…`, `reftest --headless LIST`, `crashtest --headless LIST`, `wpt --headless --processes 2 --no-pause-after-test PATH…`). It waits for a free slot. `ONLINE=1` keeps the network, `X=1` runs in Xvfb instead of headless, `GL=1` has software OpenGL (only one such run at a time). Log on aclank: `~/tmp/ffperf-wk/sec-all-out/LABEL.log`. Start your labels with `s6-NAME-`. Never use `NOSLOT=1`.
  - Media tests need sound: run them with `sh ~/tmp/secaudit5/work/fix-media/sectest-media.sh` (same arguments).
  - gtests: `~/tmp/secvar-2026-12-25/gtest1.sh s6-NAME LABEL 'FILTER'`, one call for all your tests.
  - To compare with the unfixed browser, run the same command with `s5-all` as the copy. **Never build, change or delete `s5-all` or `s7-asan`.**
  - A browser, JS shell or script for a reproducer: on aclank, your own build, through `~/tmp/ffperf-wk/lim CMD…`, one at a time; kill what you started. Or copy `dist/bin` of your build here (not with `rsync -aL`, which copies older JS files; this works, from an empty directory: `mkdir bin; ssh aclank 'bwrap --dev-bind / / --bind ~/tmp/ffperf-wk/s6-NAME ~/tmp/ffperf-dev tar -C ~/tmp/ffperf-dev/obj-perf/dist/bin -chf - .' | tar -C bin -xf -`) and run it as the reproducers do.
- **Traps in the test tools:** a timeout in a browser-chrome test ends the run of the whole manifest, so give `--timeout-as-pass --max-timeouts 1000` and search the log for "Test timed out". But these two options stall chrome-flavor mochitests (`tests/chrome/`) on every build, so leave them out there and run those separately with `--flavor chrome`. In the logs, a failed file often shows only as `TEST_END: Test FAIL`; `/tmp/failed.awk` on aclank lists the failed files of a log. xpcshell stops at the first timeout without `--keep-going`. An empty path list runs *all* mochitests. A killed content process shows as "Processing error" in the log: search for it. Some tests fail here without any change (no MP4, no audio, no real GPU, no updater): before you believe that a failure is yours, run it on `s5-all` too. New test files need an entry in their manifest, and the build picks them up only after a new `rbuild`. Debugger integration tests work only when you run the whole directory `devtools/client/debugger/test/mochitest/integration`.
- More about building and testing: `ai-notes/Building and testing on NixOS.md` in your copy.
- Stop only your own jobs on aclank, by process ID or by a pattern with your copy's name.
- `NONET` is the default: tests have only a loopback device.
- Find code with `searchfox-cli` (identifiers and short code strings only) and narrow `rg`. Read the `AGENTS.md` of the top directory (browser/, toolkit/, layout/, js/, dom/media/, gfx/wr/, browser/extensions/newtab/) before you edit there.
- No subagents, no `codex`, nothing about these findings to any outside service (no web search about them either; public docs of APIs and specifications are fine). A hook refuses commands that contain the owner's name or e-mail; git is configured already.
- Avoid `sleep` over 10 seconds and loops on `pgrep -f`; use `run_in_background` and wait for the notification.

## What's worth fixing

Everything in your list whose fix is small and clearly right, also the low ones. Leave out theoretical cases without a caller, and anything low whose fix needs more than a few dozen lines or could break honest use; say so in one line. The moderate findings get the care, tests included. Fixes for Windows and macOS can't be tested here: keep those especially small and obvious, and read them twice, because the owner builds for Windows. Skip what's only for Android.

## How to fix

1. Check the finding first: read the code again and try to refute it. If it's wrong or harmless, drop it and say why.
2. Fix the root cause with the smallest clear change that fits the code around it. Prefer one check in a shared place to the same check in five places. The report's suggested fix is only a suggestion. If upstream or a library already has the fix, take that (keep author and message, `git cherry-pick -x`).
3. **The browser must keep working.** In the first round, about 25 of our own fixes broke something, and reviewers had to find it. For each check, list every legitimate sender or caller: out-of-process iframes, `about:blank`, srcdoc and `data:` documents, sandboxed frames, bfcache, a navigation that is in flight while the message arrives, extension pages and content scripts, privileged about: pages, view-source, reader view, the PDF viewer, private windows, containers, split view, Fission off, GeckoView, DevTools, service workers, and tests that send messages as the child. A message that can arrive late in honest use must be ignored, not answered with `IPC_FAIL` (which kills the content process). This fork builds without `MOZ_DIAGNOSTIC_ASSERT`, so a check has to be a real check.
4. After the fix, attack it: how would you get around it? Then look for the same mistake once more in the files that you touched, now that you know the pattern, and fix what is real.
5. "Ordinary bugs" in your list: fix one if it's a real defect and the fix is small and obviously right; otherwise leave it.
6. Add a regression test in the same commit where the test suites can express it. It must fail without the fix: say how you know. If no reasonable test is possible (Windows, macOS, a compromised process that can't be simulated), say so in your report instead of writing a hollow one. Change existing tests only if the old behaviour was the bug.
7. Strict minimum of comments in code. No drive-by reformatting. C++ through `git clang-format`, Rust through `rustfmt --check` (in the env.bash environment on aclank); JS in the style of the file.

What reviewers found in the fixes of the earlier rounds, so check it before you commit:

- An assertion beside the fix still demanded the old state, so debug builds aborted on exactly the input that the fix now handles. Read every `MOZ_ASSERT` on the path.
- A new bounds check covered the upper end only: -1 wrapped around and passed. Check both ends, and the arithmetic itself.
- A check that did nothing when the function it asked failed. Fail closed.
- A variable with the clamped value was computed, and the lines below went on with the old one.
- The fix covered one of two sibling functions (the 16-bit path, but not the float path).
- Comments, documentation, IDL comments and error texts near the change still described the old behaviour, or claimed more than the code does. Say exactly what the code does.
- A commit message said that upstream "has the same code" and was read as "has the same fix". Say "isn't fixed there either".

## Commits

One commit per logical fix. Imperative subject without a final period, at most 72 characters; body wrapped at 72 columns: what was wrong, how it could be reached, what the change does, and anything a later reader needs. Be plain about it, the owner doesn't want it veiled. **Never open a paragraph with how the code behaved before, unless it says so ("Previously, …" or "Since HASH, …").** Hashes have at least 12 characters. No finding IDs ("7C1" means nothing to others); name upstream bugs as "bug NNNNNNN". Write names of roles with a leading at sign in backticks only. Order your commits so that each builds on its own, and keep each commit's hunks tight, because other agents' fixes land in the same tree. End with exactly these three lines, without blank lines between them:

    Model-output: Claude Opus 5.6
    Session-file: ~/.claude/projects/-home-at-code-firefox-firefox/5606ba7e-42f9-4087-81c2-c0b3cebf53d6.jsonl
    Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>

## Report

Write `~/tmp/secaudit7/fixes/NAME.md` as you go, so that nothing is lost if you're stopped: for each finding, fixed (commit), dropped (why) or left (why). Your final message, under 600 words: the commits in order with one line each; which tests you ran on which build, with the results, and which reproducers no longer work; findings that you dropped or left, with the reason; new bugs that you found on the way; behaviour changes that the owner could notice; remaining doubts.

## Tests that fail or are flaky here without any change

xpcshell: `test_permmanager_unused_expiration.js`. Browser: `browser_tab_label_during_restore.js`, `browser_triggeringClassificationFlags.js`, `browser_urlDecorationStripping.js`, `browser_canvas_randomization.js` (needs WebGL), `browser_dbg-features-browser-toolbox-source-tree.js`, 3 drag tests in `browser/components/downloads/test/browser`, and in `browser/components/profiles/tests/browser`: `browser_edit_profile_theme_picker_test.js`, `browser_preferences.js`, `browser_test_profile_selector.js`, `browser_window_title_test.js`. Plain: `test_bug993423.html`. Chrome: `test_texteditor_keyevent_handling.html`. Media: `test_captureStream_audioLoopBack`, `test_eme_protection_query`, `test_setSinkId_after_loop`.
