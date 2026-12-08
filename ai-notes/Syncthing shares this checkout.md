# Syncthing shares this checkout

`~/code/firefox/firefox`, `.git` included (no `.stignore`), is the Syncthing folder `firefox`, shared send-receive between xclank, `ra` and `zclank`. A git operation run on `ra` shows up here half-applied (a stale `.git/index.lock`, thousands of changed files, HEAD at the old tip) until it converges; `.git/index.sync-conflict-*` files come from both sides writing the index.

When git state looks broken, look for recent `.syncthing.*.tmp` files and ask the Syncthing API before running git commands that write. The GUI listens on the running syncthing's `--gui-address`, not the address in `config.xml`; the API key is in `~/.config/syncthing/config.xml`. `/rest/db/file?folder=firefox&file=.git/index` shows `modifiedBy`; wait for `/rest/db/status?folder=firefox` to report `state: idle` and `needFiles: 0` (it can take over 2 minutes while scanning).

Prefer one atomic working-tree switch (e.g. rebase in a worktree, then `git reset --keep`) over long in-place git operations, so Syncthing has fewer intermediate states to sync.
