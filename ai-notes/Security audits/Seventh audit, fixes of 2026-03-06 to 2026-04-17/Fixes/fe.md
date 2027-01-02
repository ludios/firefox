# fe: front end

Working copy `~/tmp/ffperf-wk/s6-fe`, branch `sec`, 9 commits on 3b41efbb3730. Scripts of the trials: `~/tmp/secaudit7/fixes/fe-run/` (`r/` holds the audits' reproducers, with the browser's path as argument).

"Trial" below means: on xclank, in a copy of the unfixed optimized browser with the changed JS files put in, and in the unfixed browser next to it. "Old code" means: the new tests on aclank in `s6-fe-unfixed`, a copy of my build with the JS of 3b41efbb3730 put back.

## 6B3: fixed (693dc084dcd8)
PromptUtils and the Notifications page of the settings use convertToDisplayIDN. Trials a1.py and a2.py: unfixed 0 dialogs for the proxy `::1`, and the list of sites throws; fixed 1 dialog, "The proxy moz-proxy://::1:30724 is requesting…", and both sites are listed. New tests testProxyAuthPromptIPv6 and test_ipv6_site fail with the old code.

## 6B4: fixed (d1cc4e1b5cd3)
CombinedProvider treats the four extension policies as one when it merges sources. New test fails with the old code (ExtensionInstallAllowlist of the weaker source survives). p1.py and p2.py put both sources into one file, so they can't show the fix.
Left alone: WindowsGPOParser merges HKEY_CURRENT_USER and HKEY_LOCAL_MACHINE by name as well, and macOSPoliciesParser the managed and the system preferences. Only administrators can write any of these, and combining e.g. a block list for the machine with an allow list for some users by group policy is legitimate.

## 7A1: fixed (ab9fdfadf39b), and a bug found on the way (f0340a705959)
popup-menu.py: unfixed gives the permission to other.example.org, fixed to site.example.com. Second commit: in split view, the menu of the unselected tab's bar was about the selected tab (split-popup-menu.py). New tests for both fail with the old code.

## 7G1, 7G2: fixed (bcdf4b8843ba)
t-dialog-click.py, t-split-click.py, t-dialog-filter.py: unfixed the first click is accepted, fixed only a later one. New tests for both fail with the old code.

## 6A6: fixed (6a321adf921c)
potd.py: a dark picture stays "dark", and createImageBitmap gets an image element with moz-remote-image: instead of a blob. Pictures up to 24 MB were tried: they take seconds on the overloaded xclank (a 2 MB one 0.5 s, unfixed below 0.1 s), because the picture travels as a data: URL. SVG pictures, which failed before ("light"), work now. The changed test fails with the old code.

## 6A2: fixed (f180941a21b4)
t2-opensearch-icon-parent.py: unfixed decodeSize/rescaleIcon run in the parent and the site's own bytes are shown in the address bar's menu; fixed neither. test_opensearch_icon.js fails with the old code.
Left: the migration of old settings to version 12 (SearchSettings.#migrateTo12) and moz-extension: icons still use decodeSize in the parent; icons stored before the fix stay raw until the engine is updated.

## 6A1: fixed (b2984a5a107e previews, e2b9fe258509 manifest icons)
t1-images-in-parent.py: the tooltips have moz-remote-image: instead of data: URLs. preview.py: response panel, also for SVG without a size and a broken image. t4-manifest-icon.py: the icon is requested without the default container's cookie; manifest-variants.py: icons from other sites, without a size, in data: URLs and broken ones. The changed tests and the new container test fail with the old code.
Not run: the jest snapshot of ManifestIconItem (edited by hand, no node_modules here), and the debug assertions about the CSP of chrome: pages (nsContentSecurityUtils.cpp; the lists were only compared with the pages by reading).

## Same kind, left
- about:debugging shows the favicons of a remote device's tabs as data: URLs (client/aboutdebugging/src/middleware/tab-component-data.js); only when debugging another device.
- The font previews of the inspector and of the network monitor are data: URLs that the content process makes; only a compromised one could send something else.
- The comment in RemoteImageProtocolHandler.cpp "Only the icons of declarative push notifications name a principal" isn't true: link-preview-card.mjs does too.

## Tests (aclank, build `s6-fe` of e2b9fe258509, `exit 0`)
- s6-fe-final: the 16 browser test files that I added to or changed: no failures. s6-fe-finalx: xpcshell of toolkit search and enterprise policies, policy search engine, extension search overrides, Picture of the Day: no failures.
- Wider runs with states shortly before the last one (later only tests and ImageTooltipHelper.js changed): s6-fe-own, s6-fe-xpc, s6-fe-search (search, address bar, preferences search), s6-fe-dev (application, netmonitor images, inspector tooltips and fonts, web console network), s6-fe-rest (telemetry of the address bar, preferences/permissions, prompts, image/test/browser). What failed there because of the change was adapted and passes in s6-fe-final.
- What else failed also fails with the old code (s6-fe-unfixed-own, s6-fe-unfixed-env): drag and drop without a display (browser_search_engineList_enterprise, browser_search_engine_reorder, browser_searchbar_openpopup, browser_searchbar_dragdrop, 5 or 6 of browser_glean_telemetry_engagement_*), browser_search_subdialogs_within_preferences_4, browser_search_within_preferences_2, browser_glean_telemetry_abandonment_tips, browser_application_panel_open-links, browser_mozicon_file. Two xpcshell tests need the updater that this build lacks (test_appupdateurl, test_appupdatepin; not run with the old code).

The scratch browser `fe-run/ff` and `s6-fe-unfixed` are deleted; scripts that name `fe-run/ff` need another path.
