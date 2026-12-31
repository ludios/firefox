# Brief: fix the security findings in the owner's Firefox fork

The owner of this fork (branch `prime` of `~/code/firefox/firefox`, daily browser on Windows and Linux) asked for all findings to be fixed, "and whatever else you might find". The findings are in `~/tmp/secvar-2026-12-25/findings/*.md`, with reproducers in `~/tmp/secvar-2026-12-25/work/*/` (complete copies with logs and profiles in `/tmp/secvar/work/`). Your prompt says which are yours and names your working copy.

## Working copy, builds, tests

- Edit and commit only in `~/tmp/ffperf-wk/sec-NAME` (a clone at prime 8c8fbd5f298c, branch `sec`, source only). Never edit, commit, stash or build in `~/code/firefox/firefox`, `~/tmp/ffperf*` outside your copy, or another agent's copy. Never run `git gc`, `git repack`, `git prune` or `git maintenance`.
- Build only on the second machine, `aclank`: `~/tmp/ffperf/rbuild sec-NAME ipc` copies your source there and builds it incrementally from the finished build `ipc`, whose source equals prime at dd63ff5069b3 (opt build with tests, no debug assertions). Believe a build only if its output has the line `exit 0`: the exit status of rbuild itself was 0 even for failed builds until 16:00. It prints the errors; the log is on aclank in `~/tmp/ffperf-wk/sec-NAME.build.log`. Builds queue for a slot, and touching a central header takes long, so: finish and re-read all your edits first, then build once, then fix what fails. Run it with `run_in_background`.
- Never start `mach`, `cargo`, `ninja` or compilers here on xclank, and never raise `-j`.
- Tests run on aclank, against your build: `ssh aclank 'export XDG_RUNTIME_DIR=/run/user/$(id -u); OVERLAY=1 NONET=1 MOZ_HEADLESS=1 ~/tmp/ffperf/wk sec-NAME taskset -c 8-15,24-31 bash ~/tmp/ffperf/env.bash ./mach gtest FILTER'` and in the same way `mochitest --headless PATH`, `xpcshell-test PATH`, `crashtest`/`reftest --headless`, `jit-test -j 8`, and for wpt `env MACH_BUILD_PYTHON_NATIVE_PACKAGE_SOURCE=none ./mach wpt --headless --processes 4 PATH` with `NOGIT=1` before `wk`. Send the output to a file under `~/tmp/ffperf-wk/` there, run it with `run_in_background`, and read only what you need. Several independent test runs can go in parallel, at most two per agent.
- For your reproducers use a copy of your build on aclank, as they used `b9` before; at most one browser at a time, and kill what you started.
- A JS shell from this tree is `/tmp/secvar/bin/js-dbg`.
- Keep your own commands short-running. Find code with `searchfox-cli` and narrow `rg`. Read the `AGENTS.md` of the top directory (browser/, toolkit/, layout/, js/, dom/media/, gfx/wr/, devtools has none) before you edit there.
- Some tests fail in this environment without your change: before you believe a failure is yours, run it on `ipc` too (the unchanged build; `b9` works as well).
- Everything on aclank that starts a browser, a JS shell or a fuzzer without `mach` goes through `~/tmp/ffperf-wk/lim CMD...` (8 GB of memory each, three at a time for all agents). From 19:29 to 19:38 the machine was out of memory, because of such browsers without a limit. Don't believe a timeout or a failure from that time before you have repeated it.
- Stop only your own jobs on aclank, by process ID or by a pattern with your copy's name. At 17:56 a `pkill -f` whose pattern was too general ended the queued builds and tests of every agent and of another session.
- No subagents, no `codex`.

## How to fix

1. Check the finding first: read the code again and try to refute it. If it's wrong or harmless, drop it and say why. Don't fix what isn't broken.
2. Fix the root cause with the smallest clear change that fits the code around it. Prefer one check in a shared place to the same check in five places. When upstream has already written the fix and it was only backed out, reland that (`git cherry-pick -x HASH`, keeping author and message), then repair what it was backed out for; commit the repair separately if it's more than a line or two.
3. The browser must keep working. For each parent-side check, list every legitimate sender: out-of-process iframes, `about:blank` and srcdoc and `data:` documents, sandboxed frames, bfcache, a navigation that is in flight while the message arrives, extension pages, privileged about: pages, view-source, reader view, the PDF viewer, private windows, containers, Fission off, GeckoView, and tests that send messages as the child. A message that can arrive late in honest use must be ignored, not answered with `IPC_FAIL` (which kills the content process). This fork builds without `MOZ_DIAGNOSTIC_ASSERT`, so a check has to be a real check.
4. After the fix, attack it: how would you get around it? Then look for the same mistake once more in the files that you touched, now that you know the pattern, and fix what is real.
5. Weak leads and "not reached" lists in your findings files: fix a weak lead if it's a real defect and the fix is small and obviously right; otherwise leave it and say so in one line.
6. Add a regression test in the same commit where the test suites can express it (wpt or mochitest for web-visible behaviour, xpcshell or browser-chrome for actors, gtest for C++). It must fail without the fix: say how you know. If no reasonable test is possible (Windows, macOS, a compromised process that can't be simulated), say so in your report instead of writing a hollow one. Existing tests that relied on the old behaviour: change them only if the old behaviour was the bug.
7. Strict minimum of comments in code. No drive-by reformatting. C++ through `git clang-format` (in the env.bash environment on aclank) and Rust through `rustfmt --check`; JS in the style of the file.

## Commits

One commit per logical fix. Imperative subject without a final period; body wrapped at 72 columns: what was wrong, how it could be reached, what the change does, and anything a later reader needs. Be plain about it, the owner doesn't want it veiled. Never start a paragraph with the old behaviour unless it begins with "Previously, ". Hashes with at least 12 characters. No bug numbers for finding labels ("finding 3" means nothing to others); name upstream bugs as "bug NNNNNNN". End with:

    Model-output: Claude Opus 5.6

    Session-file: ~/.claude/projects/-home-at-code-firefox-firefox/432a5657-b02f-45f7-b60a-650cb6585197.jsonl

Order your commits so that each builds on its own. Leave them on branch `sec` in your copy; the coordinator moves them to `prime`, where other agents' fixes land too, so keep each commit's hunks tight.

## Report

Write `~/tmp/secvar-2026-12-25/fixes/NAME.md` as you go: for each finding, fixed (commit), dropped (why) or left (why). Your final message, under 600 words: the commits in order with one line each; which tests you ran, on which build, with the results, and which reproducers no longer work; findings that you dropped or left, with the reason; new bugs that you found on the way; behaviour changes that the owner could notice; remaining doubts.
