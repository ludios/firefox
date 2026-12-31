# fe: fixes of the front-end, extension and editor findings (2026-12-31)

Working copy `~/tmp/ffperf-wk/s4-fe`, branch `sec`, base e2b1800c89f8. Scripts of this fix: `~/tmp/secaudit4/fixes/fe-work` (`FF=…/firefox python3 t1.py|t2.py|sess.py|copy.py|link.py`; the audit's reproducers with another binary, plus two new ones; `bidi/` has the BiDi ones: `FF=…/firefox sh bidi.sh bidi5.mjs|bidi6.mjs`, with `srv.py` running).

## Fixed

| Finding | Commit | How |
|---|---|---|
| A1 form history, byte-order mark | 5d8fd2fb8f05 | In `storage/variantToSQLiteT_impl.h`, for every UTF-16 string that mozStorage gives to SQLite (parameters and results of functions): a string that starts with U+FEFF or U+FFFE gets one more U+FEFF, which SQLite removes. |
| Copying a profile loses logins | 3d77446741ac | `copyProfile` passes `wasEncrypted = true`. |
| C3 Sanitizer | 006fb43dafa0 | Clears subdomains too, except those with a cookie permission "allow"; still clears parent domains. |
| A6 migration wizard | abf664b584c7 | The picked path stays in a private field of the parent actor, for one import. |
| A2 Android autofill origin | ef208be80e3d | The parent sets `origin` on the node and its children from `documentPrincipal`. |
| A3 Android prompts | 9295dde62f65 | Content processes may only open the nine types that they use. |
| A4 Android tabs | 2e5ea1348040 | Desktop's check in `getTabOrActive`. |
| A5 BiDi preload scripts, and the debugger (fifth audit) | c09021674317 | `WindowGlobalMessageHandler` applies only the session data of `browsingContext` and `network` to privileged pages, unless system access is allowed; the content process learns that from `sharedData`. |
| (in A5) `script.getRealms` fails with "realm is null" | 9b3dccd3d1a7 | Skips null results. |
| Caret stays in a pasted link | 2f84ca0230a5 | Looks for the link from the caret again. |
| Two reads of a failed `Result` | e6f300a8ab16 | `else`. |

## moz:debugging (fifth audit): real

`bidi6.mjs` in the unfixed browser, without system access: `setDebuggerEnabled` without contexts, breakpoints in `chrome://browser/content/contentTheme.js`, then `history.back()` to about:home. The page stops, `moz:debugging.paused` has its call frames and variables, and `moz:debugging.resume` is refused ("System access is required"), so the tab stays stuck. With the fix nothing stops; the client still gets navigationStarted, navigationCommitted, domContentLoaded and load of about:home, and can navigate away.

The first version of the A5 commit (ea85e0100afa) had its check in `_configuration`; that is gone, one check in `WindowGlobalMessageHandler` covers both. It isn't in `isBrowsingContextCompatible`, as the audit suggested, because then there would be no message handler in these pages and so no load events and no commands.

The other windowglobal modules that apply session data:

- `log`: `log.entryAdded` sent the console messages of privileged pages, with serialized arguments. Closed by the same check.
- `input`: `input.fileDialogOpened` sent the file input element. Closed by the same check.
- `network`: only adds sizes and cached resources to what the parent process reports anyway, also for privileged pages. Left as it was.
- `browsingContext`: load events. Left on purpose.
- `script`, `emulation`: apply nothing themselves. A geolocation override comes through `_configuration` and no longer reaches privileged pages; the command for such a tab was refused already.

The parent process refuses later updates of the session data for these pages already, and `session.subscribe` with such a context too, so this makes the two ways the same.

## Things that were different from the finding

- A1: there is a second way in that the audit missed. With U+FFFE in front, SQLite swaps the bytes of the rest, so `"\uFFFE"` and the byte-swapped name also reached the search history. The fix covers it, and the test tries it. Checked for the same class: an embedded NUL is no way around a check, since SQLite compares and stores the full length; lone surrogates never become ASCII; UTF-8 strings and Rust's SQLite users aren't affected, SQLite removes marks only from UTF-16; the only list of strings (`carray`) is that of `SSLTokensCache`. `lower()` and `upper()` of mozStorage still drop a mark from their result; nothing checks with them.
- C3: the existing test `runAllCookiePermissionTests` (since 2018) expects that "session" for www.example.com clears example.com, so swapping the arguments alone would have been wrong. All other callers of `hasRootDomain` and `net::HasRootDomain` were read; none has the mistake.
- Copying a profile: the logins are real (seen with `copy.py` in the unfixed browser: the copy had none). The cookies are something else: `CookiesBackupResource.canBackupResource` returns false since c9c2eac14063 (bug 1994875, December 2025, "We don't backup cookies right now"), so they are left out of backups and copies on purpose or as a side effect of that. Session cookies come with the session. Left alone; see "Left".
- Caret: the finding named 1fab04c3f9fe, but the bug came with 71a528f9219f (bug 1998288, November 2025), which looked for the link from the last inserted node, usually the link itself. Turning the check around would have changed nothing. It's more than the caret's position: text typed after pasting a link became part of the link.

## Left

- Cookies when copying a profile: not a bug of d42b5220fa3d. To copy them, `copyProfile` would have to ask for resources that `canBackupResource` refuses. That's a decision for the owner.
- A3: the title of `alert`, `button` and `text` prompts still comes from the content process. Some real titles aren't the page's origin (e.g. the warning about insecure forms), so the parent can't simply replace them.
- A4, second line in `registerSessionHandlers` (Kotlin): not needed with the check.
- Weak leads of the findings file (`existingBackupPath` in `BackupUIParent`, special message actions, etc.): untouched.

## Tests

Builds: `s4-fe` (all commits) and `s4-fe-unfixed` (the new tests without the fixes), both `exit 0` (the second is deleted again). The large xpcshell, browser-chrome and plain runs were done before the last change, which only touched `remote/` and two tests; the tests of `remote` ran again after it. Logs on aclank, `~/tmp/ffperf-wk/sec-all-out/s4-fe-*.log`.

- Every new or extended test passes with the fixes and fails without them, for the expected reason: `test_unicode.js`, `browser_searchbar_history_from_content.js`, `test_copy_profile.js`, `browser_cookiePermission_subDomains_v2.js`, `browser_manual_password_file.js`, `browser_PrivilegedContext.js`, `test_insertHTML_caret_position_after_link.html`.
- xpcshell (storage, satchel, profiles, migration, localstorage, indexedDB, contentprefs, places, cleardata, permissions, cookie, browser/modules, remote): everything passes except `extensions/permissions/test/unit/test_permmanager_unused_expiration.js`, which fails without the fixes too, also alone (NS_ERROR_STORAGE_BUSY in the test's own `openDatabase`).
- browser-chrome (migration, satchel, browser-sanitize, remote, profiles, backup): in `browser/components/profiles/tests/browser`, `browser_edit_profile_theme_picker_test.js`, `browser_preferences.js`, `browser_test_profile_selector.js` and `browser_window_title_test.js` fail with and without the fixes. `browser_sanitizeDialog_v2.js` and `browser_custom_avatar_test.js` failed once in the long run, and pass alone on both builds.
- Plain mochitests (editor, satchel, localstorage, indexedDB): 661 files, nothing unexpected.
- Web platform tests `editing/` and `webstorage/`: nothing unexpected.
- Web platform tests of WebDriver BiDi (moz/debugging, script, log, browsing_context/create, set_geolocation_override), with one process: the same result with and without the fixes, 4 unexpected of 1869 checks, in `nesting_depth.py` (two) and `exception_serialization_tentative.py`.
- The Android fixes are not built: only `node --check`, and the logic of the two actors with stubs in node. They have no tests.

`rsync -aL aclank:…/dist/bin`, as the brief says, copies the wrong JS: the links in `dist/bin` point into `~/tmp/ffperf-dev`, which is another, older tree outside of `bwrap`. This works: `ssh aclank 'bwrap --dev-bind / / --bind ~/tmp/ffperf-wk/COPY ~/tmp/ffperf-dev tar -C ~/tmp/ffperf-dev/obj-perf/dist/bin -chf - .' | tar -C bin -xf -`.
