# Brief: fix the findings of the second audit in the owner's Firefox fork

The owner of this fork (branch `prime` of `~/code/firefox/firefox`, daily browser on Windows and Linux) asked for all of these findings to be fixed, and earlier for "whatever else you might find". The findings are in `~/tmp/secvar2-2026-12-26/findings/*.md`, reproducers in `~/tmp/secvar2-2026-12-26/work/*/` (complete copies in `/tmp/secvar2/work/`). A third audit's findings are in `~/tmp/secaudit3/findings/*.md`, with reproducers in `~/tmp/secaudit3/work/*/`. Your prompt says which are yours and names your working copy.

## Working copy, builds, tests

- Edit and commit only in `~/tmp/ffperf-wk/sec-NAME` (branch `sec`, source only). It contains `prime` plus 211 follow-up commits (up to 3e6740940888) that aren't on `prime` yet; `known.md` next to the findings lists what the first audit fixed. Never edit, commit, stash or build in `~/code/firefox/firefox`, in `~/tmp/ffperf*` outside your copy, or in another agent's copy. Never run `git gc`, `git repack`, `git prune` or `git maintenance`.
- Never start `mach`, `cargo`, `ninja` or compilers here on xclank.
- **Build only on the second machine, `aclank`:** `FRESH=1 ~/tmp/ffperf/rbuild sec-NAME sec-fin` the first time (starts from the finished build of your base, so only your changes get compiled), later without `FRESH=1`. Run it with `run_in_background`. Believe a build only if its output has the line `exit 0`. Log on aclank: `~/tmp/ffperf-wk/sec-NAME.build.log`. Builds queue for a slot, and a central header takes long: finish and re-read all your edits first, then build once, then fix what fails.
- **aclank froze twice in the last day and had to be restarted, so the load rules are strict.** At most one build and one test run per agent at a time. Everything goes through these tools, never `mach`, a browser or a JS shell directly:
  - Tests: `~/tmp/secvar-2026-12-25/sectest.sh sec-NAME LABEL 'mochitest --headless PATH…'` (also `xpcshell-test PATH…`, `reftest --headless LIST`, `crashtest --headless LIST`, `wpt --headless --processes 2 PATH…`). It waits for a free slot. `ONLINE=1` keeps the network, `X=1` runs in Xvfb instead of headless, `GL=1` has software OpenGL (only one such run at a time). Log on aclank: `~/tmp/ffperf-wk/sec-all-out/LABEL.log`. Start your labels with your name. Never use `NOSLOT=1`.
  - gtests: `~/tmp/secvar-2026-12-25/gtest1.sh sec-NAME LABEL 'FILTER'`, one call for all your tests.
  - The same files on the build without any fixes and on yours, with the differences: read `~/tmp/secvar-2026-12-25/cmp.sh` (its builds are `ipc` and `sec-fin`; copy the script and change the second name).
  - A browser for a reproducer: on aclank, your own build, through `~/tmp/ffperf-wk/lim CMD…`, one at a time; kill what you started.
- **Traps in the test tools:** a timeout in a browser-chrome test ends the run of the whole manifest, so give `--timeout-as-pass --max-timeouts 1000` and search the log for "Test timed out". But these two options stall chrome-flavor mochitests (`tests/chrome/`) on every build, so leave them out there and run those separately with `--flavor chrome`. In the logs, a failed file often shows only as `TEST_END: Test FAIL`; `~/tmp/secvar-2026-12-25/failed.awk` lists the failed files of a log. xpcshell stops at the first timeout without `--keep-going`. An empty path list runs *all* mochitests. A killed content process shows as "Processing error" in the log: search for it. Some tests fail here without any change (no MP4, no audio, no real GPU, no updater): before you believe that a failure is yours, run it on `ipc` or `sec-fin` too.
- Stop only your own jobs on aclank, by process ID or by a pattern with your copy's name.
- `NONET` is the default: tests have only a loopback device.
- Find code with `searchfox-cli` and narrow `rg`. Read the `AGENTS.md` of the top directory (browser/, toolkit/, layout/, js/, dom/media/, gfx/wr/) before you edit there.
- No subagents, no `codex`, nothing about these findings to any outside service (no web search about them either; public docs of APIs are fine). A hook refuses commands that contain the owner's name or e-mail; git is configured already.

## What's worth fixing

The owner said on 2026-12-26: "no need to fix really low-impact stuff". So leave out weak leads and low findings whose only effect is that a page crashes or slows down its own tab, theoretical cases without a caller, and hardening that needs more than a few lines. Finish what you have already written if it's correct and small, but don't start new work of that kind. Serious findings get the care, tests included.

## How to fix

1. Check the finding first: read the code again and try to refute it. If it's wrong or harmless, drop it and say why.
2. Fix the root cause with the smallest clear change that fits the code around it. Prefer one check in a shared place to the same check in five places. If upstream or a library already has the fix, take that (keep author and message, `git cherry-pick -x`).
3. **The browser must keep working.** In the first round, about 25 of our own fixes broke something, and reviewers had to find it. For each check, list every legitimate sender or caller: out-of-process iframes, `about:blank`, srcdoc and `data:` documents, sandboxed frames, bfcache, a navigation that is in flight while the message arrives, extension pages and content scripts, privileged about: pages, view-source, reader view, the PDF viewer, private windows, containers, Fission off, GeckoView, DevTools, service workers, and tests that send messages as the child. A message that can arrive late in honest use must be ignored, not answered with `IPC_FAIL` (which kills the content process). This fork builds without `MOZ_DIAGNOSTIC_ASSERT`, so a check has to be a real check.
4. After the fix, attack it: how would you get around it? Then look for the same mistake once more in the files that you touched, now that you know the pattern, and fix what is real.
5. Weak leads and functional bugs in your findings files: fix one if it's a real defect and the fix is small and obviously right; otherwise leave it and say so in one line.
6. Add a regression test in the same commit where the test suites can express it. It must fail without the fix: say how you know. If no reasonable test is possible (Windows, macOS, Android, a compromised process that can't be simulated), say so in your report instead of writing a hollow one. Change existing tests only if the old behaviour was the bug.
7. Strict minimum of comments in code. No drive-by reformatting. C++ through `git clang-format`, Rust through `rustfmt --check` (in the env.bash environment on aclank); JS in the style of the file.

## Commits

One commit per logical fix. Imperative subject without a final period, at most 72 characters; body wrapped at 72 columns: what was wrong, how it could be reached, what the change does, and anything a later reader needs. Be plain about it, the owner doesn't want it veiled. **Never open a paragraph with how the code behaved before, unless it says so ("Previously, …" or "Since HASH, …").** Hashes have at least 12 characters. If you must name one of the 211 pending commits, use its hash in your copy and list it in your report, because it will change. No finding labels ("finding 3" means nothing to others); name upstream bugs as "bug NNNNNNN". End with:

    Model-output: Claude Opus 5.6

    Session-file: ~/.claude/projects/-home-at-code-firefox-firefox/432a5657-b02f-45f7-b60a-650cb6585197.jsonl

Order your commits so that each builds on its own, and keep each commit's hunks tight, because other agents' fixes land in the same tree.

## Report

Write `~/tmp/secvar2-2026-12-26/fixes/NAME.md` as you go: for each finding, fixed (commit), dropped (why) or left (why). Your final message, under 600 words: the commits in order with one line each; which tests you ran on which build, with the results, and which reproducers no longer work; findings that you dropped or left, with the reason; new bugs that you found on the way; behaviour changes that the owner could notice; remaining doubts.
