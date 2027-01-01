# s5-fe: front end, extensions, DevTools, remote/

Branch `sec` of ~/tmp/ffperf-wk/s5-fe, on 8dfa41dd9491, in this order:

1. 41620ac585a1 Require system access for Marionette's "system" sandbox (5A3)
2. 7cdbb8125a7a Require system access for Marionette's reftest commands (5A6)
3. ab58d524b80d Don't record screenshots for BiDi clients without system access (5A5)
4. 902029ab874f Don't look for " -> " in the URLs of scripts in DevTools (5A1)
5. d11f0182fb7d Only watch .css files for the original sources in the Style Editor (5A2)
6. 7f31d7851258 Recognize other spellings of the paths of sandboxed extension pages (5A8)

## Findings

- 5A1: fixed (902029ab874f). Nothing makes "a -> b" URLs since bd9569ef4c93 (bug 1356412), so the source actor uses the URL as it is, and the scheme check of the source map loader then decides on the real URL. Other parsers of " -> " looked at and left: `mainThreadFetch` in DevToolsUtils.js (loads with the page's principal; has a test), reps/error.mjs and SmartTrace.js (display only), platform/stack.js, EventEmitter.sys.mjs, XPCJSRuntime.cpp, ProfileAdditionalInformation.cpp, ChromeScriptPath.h (system scripts).
- 5A2: fixed in part (d11f0182fb7d). Only files that end in .css are watched. A page can still get at a local .css file near the saved one; closing that too would end the Sass workflow on http: pages.
- 5A3: fixed (41620ac585a1).
- 5A4: left. Dynamic start writes the Marionette port for the Firefox MCP server, which works through geckodriver, so refusing classic commands in restricted sessions breaks the feature's only client; filtering by container needs changes in many commands. The pref is off by default.
- 5A5: fixed (ab58d524b80d) in moz:profiler.start, including "default" and "screenshots\0". Presets work without system access and only lose "screenshots". Not in moz:profiler.stop: MOZ_PROFILER_STARTUP=1 plus profiler_stop is the documented way to profile the startup through the MCP server.
- 5A6: fixed (7cdbb8125a7a) in reftest:setup, without which reftest:run doesn't work.
- 5A7: dropped from the branch on the coordinator's word, kept as fe-5A7.patch (with tests, applies on top). `menuIds` is documented as the list of all shown items, so an extension without host permissions that looks for its own item there would silently stop working. The leak stays: an extension with only "menus" learns which of its URL patterns match.
- 5A8: fixed (7f31d7851258). Also makes the sandbox work for pages with a space or a non-ASCII character in the name.
  - "..": `SubstitutingProtocolHandler::NewURI` decodes %2e and %2f before the parser resolves dot segments, and `ResolveURI` refuses what is left (a URI changed through a setter). Probed with 13 spellings, both ways, packed and unpacked: none loads the page without its sandbox. An empty document with the extension's principal is what an unpacked extension gives for any missing file.
  - Query and hash aren't part of the compared path. web_accessible_resources is an allow list and fails closed. Background pages aren't compared by path in a way that matters.
  - Not covered: case-insensitive file systems, trailing dots and 8.3 names, for unpacked extensions only.
- Weak leads: none fixed. Screencast that goes on in a privileged page: needs pause and resume on navigation. HtmlPreview.js without `usercontextid`: real by reading, but the container has to be passed down to the component. The others weren't looked at again.

## Found on the way

- `AddonTestUtils.promiseWriteFilesToDir` calls `PathUtils.makeDirectory`, which doesn't exist, so it throws for files in subdirectories (test code only, not changed).
- browser_ext_menus_targetElement.js times out in `independentMenusInDifferentTabs`, on s4-all as well.

## Tests (aclank, all headless)

- Final branch (7f31d7851258), build `exit 0`, no unexpected results: test_ext_sandbox_csp.js, test_ext_manifest_content_security_policy.js, test_ext_web_accessible_resources*.js, test_WebExtensionPolicy*.js; the three menus files of 5A7's patch in their original form; browser_styleeditor_filesave_original.js, browser_styleeditor_sourcemap_watching.js, browser_resources_sources.js, remote/webdriver-bidi/test/browser; Marionette test_system_access.py; the debugger's source map tests (23 files).
- The build before that, which differs in 5A7 (still in) and in a comment and two test entries of 5A8: devtools/client/styleeditor/test, devtools/shared/commands/resource/tests, devtools/client/shared/source-map-loader and performance-new (134 files); devtools/server/tests/xpcshell and remote/ xpcshell; all remote/ browser tests; Marionette test_execute_*.py, test_reftest.py, test_modal_dialogs.py, test_chrome.py; web platform reftests in css/CSS2/abspos. The only failure is browser_ext_menus_targetElement.js, as on s4-all.
- With the source changes taken out again (same tests), every new test fails: sandbox pages, arrow URL, linked file, profiler screenshots, both Marionette tests.
- Reproducers t1, t3, t5, t6, t7, t8 no longer work on the fixed browser (t4 neither, while 5A7 was in; it works again without it). The probe for ".." is ~/tmp/secaudit5/fe-fixed/repro/dotdot.py.
- Not run: wdspec tests (no geckodriver in the builds) and the Firefox MCP server itself.
