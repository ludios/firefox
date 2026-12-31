# Variant analysis of recent Firefox security fixes

The owner of this Firefox fork (`~/code/firefox/firefox`, branch `prime`, rebased on upstream `origin/main` 878c1c96d855 of 2026-12-24) wants to know, for the security fixes that upstream landed in the last 6 weeks:

1. Is the fix incomplete? (another path to the same bad state, a missed caller, a missed platform/arch/tier, a check on the wrong value, a check that races, an error path, an integer edge case, a follow-up that was backed out and never relanded, a test that shows more than the fix covers)
2. Do other places in the same files, or sibling code nearby (parallel implementations, copy-pasted code, other actors/methods/subclasses/ports), have the same kind of mistake?

This is defensive work: the output is a list of bugs to fix. Describe the root cause, how the state is reached, and a fix. A small reproducer that shows an assertion, crash or wrong result is good; don't develop anything beyond that (no exploit).

## Your input

`/tmp/secvar/groups/GROUP.txt`: one line per commit whose Bugzilla bug isn't publicly accessible (so probably a security bug, although some are only confidential, telemetry, tests or business matters: skip those fast). Reverts are left out and relanded commits are listed once, with the hash of one of the landings: check with `git log origin/main --grep 'Bug NNNNNNN' --oneline` whether the last action was a landing or a backout. A fix that is currently backed out is worth reporting.

Read each fix with `git show HASH`. Work out what the bug was, even though the commit message is vague on purpose. Then look for the variants. Spend your effort where the bug class is serious (memory safety, sandbox/IPC trust, origin/principal/container confusion, UXSS, file access, spoofing) and where the pattern can plausibly recur. Be thorough with those rather than shallow with all of them.

## Rules

- Read-only on the repository: no edits, commits, stashes, checkouts, fetches or builds in `~/code/firefox/firefox`. Don't touch `~/tmp/ffperf*` (another session works there); running binaries from it is fine if needed.
- Read the code as it is now at HEAD, not only the diff. The fork has 276 commits of its own on top (`git log origin/main..HEAD -- FILES`): if one of them touches the fixed code or weakens the fix, say so.
- Search with `searchfox-cli` (`--define`, `--id`, `-q ... --path ...`; see `--help`) for identifiers across the tree, and `rg` only in narrow directories. Send searchfox only identifiers or short code strings. These would be undisclosed vulnerabilities: never put a description of a finding into a web search, another service, a bug tracker or another model (no `codex`).
- bugzilla.mozilla.org and Phabricator: don't query them; the bugs are private and Phabricator is rate-limiting this machine.
- Read `AGENTS.md` at the top of a directory where the main AGENTS.md says to (js/, layout/, dom/media/, gfx/wr/, toolkit/, browser/), but only skim it for facts that matter to reading code.
- The shell is zsh. Keep commands short-running (well under a minute); run independent ones in parallel in one tool call; never start anything heavy. `timeout 20` in front of anything that could hang.
- A JS shell with assertions, built from this tree, is `/tmp/secvar/bin/js-dbg` (optimized: `/tmp/secvar/bin/js-opt`), x86-64 with simulators not included. Use it to test JS/wasm hypotheses with small scripts in your own directory `/tmp/secvar/work/GROUP/`. Always with `timeout 20`.
- Don't start subagents.

## Standard of proof

Reviewers who are eager to find something are the main risk here. For each candidate, try to refute it before you report it: find the caller that already checks, the invariant that makes it unreachable, the lock that is held, the type that can't be that large, the assertion that is a release assertion. Trace a concrete path from attacker-controlled input (web content, a compromised content process, a network server, an extension, a local file) to the bad effect, naming each function. If you can't complete the path, say which link is missing. Zero findings is a fine result; a wrong one costs the owner hours.

Rate each: CONFIRMED (reproduced, or every link of the path read in the code), LIKELY (one named link not verified), or WEAK (hardening or suspicious only; at most one line each).

## Output

Write `/tmp/secvar/findings/GROUP.md`, and update it as you go so that nothing is lost:

- Findings, most serious first. For each: title; rating; severity guess and why; the original fix (bug number, hash, what the bug was); the variant (file, function, line at HEAD, the quoted lines that matter); the path from the input to the effect; what you did to refute it; suggested fix, minimal.
- Weak leads: one line each.
- A table of every bug in your group: bug, one phrase on what it was, and one of `complete, no variants found` / `variant: see N` / `not security` / `not examined, because`. Be honest about how deeply you looked: say "read only the diff" where that is so.

Your final message: the findings (title, rating, file:function, two to four sentences each), then the weak leads, then what you did not get to. No table there.
