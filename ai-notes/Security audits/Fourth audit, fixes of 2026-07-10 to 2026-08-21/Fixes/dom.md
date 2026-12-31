# dom

Working copy `~/tmp/ffperf-wk/s4-dom`, branch `sec`, 11 commits on top of `e2b1800c89f8`. In this order:

| Commit | Finding | Regression test |
|---|---|---|
| `650d66e7fd45` Take the principal for saving a JSON viewer page from the parent | H1 (B1) | `browser_downloads_jsonview.js`, 2 new tasks |
| `a9ad33498d44` Drop a deferred form submission when the form changes its document | G1; covers form-action, upgrade-insecure-requests and sandbox | WPT `_mozilla/…/form-action/deferred-submission-adopted-into-page.html` |
| `2fcafdb7264c` Deny push permission queries of every worker in a partitioned frame | G2 | `test_permission_state_partitioned_worker.html` |
| `413d06c72684` Know quoted strings when multipart/form-data is parsed | G3 | WPT `fetch/api/body/formdata.any.js`, `test_formdataparsing.js` |
| `2157c4cb60aa` Cancel the module fetches of extension module loaders, too | G4 | `test_ext_contentscript_module_import.js`, 1 new task |
| `f08a89b5f2d4` Don't let the HTML parser insert an element into itself | `CanInsert`, open since the third audit | WPT `html/syntax/parsing/custom-element-reparenting-self.html` |
| `94c98bfb63c0` Stop in TextEncoderStream when the text couldn't be encoded | weak lead | none: needs a real allocation failure |
| `e842818dc3bd` End the page's fullscreen when its Picture-in-Picture opens a popup | H5 (F1) | `browser_pip_exits_fs.js`, 3 new tasks |
| `a849b0d807c9` Don't let huge values overflow in moveTo(), moveBy() and resizeTo() | H6 (B2) and the resize functions next to it | `browser_popup_move_clamp.js` (new), `browser_popup_resize_clamp.js` |
| `ec38f5e8714f` Limit the size in the features of window.open() before calculating | next to H6 | `browser_popup_resize_clamp.js`, 1 new task |
| `0f729bb25207` Spoof the device pixels that ResizeObserver reports, too | H7 (R1) | `browser_resizeobserver_device_pixels.js` (new) |

## Changed expectations in an existing test

Two in `test_formdataparsing.js`: a name with a semicolon in quotes and one with several spaces are now kept whole. The old behaviour was the bug.

## Left out

- A bound for the position in `BrowserParent::RecvSetDimensions`: only a compromised process could use it, it gains nothing but a window off the screen, and a wrong bound would misplace windows on systems with several monitors.
- Popups opened from ordinary popups (not Picture-in-Picture) while another window of the site is fullscreen: exiting there would break presenter views.
- The window's (not a worker's) `permissionState()` in a partitioned frame still says "prompt" as before; it doesn't tell the first party's permission.

## New bugs found on the way

- `resizeTo()`/`resizeBy()` with 2147483647 gave a 95x95 window, below the minimum of 100 (fixed in `a849b0d807c9`).
- `window.open()` with `height=2147483647` gave a content height of 54 (fixed in `ec38f5e8714f`).
- `browser_timezone.js` (resistfingerprinting) fails with "Assert is not defined", with and without these commits: a mistake in that test, not fixed.

## Behaviour changes

- Service workers and dedicated workers in partitioned frames get "denied" from `pushManager.permissionState()`.
- `formData()` rejects names with an unclosed quote or with text after the closing quote (so also `a\"b`), keeps several spaces, and decodes `%22`, `%0A` and `%0D`, as in the specification.
- `form.submit()` followed by moving the form to another document in the same click submits nothing.
- A fullscreen page leaves fullscreen when its Picture-in-Picture window opens a popup.
- With resistFingerprinting, `devicePixelContentBoxSize` goes with the spoofed `devicePixelRatio`, so a canvas sized by it has other dimensions than before.

## Tests

Fixed build (`s4-dom` on aclank, `exit 0`; its files are the same as in `0f729bb25207`), logs in aclank's `~/tmp/ffperf-wk/sec-all-out/`:

- `s4-dom-f2b`, `s4-dom-new`: browser-popups, documentpip, `browser_downloads_jsonview.js`, RFP pixel ratio, srcset and ResizeObserver tests: all pass. (In `s4-dom-new`, the first run, the two popup tests failed because of mistakes in the tests; they pass in `s4-dom-f2b`.)
- `s4-dom-f2plain`, `s4-dom-f2push`: `dom/push/test`, `dom/html/test/forms`, `dom/tests/mochitest/{bugs,fetch}`, `parser/htmlparser/tests/mochitest`, `dom/base/test/fullscreen`, `dom/encoding/test`: 45335 checks, 0 unexpected.
- `s4-dom-xpc`: the module import test, 0 unexpected; other content script tests and `dom/push/test/xpcshell` were run before, 0 unexpected.
- `s4-dom-f2crash`: parser crashtests, 76 of 76.
- `s4-dom-wpt`, `s4-dom-f2wpt`: CSP form-action, sandboxing, form submission, `html/syntax/parsing`, `custom-elements`, `fetch/api/body`, `fetch/content-type`, `xhr/formdata`, `resize-observer`, `encoding/streams`, push-api, document-picture-in-picture: about 15900 checks. Only timeouts are unexpected: `_mozilla/push-api/declarative-handled` (window-module) and `custom-elements/reactions/customized-builtins/HTML{Media,Source}Element.html`. The same three time out without the fixes.
- `s4-dom-near`, browser part (browser-fullscreen, downloads, windowwatcher, toolkit save tests, RFP window tests): seven files fail, and the same seven without the fixes: `browser_fullscreen_from_minimize.js`, `browser_indicatorDrop.js`, `browser_library_clearall.js`, `browser_libraryDrop.js`, `browser_timezone.js`, `browser_fullscreen-sizemode.js`, `browser_bug1236512.js`.
- Not run: the chrome-flavor mochitests of windowwatcher, fullscreen and forms. They stalled in `s4-dom-near` because of `--timeout-as-pass`, and I stopped them.

Without the fixes (a build of `e2b1800c89f8` with only the new test files; deleted since), every new test fails, for its own reason: the jsonview test gets a `file://` principal, the submission arrives in spite of form-action 'none', the worker says "granted", the names are cut at the semicolon, the content process dies with signal 11 in the import test, the self-insertion test crashes, the fullscreen test times out, and the sizes and ratios are wrong.

## Reproducers

Run with the fixed browser; none works any more: saving through the forged JSON viewer page (nothing is saved; honest http and local JSON pages still are, with their cookies), the deferred submission, both workers' `permissionState()`, `formData()` with semicolons, module import in a removed frame, self-insertion, popup from Picture-in-Picture, `moveTo()` with extreme values, `window.open()` with a huge height, `devicePixelContentBoxSize` with resistFingerprinting. Copies that take the browser from `$FF` are in `~/tmp/s4dom-scratch/r/`. The import reproducer was compared with the unfixed debug browser, which hits an assertion at once; in the unfixed optimized one (`~/tmp/secaudit4/ff`) the AddonManager never starts, so no extension can be installed there.
