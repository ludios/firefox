# Brief: fix the findings of the fifth audit in the owner's Firefox fork

The owner of this fork (branch `prime` of `~/code/firefox/firefox`, daily browser on Windows and Linux; nobody builds it for Android) asked on 2026-12-31 to fix "everything that would be good to fix", and on 2027-01-01 to go on with the fifth audit. The findings are in `ai-notes/Security audits/Fifth audit, fixes of 2026-05-29 to 2026-07-10/` in your working copy: the short list is `All findings.md`, whose IDs your prompt uses (5C2 = the second finding in `Findings/network-storage.md`), the details are in `Findings/GROUP.md`. Reproducers: `~/tmp/secaudit5/work/GROUP/`. Your prompt says which findings are yours and names your working copy.

The fixes of the fourth audit are already in your copy (commits 93816e8f6fed..bf882804a214 and five follow-ups on top of 3aefadc90bbb); `ai-notes/Security fixes that upstream lacks.md` lists all fixes of the fork and the holes that are known. The findings were made before those, so the code can look a bit different now.

## Working copy, builds, tests

- Edit and commit only in `~/tmp/ffperf-wk/s5-NAME` (branch `sec`, source only, based on the tip that will be `prime`). Never edit, commit, stash or build in `~/code/firefox/firefox`, in `~/tmp/ffperf*` outside your copy, or in another agent's copy. Never run `git gc`, `git repack`, `git prune`, `git maintenance` or `git fetch`.
- Never start `mach`, `cargo`, `ninja` or compilers here on xclank. Exceptions on xclank: `git clang-format`, and the unfixed browsers `~/tmp/secaudit5/ff/firefox` (optimized) and `~/tmp/secaudit5/ffdbg/firefox` (debug; both from before the fixes of the fourth audit) with the reproducers.
- **Build only on the second machine, `aclank`:** `FRESH=1 ~/tmp/ffperf/rbuild s5-NAME s4-all` the first time (starts from a finished build of nearly the same source, so only your changes get compiled), later without `FRESH=1`. Run it with `run_in_background`. Believe a build only if its output has the line `exit 0`. Log on aclank: `~/tmp/ffperf-wk/s5-NAME.build.log`. Builds queue for a slot, seven agents share the machine, and a central header takes long: finish and re-read all your edits first, then build once, then fix what fails.
- **aclank froze twice when it got too much work, so the load rules are strict.** At most one build and one test run per agent at a time. Everything goes through these tools, never `mach`, a browser or a JS shell directly:
  - Tests: `~/tmp/secvar-2026-12-25/sectest.sh s5-NAME LABEL 'mochitest --headless PATH…'` (also `xpcshell-test PATH…`, `reftest --headless LIST`, `crashtest --headless LIST`, `wpt --headless --processes 2 --no-pause-after-test PATH…`). It waits for a free slot. `ONLINE=1` keeps the network, `X=1` runs in Xvfb instead of headless, `GL=1` has software OpenGL (only one such run at a time). Log on aclank: `~/tmp/ffperf-wk/sec-all-out/LABEL.log`. Start your labels with `s5-NAME-`. Never use `NOSLOT=1`.
  - gtests: `~/tmp/secvar-2026-12-25/gtest1.sh s5-NAME LABEL 'FILTER'`, one call for all your tests.
  - To compare with the unfixed browser, run the same command with `s4-all` as the copy. Never build, change or delete `s4-all` or `rb1231b`.
  - A browser or script for a reproducer: on aclank, your own build, through `~/tmp/ffperf-wk/lim CMD…`, one at a time; kill what you started. Or copy `dist/bin` of your build here (not with `rsync -aL`, which copies older JS files; this works, from an empty directory: `mkdir bin; ssh aclank 'bwrap --dev-bind / / --bind ~/tmp/ffperf-wk/s5-NAME ~/tmp/ffperf-dev tar -C ~/tmp/ffperf-dev/obj-perf/dist/bin -chf - .' | tar -C bin -xf -`) and run it as the reproducers do (`~/tmp/secaudit5/bin/mn.py`).
- **Traps in the test tools:** a timeout in a browser-chrome test ends the run of the whole manifest, so give `--timeout-as-pass --max-timeouts 1000` and search the log for "Test timed out". But these two options stall chrome-flavor mochitests (`tests/chrome/`) on every build, so leave them out there and run those separately with `--flavor chrome`. In the logs, a failed file often shows only as `TEST_END: Test FAIL`; `~/tmp/secvar-2026-12-25/failed.awk` lists the failed files of a log. xpcshell stops at the first timeout without `--keep-going`. An empty path list runs *all* mochitests. A killed content process shows as "Processing error" in the log: search for it. Some tests fail here without any change (no MP4, no audio, no real GPU, no updater): before you believe that a failure is yours, run it on `s4-all` too. New test files need an entry in their manifest, and the build picks them up only after a new `rbuild`.
- More about building and testing: `ai-notes/Building and testing on NixOS.md` in your copy.
- Stop only your own jobs on aclank, by process ID or by a pattern with your copy's name.
- `NONET` is the default: tests have only a loopback device.
- Find code with `searchfox-cli` (identifiers and short code strings only) and narrow `rg`. Read the `AGENTS.md` of the top directory (browser/, toolkit/, layout/, js/, dom/media/, gfx/wr/) before you edit there.
- No subagents, no `codex`, nothing about these findings to any outside service (no web search about them either; public docs of APIs and specifications are fine). A hook refuses commands that contain the owner's name or e-mail; git is configured already.
- Avoid `sleep` over 10 seconds and loops on `pgrep -f`; use `run_in_background` and wait for the notification.

## What's worth fixing

Everything in your list whose fix is small and clearly right, also the low ones. The owner said earlier: "no need to fix really low-impact stuff". So leave out weak leads without a known path, theoretical cases without a caller, and anything low whose fix needs more than a few dozen lines or could break honest use; say so in one line. The moderate findings get the care, tests included.

## How to fix

1. Check the finding first: read the code again and try to refute it. If it's wrong or harmless, drop it and say why.
2. Fix the root cause with the smallest clear change that fits the code around it. Prefer one check in a shared place to the same check in five places. The report's suggested fix is only a suggestion. If upstream or a library already has the fix, take that (keep author and message, `git cherry-pick -x`).
3. **The browser must keep working.** In the first round, about 25 of our own fixes broke something, and reviewers had to find it. For each check, list every legitimate sender or caller: out-of-process iframes, `about:blank`, srcdoc and `data:` documents, sandboxed frames, bfcache, a navigation that is in flight while the message arrives, extension pages and content scripts, privileged about: pages, view-source, reader view, the PDF viewer, private windows, containers, Fission off, GeckoView, DevTools, service workers, and tests that send messages as the child. A message that can arrive late in honest use must be ignored, not answered with `IPC_FAIL` (which kills the content process). This fork builds without `MOZ_DIAGNOSTIC_ASSERT`, so a check has to be a real check.
4. After the fix, attack it: how would you get around it? Then look for the same mistake once more in the files that you touched, now that you know the pattern, and fix what is real.
5. Weak leads and functional bugs in your findings files: fix one if it's a real defect and the fix is small and obviously right; otherwise leave it.
6. Add a regression test in the same commit where the test suites can express it. It must fail without the fix: say how you know. If no reasonable test is possible (Windows, macOS, a compromised process that can't be simulated), say so in your report instead of writing a hollow one. Change existing tests only if the old behaviour was the bug.
7. Strict minimum of comments in code. No drive-by reformatting. C++ through `git clang-format`, Rust through `rustfmt --check` (in the env.bash environment on aclank); JS in the style of the file.

What reviewers found in the 75 fixes of the fourth audit, so check it before you commit:

- An assertion beside the fix still demanded the old state, so debug builds aborted on exactly the input that the fix now handles (two cases). Read every `MOZ_ASSERT` on the path.
- A new bounds check covered the upper end only: -1 wrapped around and passed. Check both ends, and the arithmetic itself.
- A check that did nothing when the function it asked failed. Fail closed.
- A variable with the clamped value was computed, and the lines below went on with the old one.
- Comments, documentation, IDL comments and error texts near the change still described the old behaviour, or claimed more than the code does ("only its own window" where only the site is compared). Say exactly what the code does.
- A commit message said that upstream "has the same code" and was read as "has the same fix". Say "isn't fixed there either".

## Commits

One commit per logical fix. Imperative subject without a final period, at most 72 characters; body wrapped at 72 columns: what was wrong, how it could be reached, what the change does, and anything a later reader needs. Be plain about it, the owner doesn't want it veiled. **Never open a paragraph with how the code behaved before, unless it says so ("Previously, …" or "Since HASH, …").** Hashes have at least 12 characters. No finding IDs ("K3" means nothing to others); name upstream bugs as "bug NNNNNNN". Commit your own files only, `git add` is fine in your copy. End with:

    Model-output: Claude Opus 5.6

    Session-file: ~/.claude/projects/-home-at-code-firefox-firefox/a88c733e-9e82-4743-8183-63e89c8de405.jsonl

    Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>

(without blank lines between these three). Order your commits so that each builds on its own, and keep each commit's hunks tight, because other agents' fixes land in the same tree.

## Report

Write `~/tmp/secaudit5/fixes/NAME.md` as you go, so that nothing is lost if you're stopped: for each finding, fixed (commit), dropped (why) or left (why). Your final message, under 600 words: the commits in order with one line each; which tests you ran on which build, with the results, and which reproducers no longer work; findings that you dropped or left, with the reason; new bugs that you found on the way; behaviour changes that the owner could notice; remaining doubts.

## Tests that fail or are flaky here without any change

xpcshell: `test_permmanager_unused_expiration.js`. Browser: `browser_tab_label_during_restore.js`, `browser_triggeringClassificationFlags.js`, `browser_urlDecorationStripping.js`, `browser_canvas_randomization.js` (needs WebGL), 3 drag tests in `browser/components/downloads/test/browser`, and in `browser/components/profiles/tests/browser`: `browser_edit_profile_theme_picker_test.js`, `browser_preferences.js`, `browser_test_profile_selector.js`, `browser_window_title_test.js`. Plain: `test_bug993423.html`. Chrome: `test_texteditor_keyevent_handling.html`. Media: `test_captureStream_audioLoopBack`, `test_eme_protection_query`, `test_setSinkId_after_loop`. Media tests need sound: run them with `sh ~/tmp/secaudit4/work/fix-media/sectest-media.sh` (same arguments as `sectest.sh`).
