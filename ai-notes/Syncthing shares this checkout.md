# Syncthing shares this checkout

`~/code/firefox/firefox`, `.git` included (no `.stignore`), is a Syncthing folder (`firefox`) shared send-receive with other machines of the user's. A git operation run on another machine shows up here half-applied (a leftover `.git/index.lock`, thousands of changed files, HEAD at the old tip) until it converges; `.git/index.sync-conflict-*` files come from two machines writing the index.

When the index or working tree looks wrong in that way (for broken git objects, follow AGENTS.md instead), look for recent `.syncthing.*.tmp` files and ask the Syncthing REST API (its address is the running syncthing's `--gui-address`, not the one in `~/.config/syncthing/config.xml`, which has the API key) before running git commands that write: `/rest/db/file?folder=firefox&file=.git/index` shows who modified the index, and `/rest/db/status?folder=firefox` should report `state: idle` and `needFiles: 0` (it can take over 2 minutes while scanning). That only says this machine has caught up with what the others announced.

Big tree changes still reach the other machines file by file, so keep them short: rebase in a worktree, then switch with one `git reset --keep`, rather than rebasing in place.
