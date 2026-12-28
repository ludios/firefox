# TODO.perf.md: handoff for the performance work started 2026-12-25

Re-read this file after a compaction. Session file: `~/.claude/projects/-home-at-code-firefox-firefox/247124cd-8ec0-449b-9e72-a8541614a541.jsonl`.

## The task

The user wants performance improvements in `prime`, especially on 9950X3D / 9950X3D2 and on Windows 10 (clang-cl, PGO+LTO, `--enable-release`, haswell). Ideas from the user: text rendering, CSS and layout; Bugzilla reports of Chrome or Safari being faster; silly mistakes that nobody scanned for. Ask Astra (codex) and Neon (agy) for ideas, use subagents as needed, fix the good ones.

The user on building (2026-12-25 01:42): building and testing here is allowed, but "develop some confidence in your ideas and changes and don't do a fresh build every single time, i.e. consider batching some changes together; there's about 30 hours left". So until about 2026-12-26 07:00.

What the user really runs (from the PGO training commits): uBlock Origin, Dark Reader, `build/pgo/userContent.css` (`@font-face` with `local()`), Inter Display + PragmataPro Mono, `accessibility.force_disabled=1`, reduced motion, Safe Browsing off, `privacy.timezone_override`.

From the user's about:memory (2026-12-25): 14.4 GB resident over ~70 processes, many container tabs. Most memory: Amazon (up to 1.7 GB in one process; the user calls it "slow and bad but probably mostly amazon's fault"), an 851 MB media-amazon.com process, x.com, claude.ai, chatgpt.com, then GitHub, HN, Google, Reddit, Kagi, Fastmail. Main process 1.4 GB, of which 492 MB js-non-window with 259 MB of strings in one zone (odd, look into it). An `inference` process runs (`browser.ml.enable`). The user will attach Superluminal data; I asked for exports, a saved memory report, about:support text, the add-on list and what exactly feels slow.

The user wants this file committed (2026-12-25) and said the websites listed so far are safe to include. The GitHub repo is public, so ask before adding other websites or personal details.

**The user's limit on load (2026-12-25 03:38): don't build or start anything big while the load average is above 60 or more than 90 GB of RAM is in use.** The user had to kill our compilers by hand twice, at loads above 500. Everything heavy goes through these:

- `~/tmp/ffperf/gate` waits for both limits and lets one job pass every 10 seconds; `env.bash` and `bench/lib.mjs` use it. `env.bash` allows one `mach build` and two other `mach` runs (two builds and five runs on aclank) at a time, first come, first served. It adds `-j12`, because `mach build` takes the number of jobs only from `-j` or the mozconfig and else starts one per CPU.
- All jobs run in the systemd user slice `ffperf.slice` with `MemoryMax=36G`. Don't set `MemoryHigh`: it slows the compilers down in the kernel instead of stopping one, and each blocked one counts for the load average. After a reboot, set the limits again: `systemctl --user start ffperf.slice; systemctl --user set-property --runtime ffperf.slice MemoryMax=36G MemorySwapMax=2G TasksMax=20000`.
- `~/tmp/ffperf/watchdog` runs on both machines (log `watchdog.log`) and kills everything in the slice above a load of 300, as the user asked on 2026-12-25, or when RAM or swap is almost full; a subagent watches it. Start it again after a reboot: `systemd-run --user --unit=ffperf-watchdog -p Restart=always ~/tmp/ffperf/watchdog`.
- xclank stopped at 08:25:57 on 2026-12-25 for an unknown reason (nothing in the log). Since then, builds, tests and benchmarks run only on `aclank`; on xclank only small things like `win/check`.
- After a restart of the session, look for leftover processes with `ffperf` in their command lines and stop them.

## Setup (all outside Syncthing)

- **`aclank` also builds and tests** (since 05:50; much less load on the user's machine): `~/tmp/ffperf/rbuild NAME [BASE]` copies a working copy's source there and builds it (`FRESH=1` starts again from BASE's objdir; it gives changed files the current time, because with their own times objects of BASE that were younger than a change stayed, and b6 crashed), `~/tmp/ffperf/rtests NAME STREAM...` runs streams of `results/t/tests.sh` there (logs there in `~/tmp/ffperf/results/t/NAME-STREAM.log`). Its fonts differ, so reftests run on xclank. `toolkit/content/tests/chrome/test_autocomplete_with_composition_on_input.html` is flaky there, and `browser_appmenu.js` crashes in the PNG encoder at fractional scales, both without our changes too. Each stream has its own X server (`xt`) and a throwaway overlay of the copy. `wk main` (the build of batches 1 and 2) exists there too, to compare failures. `~/tmp/ffperf/tstat NAME` there shows the state of all streams, `/tmp/wptone.sh COPY LOGNAME DIR TEST...` runs single web platform tests (without `--no-pause-after-test`, `mach wpt` never ends with a single test). `results/t/cmp.sh` and `xcmp.sh NAME COPY TEST...` compare single tests between builds.
- **`at@guest1` too** (since 10:15): a VM with 14 CPUs and 28 GB; `HOST=at@guest1` in front of `rbuild` and `rtests`. One build and three test runs at a time; tests with AddressSanitizer need up to 18 GB each and made it unreachable for three hours, so run them in one lane with `systemctl --user set-property --runtime ffperf.slice MemoryMax=15G MemorySwapMax=0`. The memory isn't Firefox's: each process that ends starts an `llvm-symbolizer` of 1.6 GB for the leak checker, and the reftests of WPT restart browsers all the time. Without one (a stub in front of it in `PATH` and no `dist/bin/llvm-symbolizer`; errors are still found, without names), a lane with two WPT processes needs 8 GB. `~/tmp/ffperf-wk/lim` on aclank doesn't limit `mach`, since `env.bash` moves it to a scope of its own: three such lanes made aclank unusable for 25 minutes on 2026-12-26, until the watchdog ended the slice. When the VM thrashes, it doesn't even answer pings, but comes back by itself after about 40 minutes. A build with PGO and LTO: `~/tmp/ffperf/rpgo NAME` (`mozconfig-pgo`). Its Nix couldn't fetch some toolchain paths, so they are in `~/tmp/ffperf/nixstore` there, and `wk` lays them over `/nix/store`.
- ESLint, Prettier and tsc: `~/tmp/ffperf/eslint/node_modules`, linked into `~/tmp/ffperf-land` (`node_modules/.bin/eslint FILES`).
- Whole-browser benchmarks run on `aclank` (CPUs 0-7,16-23, `bench.lock`; both halves have 32 MB of L3 there; the other half is noisy because of builds and tests): `~/tmp/ffperf/send-bin NAME` copies a build, `ssh aclank 'cd tmp/ffperf/bench && flock ../bench.lock node ab.mjs pages 5 base=../bin/base/firefox new=../bin/NAME/firefox'`.

- `~/tmp/ffperf-src`: the baseline (`prime` before this work) with its objdir `obj-perf`. Don't edit it.
- `~/tmp/ffperf-dev`: the build of batches 1 and 2. All other working copies are reflinked copies of it (`cp -a --reflink=always`, 20 seconds) in `~/tmp/ffperf-wk/NAME`, and `~/tmp/ffperf/wk NAME CMD` mounts one at `~/tmp/ffperf-dev`, so that its objdir works.
- Build: `~/tmp/ffperf/wk NAME taskset -c 8-15,24-31 bash ~/tmp/ffperf/env.bash ./mach build > LOG 2>&1`. Tests: the same with `NONET=1` in front (own network, so that test servers don't fight over ports) and `./mach mochitest --headless ...`; `~/tmp/ffperf/results/t/b3-tests.sh` is an example.
- `~/tmp/ffperf-land`: `prime` plus the finished commits with their final messages, on branch `land`; `b7` has the next batch. `~/tmp/ffperf/land.sh` commits `prime..land` here one by one, with the patch recipe from AGENTS.md.
- Subagents (the user said on 2026-12-25 that more Opus 5.6 subagents are fine where they get things done faster and no less accurately): brief in `~/tmp/ffperf/AGENT-BRIEF.md`; each has its own working copy and commits there; review their commits, collect them in a batch, build, test and measure that, then land. Started 2026-12-25 02:33: `stylo` (cascade data rebuilds, custom properties, querySelectorAll), `gccc` (GC marking, cycle collector), `xray` (Xrays, proxies, bindings), `parent` (session store, clones, SQLite, Sync), `alloc` (mozjemalloc, locks, Windows flags), `gfx` (WebRender, text), `layout` (reflow, unlanded upstream patches), `ext` (WebExtension APIs and browser chrome with thousands of tabs).
- Benchmarks hold `flock ~/tmp/ffperf/bench.lock` and run on CPUs 0-7,16-23; builds and tests run on 8-15,24-31.
- Profiling: `node bench/prof.mjs OUT.data BIN load PAGE` (see its first line), then `bench/incl.sh OUT.data "Isolated Web Co" N REGEX`. Only the baseline has frame pointers.
- `~/tmp/ffperf/env.bash CMD`: runs CMD with nixpkgs' Firefox toolchain (clang 23.1.6, rustc 1.99.1), through the gate. The mozconfigs are opt, no LTO/PGO, `-g1`, tests on, haswell; only the baseline's has `--enable-profiling`.
- `~/tmp/ffperf/win/check -s NAME FILE...` compiles C++ files of a working copy for Windows with clang-cl (needs the 2 GB of Microsoft's headers that are in `win/vs`; the user knows and may want them deleted).
- xclank is itself a 9950X3D. Pin benchmarks to one CCD: CPUs 0-7,16-23 or 8-15,24-31 (check which has the 96 MB with `/sys/devices/system/cpu/cpu0/cache/index3/size`).
- Benchmark harness: `~/tmp/ffperf/bench/ab.mjs` (usage in its first line; `suites.mjs` has the suites, `lib.mjs` the BiDi driver and the profile with uBO, Dark Reader and userContent.css). Saved pages: `~/tmp/ffperf/pages/`.
- Outside ideas: prompt `~/tmp/ffperf/ideas.prompt`, answers `astra.md` and `neon.json` (`jq -r .response`) there.

## The raw capture, with callers (since 2026-12-25 02:45)

The user's `.slp` file is decoded in `~/tmp/ffperf/slp/`: `python3 q.py` (usage without arguments) answers self, inclusive, callers, callees, tree and thread questions, `python3 jank.py parent|tab|PID MINMS` lists the longest stalls. Kernel symbols come from Microsoft's symbol server. The capture is private: only function names, times and counts may go into notes and commits.

What it shows (987 s of CPU in 821 s; parent process 435 s, GPU process 113 s):

- **Session store**: `IOUtils::WriteJSON` stringifies the whole session on the parent's main thread, about 500 ms per save every 15 s, 26 s in total; by far the worst stall of the UI (subagent `parent`). Workaround: `browser.sessionstore.interval`.
- **Sync's tabs engine** uploaded all tabs 77 times, each time with a favicon lookup per tab (15 of the 27.5 s of the places.sqlite thread), about 0.3 s on the main thread, and 0.1 s in the payload trimming. Fixed in `ffperf-dev` ("Sync: remember the favicons...", "Sync: write large lists of open tabs less often", "payload: ...").
- **Cycle collector**: 57.6 s, 18% of all tab main threads; in three processes about half of the main thread (subagent `gccc`).
- **An extension** put one huge value into IndexedDB about once a second: 21 s of cloning in the extension process, 33 s on the parent's IndexedDB IO thread (where `ComputeCrc32c` came from). It saved the favicon of each tab twice.
- **Extension API calls** answered by the parent: 27.5 s (subagent `ext`).
- PeekMessage 28 s in the parent, mostly the kernel's message hooks (subagent `alloc`).
- Layout, style and painting together are only about 10% of the tabs' main threads.

## THE USER'S OWN PROFILE (Superluminal, 13.5 min of real browsing on their Windows PGO build, all processes; screenshots received 2026-12-25 02:21). Use this to prioritize

Milliseconds, exclusive / inclusive. Main threads of all processes together: 408 s in `DoExecuteNextTaskOnlyMainThreadInternal`.

- GC marking `GCMarker::markCurrentColorInParallel` 47170 / 50912 (half on main threads; 11291 calls, max 59 ms)
- `ComputeCrc32c` 20883 (batch 2 fixes it); `snappy::RawCompress` 2489; `sqlite3VdbeExec` 1509 / 28458
- allocator: `je_free` 14697 / 18615, `je_malloc` 11285, `moz_arena_malloc` 4960 / 6503, `MutexImpl::lock` 2865 / 6748, `unlock` 1664, `RtlEnterCriticalSection` 2373, `RtlLeaveCriticalSection` 1627
- `Gecko_Element_GetSubtreeBloomFilter` 11946; `Servo_SelectorList_QueryAll` 5141 / 16101, `QueryFirst` 2345 / 5596
- cycle collector: `CCGraphBuilder::BuildGraph` 3045 / 36869, `JS::TraceChildren` 11479 / 23873, `NoteXPCOMChild` 7558, `NoteJSChild` 6680, `TraverseRoots` 2373 / 15602, `EventListenerManager::MarkForCC` 5176 / 11014, `nsCCUncollectableMarker::Cleanup` 1283 / 14020, `CallbackObject::Trace` 4932, `WeakMap::fixGrayMappings` 4085, `WeakMap::traceMappings` 3966 / 9288, PtrInfo `HashTable::changeTableSize` 2316 / 7042, `NoteWeakMapping` 1863 / 5228, `UnmarkSkippableJSHolders` 849 / 5275
- `serde ... serialize<TabsRecordTab, ByteCountWriter>` 8440 / 8544 (Sync's tabs engine measuring sizes)
- maybe session store: `js::Stringify` 5550 / 18843, `WriteStructuredClone` 2494 / 14917, `ReadStructuredClone` 1200 / 13931, `LZ4_compress_fast_extState_fastReset` 6592, `encoding_rs pack_stride` 3047 / 5448
- Xrays: `js::Proxy::get` 1914 / 28262, `ProxyGetPropertyByValue` 3891 / 18588, JSXray `getOwnPropertyDescriptor` 4772 / 7743, DOMXray 3796 / 8770
- style: `recalc_style_at` 1014 / 34684, custom property map `eq` 1530 / 8203 (`value::eq` 4147 / 6618), `CascadeData::add_styles` 1592 / 4298
- `StyleSheetList_Binding::DOMProxyHandler::get` 3135 / 6094; `nsWrapperCache::GetWrapper` 3321; `XPCWrappedNative::CallMethod` 440 / 10051
- WebRender: `FrameBuilder::build` 508 / 16036, `SceneBuilder::build_all` 1854 / 6562, `DlStores::apply` 3296
- kernel without symbols: ntoskrnl 0x411D24 13703, 0x3F7D6A 6930, `ExpInterlockedPopEntrySList` 5419, 0x2BBDAF 4466, 0x411EA6 4388

## Status (2026-12-26 06:30)

The hashes here are those since the messages got `Co-Authored-By:` lines, late on 2026-12-28. Everything built, tagged (up to `bien-2026-12-28.2`) or measured before that has older ones: look for the commit with the same subject on `prime-pre-reword-20261228` (from the rebase of 2026-12-27 on) or `prime-pre-rebase-20261227` (before it, e.g. `bien-2026-12-25.1`).

**Landed on `prime`**: 38f92996f932^..ee19e0ef633b (batches 1 and 2, 21 commits), df341d2d2c52^..f86b0c6f987f (batches 3 and 4, 29 commits), 04814408a5db..47ef391162fb (batch 6, 17 commits), 8b6862e27c38^..1b00dd41d738 (batch 7, 31 commits), 38b30816c61a^..f74665a015af (batch 8, 26 commits), d3a00dd51e2c^..2d729041d4d2 (batch 9, 22 commits), 198455734c59^..42c3551bf9c6 (6 commits), 9202b0b51fcb^..9b77e7c88392 (batch 10, 13 commits), 7ce2f4045d4f^..858a907d2121 (batch 11, 13 commits), fee709811647^..41432672bf55 (corrections of batch 11, 11 commits). Corrections of a review were not reviewed again.

**Builds from 38f92996f932 to f74665a015af have a use-after-free, fixed in 4fadd76f7f49**: the Cache API removed its actors from a list inside of a `MOZ_DIAGNOSTIC_ASSERT` that only Release builds skip, so tabs could crash when a worker that had used `caches.open()` ended. No other assertion with a side effect depends on the release channel (checked twice, with different scripts). None of our test streams had run the Cache API's tests; since then, a build with AddressSanitizer (`mozconfig-asan`, copy `n9-asan` on guest1) runs a much wider set (`results/t/asant.sh` there): batch 9 passed 750,000 mochitest and 190,000 web platform checks without a report. The final state (41432672bf55, copy `fin-asan` on guest1) passed 669,250 checks of `layout/style`, 7,454 of `layout/generic` and `layout/base`, 60,731 of the caches and IndexedDB, 51,349 web platform checks (`/tmp/asant8s.sh` there: grid, tables, flexbox, text, floats, view transitions, pseudo-elements, cssom, cascade, selectors), 21,159 of DOM, custom elements and shadow DOM, and the random comparisons of batch 11 (949,000 style checks, 3,000 grids, 9 runs of `lfz` over 6 families of layouts, 260 pages with text) without a report. The tab strip's tests ran only in part, for lack of audio and memory.

- Batch 1: no Nightly diagnostics, profiling options or hang monitor (the user decided on 2026-12-25: like Release, without PHC); allocator settings of Release; SSE4.2 CRC-32C; dirty page modifier; pending input checks on Windows; Sync's favicon lookups, payload trimming and upload rate.
- Batch 2: WebRender display list stores, ::before/::after (upstream's own since the rebase, bug 2107203), curly quotes, first font, cssText, selector lists, getPropertyPriority, mutation observers, TransformWhiteSpaces.
- Batches 3 and 4: tab switches and moves with thousands of tabs, `tabs.query`, lazy browsers with a shared prototype, huge reallocations in place, no native message after each event, fewer message hooks, occlusion tracker, no memory telemetry, refresh driver (bug 2107148), flex (bugs 2081928, 2081933), JSON.stringify (bug 2101118), no math errno on Windows.
- Batch 6: IndexedDB serializes a value once, grid row pass (bug 2108810), scrolling metrics, cascade data kept when rules change in a new sheet, custom property comparisons, Bloom filter in the element, conduits indexed by target, `word-break: break-all`, and corrections of batches 3 and 4 (drop position after a tab move, uncovered windows, partial commits of huge allocations).

- Batch 7: the session store writes the session in slices and keeps the JSON of lazy tabs, Sync's Base64, caches for gets through Xrays and named properties (14 commits), structured clones, mozjemalloc (GetTickCount64, biased arena mutexes), incremental cascade data, elements of DOM lists in JIT code, wrappers of live CSS rules and the modules of live windows kept out of the cycle collector's graph, cheaper weak maps there, shorter GCs that follow up on it, two corrections for style sharing and repeated sheets.

- Batch 8: Glean records nothing while no ping can be sent (pref `telemetry.fog.recording`), and `glean_disable_upload` also without `MOZ_TELEMETRY_REPORTING`; the disk cache's eviction; the tab strip with thousands of tabs (6 commits); lazy tabs with less memory and a faster start (5 commits); IPC (9 commits, see below); the address bar's history search (3 commits). A debug build of it reports nothing that a debug build of upstream doesn't.

IPC, from the ready events of the capture (each one is a thread that wakes up another): 23% of all wake-ups were writes to IPC pipes.

- On Windows, every message took two writes, because its first segment had 64 bytes, and the I/O thread of the sender wrote the second one after a wake-up of its own. Now one write per message, most messages in one segment, no completion packets for calls that succeed at once, 64 KB pipes. Benchmark: `~/tmp/ffperf/ipcbench` (`run.mjs` on Linux, `chrome.js` through Marionette on Windows). In the Windows VM, a single message of 100 bytes and its answer 259 -> 160 µs, 3 KB 255 -> 172, 30 KB 440 -> 302, and the CPU time of the I/O threads for that less than half (107 -> 45, 112 -> 43, 316 -> 136 µs). No change on Linux.
- The popup of an extension told all loaded tabs of the window several times that the UI resolution may have changed.
- Each mouse move sent a second message to the GPU process, for wheel transactions that can't exist most of the time.
- Background tabs asked the parent before each idle period (40,000 times in 14 minutes), also with 30 free CPUs. The timer against starvation there never worked since bug 1629064.

The address bar with 110,000 pages in the history: each search scans all of them; a third of its time in the capture was reading the database again from the disk, because the connection's cache held 2 MB. Now 64 MB (released after 60 s without a search), and the comparison skips to the next possible match 8 bytes at a time: 182 -> 84 ms on xclank, 620 -> 200 ms on aclank (`~/tmp/ffperf/urlbench`), 700 -> 180 ms in the Windows VM with the cache alone. What is left: the join with `moz_openpages_temp` (20%) and the second scan that looks inside of words.

**Batch 9**: style sheets with many custom properties (atom lookups, no reference counts for names in declaration blocks, no lookup of `--x` among the known properties), ASCII atoms to UTF-8, `Append()`, two finds of the comparison with Chrome (letter spacing, `[class*=]`), a bug fix for `lh` after a web font loads, and ten commits for the browser's UI with thousands of tabs.

- Reading all 17,800 style rules of GitHub, as Dark Reader does: `cssText` 25 -> 15.7 ms, `selectorText` 9 -> 4.3 ms, `style.cssText` 14.5 -> 10 ms; `insertRule()` of a rule with 959 variables 0.42 -> 0.34 ms.
- The UI with 7,000 lazy tabs, longest block of the main thread before and after, in ms: "List all tabs" opens 1107 -> 110-126 and closes 155 -> 13; context menu of a tab 67 -> 46, with all tabs selected 323 -> 78; window activated 117 -> 55-61; second window opens and closes 156 and 137 -> 88 and 69; a video enters and leaves fullscreen 443 and 570 -> 204-232 and 210-252; title change 11 -> 3; 1,000 tabs into a group 893 -> 225, ungrouping them 1025 -> 260; closing 300 tabs to the right 369 -> 85-108; closing all duplicates 282-347 -> 79-98; Firefox View the first time 280 -> 248, again 183 -> 117. Not fixed: selecting all tabs, a new theme or DPI (250-525 ms).
- Two decisions in it: with more than 200 tabs, rows of "List all tabs" are empty until they are nearly in view (so screen readers don't find them before), and "Close duplicate tabs" compares URLs as text.

**Batch 10**: corrections of the reviews of batch 9; letter spacing (18% faster); microtask checkpoints without a loop over all zones; `delete` on a small object without a hash table; and the cost of a frame in which little changes, which was 5-10 times that of Chrome in the headless comparison:

- The text runs of text frames that didn't change are pushed again instead of being drawn again: 13-41% fewer instructions of the main thread per frame on saved pages of Claude and Wikipedia.
- Clip chains: one hash table, and no allocation for a chain that exists already.
- Not landed: partial updates of the display list for pages with CSS anchor positioning (bug 1988032). A class change on GitHub's code view takes 9.5 -> 5.0 million instructions per frame with it (2.7 -> 2.0 ms), ChatGPT gains nothing. Each check of it found new cases that paint wrong pictures, and the last review also a crash when a scroll container goes away. Patch, review and fuzzer: `~/tmp/ffperf/shelved/rdl-anchor*`.

**Batch 11**: two corrections of batch 10 (kept text could appear in the wrong color or place after an offscreen picture was taken, as in a view transition, or after another line took over some of the text; so don't use a build of batch 10 without it), and the scenarios of the comparison with Chrome in which style and layout were several times slower. Milliseconds per change in a small and a ten times larger document:

- A cell changes in a table: diff 0.69 -> 0.03 and 7.2 -> 0.09, fixed layout 0.25 -> 0.01 and 2.4 -> 0.03, automatic layout 0.35 -> 0.18 and 3.5 -> 1.7 (it measures all cells of the column again).
- An item of a grid changes: 0.27 -> 0.06 and 2.6 -> 0.41 (Mayank Bansal's patches of bug 2103803, not landed upstream).
- `:has()`: a class of the body that affects few elements 0.76 -> 0.06, a complex argument 265 -> 23; random class changes on MDN 47 -> 21 µs, adding and removing a div on ChatGPT 25 -> 6.5 µs. Fixes two bugs of upstream on the way: shadow hosts (bug 2049752), and anchors of the descendants of a changed element.
- StyleBench -3.9%, Speedometer 3 and the saved pages no change; the 220 security fixes that landed between the batches cost nothing measurable in Speedometer 3 either.
- Compared with fresh layouts and styles in random documents (`~/tmp/ffperf/ld/lfz`, `~/tmp/ffperf/sdiff`), and tested in a debug build.
- The reviews found three bugs of batch 11 that these comparisons had missed, fixed in fee709811647^..41432672bf55, so don't stop at 858a907d2121: a grid item with an aspect ratio kept its size when `justify-items` changed; `:has(.x:empty)` and `:has(.x:not(:visited))` missed changes, the second one also in upstream for links outside of `:has()`; a block that stops being a BFC, together with a float deep inside of it. The comparisons now cover links (`links=1`) and grids with aspect ratios (`~/tmp/ffperf/sdiff/chk/gf2.mjs`). Neither of them sees quirks mode with `:hover`, or the display list.
- Pictures of random pages with text after random changes (`~/tmp/ffperf/rtfuzz/run.sh BUILDS SCENES SEED LANE`: two builds in lockstep, then each difference against a fresh layout): 2,000 documents with 14 changes each. In every difference, the build of batch 9 was wrong and the final state agreed with a fresh layout, e.g. text beside `::first-letter` with mixed directions that ran out of its box. No build with a known mistake in the kept text was at hand, so it isn't proven that this finds such mistakes; the check in 40fff7a4c598 is stronger, but older than its two corrections.

**A regression that was in `prime` from 198455734c59 to 40fff7a4c598**: the slices that free old styles had a short timeout, so they ran between the tasks of a busy page and took the idle time in which the cycle collector prepares its work (Speedometer 3: +2 to +4%). Fixed in 9b77e7c88392. Lesson: compare each batch with the one before in Speedometer 3 before landing it, `ab.mjs sp3` with the lock held for the whole comparison, because single runs differ by up to 10% while other jobs run.

**Builds with other options**, on aclank: `-march=znver5` instead of haswell makes StyleBench 2.4% faster, Speedometer 3 and the pages show no clear change, and such a build runs only on Zen 5; `RUSTC_OPT_LEVEL=3` instead of 2 changes nothing.

**Found in upstream while testing batch 11, not fixed**: retained display lists leave a wrong picture in about 2% of random table documents (a removed cell can leave the row group's background behind); an incremental layout differs from a fresh one in about 6% of random documents; `:host(:has(.x))` misses changes in the light tree; `@scope (...) to (...)` misses invalidations; `:has(.x:only-child)` misses an added sibling (matching sets the flag for edges, but the invalidation map has the selector under `NTH`); a `:has()` with `:is(.x, linearGradient):first-child` missed an update in quirks mode (seed 25 of `sdiff`, not reduced).

The array spread and `Array.from` got faster in a patch of 180 lines, but nothing in the capture would gain from it: `~/tmp/ffperf/shelved/js-spread-at-once.patch` (bug 2069741). `toLowerCase`, `localeCompare`, `super()` and `Promise.all` are slower than in V8, but take nearly no time in the capture.

Dark Reader, the user's own fork: 10 live pages take 12.6 s of CPU without it, 31.1 with the released version, 21.7 with the fork. Three patches for the fork, not applied: `~/tmp/ffperf/dr/for-fork/`.

Idle background tabs are fine: 18 loaded pages use 2% of one core in total, spread over their own scripts (`bench/idle.mjs`).

Another session fixes security findings on `prime` and uses the same machines and scripts, with working copies `sec-*`; don't delete `ipc` or `b9` on aclank while it runs.

**Windows**: a complete Windows build without LTO/PGO links without source changes and runs in the VM (`ai-notes/Testing a Windows build in winvm.md`). Dragging a window can stop timers in the parent for up to a second after the system menu was open: the first native callback of the move loop gets lost (a trace shows the loop starting at 78 ms and timers standing still until 932 ms). 65b66ae0d5af (no native message after each event) isn't the cause: gaps of 700 ms or more in 9 of 49 drags with it, 8 of 31 without it, 4 of 48 in the official Nightly. Upstream's problem, not fixed.

The extension that wrote one huge IndexedDB value about once a second is fixed in its own checkout.

Tests that fail or should be skipped on purpose since batch 1: `browser_test_feature_jstracing*` (no execution tracer), telemetry's `test_UserInteraction_annotations.js` (no hang monitor), PHC and DMD tests.

Tests that fail on aclank with and without this work, always or sometimes:

- Window sizes and positions: `browser_1446343-windowsize.js`, `browser_ext_windows*.js`, `browser_ext_windows_size.js`, `browser_multiselect_tabs_move_to_another_window_drag.js`, `test_lock_orientation_with_pending_fullscreen.html`.
- `browser_bug1620341.js`, one run in three: after DOM fullscreen, the tabs' close buttons can stay hidden until the next tab change, because `_updateCloseButtons` can measure the tabs while the toolbox is still collapsed. A real bug and small; not fixed.
- `browser_switchTab_across_user_context.js`, `browser_tab_label_during_restore.js`, `browser_memory_distribution_telemetry.js`; the two `browser_startup*_mainthreadio.js` need a packaged build.
- Without audio: `browser_TabUnloader.js`, `browser_ext_tabs_audio.js`, `test_findbar.xhtml` (hangs).
- Web platform tests: container-for-cue.html (timeout), word-break-break-all-004.html, first-line-bidi-002.html and nine bidi reftests (fonts); under load, IndexedDB's key_invalid. Seen only with batch 6, but probably unrelated: idbobjectstore-rename-store (key generator; twice under load, never in 30 runs alone; upstream's metadata lists the same failure as intermittent) and transaction-inflight-worker-terminate (once, while 22 GB were being read from the disk).
- `browser_UITour.js`, in unchanged builds too. `browser_drag_tab_group_overflow.js`: four checks off by 1.2 pixels (probably the X server without a window manager). IndexedDB's web platform tests time out in changing files when the disk is busy (10 s limit). In a debug build under load, `test_ext_native_messaging_concurrent.js` (30 s limit).
- In debug builds, also of upstream without our changes (`base-dbg` on guest1): a leaked nsThread (Glean's `glean.mps`, 456 bytes), and the assertions "Out-of-flow frame got reflowed before its placeholder" (address bar), "eBlur should be handled", "Adding a child where we already have a child" and "non-authorised load". Debug tests need a `fix-stacks`; `~/tmp/ffperf/mozbuild/fix-stacks/` has a stand-in that changes nothing.
- On guest1, for lack of fonts: `test_rule_insertion.html`; three gtests of font fallback are skipped.
- In debug builds, once under load: `MOZ_DIAGNOSTIC_ASSERT` "OriginInfo mutation without dirty flag on disk" (dom/quota/DirtyTrackingAutoLock.cpp, from bug 2068220). A race in upstream's code; no bug report found.
- `mach mochitest --timeout-as-pass` with tests of two flavors in one run: the chrome tests' browser starts and does nothing, because the harness asks for `redirect.html&timeoutAsPass=true`. Run each flavor on its own.
- css-values on aclank and guest1: `ch-unit-*`, two `calc-size()` tests in the last digit, `vw` applied to `border-top-width` by one pixel.
- Without the updater (`--disable-updater`): the address bar's `browser_interventions.js`, `browser_picks.js`, `browser_suppressTips.js`, `browser_general.js` and `browser_glean_telemetry_*_tips.js`. Without network: `browser_MLSuggest_integration.js`. Without a handler for `ftp:`: xpcshell's `test_protocol_swap.js`, `test_providerHeuristicFallback.js`, `test_search_suggestions.js` in `browser/components/urlbar/tests/unit`; `test_quickaction_telemetry.js` there crashes on purpose, because a chrome: URL of the browser is missing.
- xpcshell: telemetry's `test_PrefsBackup*`, `test_PingSender`, `test_TelemetryReportingPolicy`, `test_TelemetrySend`, `test_OHTTP`, `test_HealthPing`; gtests: `Lockstore*`. `browser_477657.js` and `browser_bookmarks_show_in_folder_virtualized.js` fail sometimes; `browser_test_prevent_default_touchmove.js` only when its whole directory runs.
- Without audio also `browser_media_wakelock*.js`, `browser_delay_autoplay_cross_origin_*.js`, `browser_suspend_videos_outside_viewport.js` in `layout/base/tests/browser`.

### Measured so far (batches 1 and 2 against the baseline, on aclank, no PGO)

**Speedometer 3: -15.2% +-0.9%** (82.0 -> 69.5 ms), no subtest slower. StyleBench -4.3%. Loading with uBlock Origin and Dark Reader, CPU time: Wikipedia -19%, a GitHub file -36%, GitHub's home page -21%, ChatGPT -11%, HN -5% (batch 1 alone: -9%, -19%, -3%); Claude, old Reddit and The Verge no clear change. CRC-32C 0.6 -> 12.7 GB/s.

Batch 3 against batch 2: Speedometer 3 -0.3% (noise); loading Wikipedia -19% +-10, ChatGPT -14% +-10, others no clear change.

Tab switch with 7000 tabs 23.2 -> 2.4 ms; moving 50 tabs with an extension 170 -> 38 ms.

Batch 7: Speedometer 3 2470 ms (baseline) -> 2091 (batch 6) -> 1987 (batch 7), sums of all subtests, medians of six rounds; the geometric mean of the subtests -18.2%, none slower. Loading pages with uBlock Origin and Dark Reader, CPU time of all processes against the baseline: Wikipedia -25%, HN -18%, ChatGPT -30%, Claude -10%, GitHub's home page -25%, old Reddit -36% (noisy), a GitHub file and The Verge no clear change; against batch 6, no clear change. StyleBench -12.5% (dynamic media queries -37%). Xrays: global name 440 -> 3-6 ns, method call 223 -> 26 ns; filling a new `<style>` with 20 `insertRule()` on GitHub 5.4 -> 0.35 ms, removing a sheet 4.6 -> 0.5 ms.

**Final result, with the user's kind of build** (PGO and LTO, on Linux; batch 11 before its corrections, with `--enable-lto=cross`, against the state before batch 1 with the user's mozconfig; `~/tmp/ffperf/results/fin/pgo-*.json` on aclank): Speedometer 3 **-21.8% +-4.1**, every subtest faster (Observable Plot -41%, Svelte -38%, WebComponents -35%); StyleBench **-13.6%** (dynamic media queries -42%). CPU time for loading saved pages with uBlock Origin and the user's fork of Dark Reader: a GitHub file -39% (noisy), GitHub's home page -28%, old Reddit -21%, Wikipedia -19%, ChatGPT -18%, HN -17%, The Verge -43% (noisy), Claude no clear change. The corrections and security fixes after that build change nothing: Speedometer 3 +0.7% +-5, StyleBench 346.5 -> 346.4 billion instructions. A build with PGO and LTO paints the same as one without, in 800 random pages. A change of the font size of all text: GitHub -63%, its home page -67%; restyling everything: GitHub -50%, HN and Wikipedia -12%.

**The security fixes of the other session (337 commits up to 9b46fa677db3) cost nothing measurable**, compared with the last commit of this work (41432672bf55), without PGO (`bin/b12` and `bin/fin2`, `results/fin2/` on aclank): Speedometer 3 +0.2% +-0.9, StyleBench 344.9 -> 345.1 billion instructions, no clear slowdown in loads and restyles of the saved pages. Three Speedometer tests with 2-3% more time run the same number of instructions (`bench/spi.mjs`); jQuery's count varies too much to tell. Changing the width of the GitHub file takes about 1% more instructions (0.1 ms).

With the released Dark Reader 4.9.135, loading the GitHub file takes either 0.8 or 3-4 seconds of the content process, in every build: depending on the order in which the style sheets arrive, it makes all its style sheets several times, with the same result. So the minimum of three loads says nothing about Firefox. The user's fork doesn't do that (`DR=~/tmp/ffperf/dr/dr-fork.xpi` for `ab.mjs`, `/tmp/ghlate.mjs`).

**With the user's own build options, batch 7** (PGO and thin LTO, `pgo-base` against `pgo-b7`): Speedometer 3 -20.2% (geometric mean, all subtests faster); StyleBench -8% (dynamic media queries -40%, the rest unchanged); loading pages, CPU time: ChatGPT -22% +-14, Claude -24% +-17, GitHub's home page -23% +-13, Wikipedia, HN, old Reddit about -10 to -20% with more noise than that.

Don't delete `~/tmp/ffperf/profiles/run-*` or `tabsui-*` while something runs: these are the profiles of running browsers.

## Second round (2026-12-27): regular browsing in a new capture, and Chromium's source

Session file: `~/.claude/projects/-home-at-code-firefox-firefox/ae2103b2-bf80-4031-b134-1d60d3d7bfb9.jsonl`. The user asked for a score closer to Chrome's in Speedometer 3.1 "but without messing anything up", and for general work on what the new capture shows.

**The capture** (`~/tmp/ffperf/slp2/q.py`, usage without arguments; private like the first one) turned out to have no run of Speedometer in it, only browsing: tabs' main threads 138 s, parent's main thread 193 s. Worth a new capture with a run in it.

**Against Chrome** (159, Linux, PGO and LTO, GPU, without add-ons, `results/x/gpu2.json` on aclank): Chrome 45.0; Firefox with batch 14 42.95, and 41.9 with the user's `userContent.css`, so 4.6% and 6.9% behind. Before it (batch 11's build, another day): Chrome 42.8, Firefox 38.8 and 37.3, 9.5% and 13% behind. Firefox takes longest in comparison in Angular (+26%), Backbone (+22%), React-Redux (+15%), React and Svelte (+13%), mostly in the synchronous part; it is faster in TipTap, chartjs, CodeMirror and WebComponents. What is left is spread thin; none of the reviews of Chromium's source (two of DOM and layout, one of the JS engine, one of the browser process, one by Astra) found one thing worth more than 1%.

**uBlock Origin costs 5.4% of Speedometer's score, Dark Reader nothing** (28.4 → 26.9; `~/tmp/ffperf/dr/who.mjs`): jQuery +35%, ES5 and ES6 +27%, Backbone +6%. It observes all changes of the DOM. On Firefox's side, that is reading `addedNodes[i]` through an Xray (5% of the time outside of the cycle collector in the jQuery suite) and the transient receivers of removed nodes (7%). In the capture, these are at most 0.7% and 0.0% of the tabs' main threads, so nothing was done.

**Batch 14**: 126667d114ff..f30f0682ba4a (42 commits)

Speedometer 3.1 with GPU, 8 rounds, time: -5.5% ± 0.3 without PGO (score 28.3 → 29.9), -6.0% ± 0.5 with PGO and LTO (39.95 → 42.58), faster in every round. The largest parts: TipTap -42% (only with fonts like the user's Inter), Nuxt, Next, ES6 and Svelte -7%, jQuery and ES5 -6%, Perf-Dashboard -5%; nothing is slower beyond the noise.

- Text: the word cache also serves fonts with rules that involve spaces, like Inter: Speedometer's TipTap -42%, Next -4%, Nuxt -3%. Compared with whole runs: `~/tmp/ffperf/hbtest/shapefuzz.mjs` (`shapeall.sh` for all installed fonts, `synth.sh` for fonts made to have such rules). Words that depend on their neighbours cost extra, which first made Charts-chartjs's tooltip 16% slower (lines full of airport codes like "(ATL):", in Inter Display because `userContent.css` hides Arial and Helvetica), so `mExtraShaping` limits that. `wordbench.mjs` there measures layout and canvas text by case, `fit.py` the costs: 0.1 µs per character, nothing more per call. An estimate of 0.75 µs per call, from HarfBuzz alone, had led to a limit that made things worse.
- DOM: event dispatch visits only the targets in the path that have something to do; `innerHTML`'s fast path copies the attributes of repeated start tags; shorter ways to create text nodes, to set `class` and into the purple buffer; the functions that invalidate styles no longer take an atomic borrow in release builds (`borrow_assert_main_thread`, as upstream does in other places; debug builds check it). jQuery, ES5 and ES6 -3 to -4%, all of Speedometer about -1%.
- Windows (built and checked in the VM, not measured, not tried with a game controller): the main thread is woken by an event instead of a posted message, one system call for all modifier keys, no pen lookup or `DefWindowProc` for each mouse move, no polling for gamepads without one, fewer calls to the taskbar.
- Mouse moves over a page cost the parent 10-13 µs instead of 66-77: `PresShell::GetFrameForMouseMove` remembers the region where the remote browser is hit. If something in the browser's window over a page doesn't get its mouse events, look there first; debug builds assert that hit testing agrees.
- Disk cache, network messages, visited links, `tabs.query()`, session store writes, Places' semantic history: small things from the capture.
- WebRender keeps freed picture textures for five seconds (pref `gfx.webrender.picture-texture-retention-ms`).
- `JSON.parse` -4 to -9% for lists of similar objects, +5% for objects with thousands of different names.
- From upstream, not landed there yet: D348201 (line segmenters, c74b6736d52b), D313030 (style changes with transitions, 75d08afb5733). When upstream lands them, drop ours in the rebase.

**Follow-ups to batch 14**: bf03858dd16d^..e7f8466a871b (15 commits), a08c8becf8ea^..4e81f69d1e88 (6 more, from the reviews of the first ones) and 8eb05adfd63b^..7992ea0cdb8a (9, from GPT's reviews of all that, which came later), from the reviews and from what looking into their findings led to. Speedometer without PGO against batch 14: +0.1% ± 0.5 with all of them (6 rounds), so no change.

- The word cache got texts wrong in fonts with certain rules. The fonts of `mkfonts.py` had never gone through the word cache, because they had no `kern` feature: HarfBuzz then kerns by itself and flags every glyph. They have one now. `mkrand.py SEED COUNT OUTDIR` makes fonts with random rules, and `randfuzz.mjs BIN DIR` compares texts in them with whole runs (3,000 fonts take a minute and a half; also with `EXPAND=1` for the first and `LETTERS=abc WORDLEN=8` for the second). `BIN` is a build with the checks, whose source is `~/tmp/ffperf-wk/f14v`. In an hour, these found what 600,000 texts in real fonts hadn't shown. Each case is a feature in `test_words_and_spaces.html`. The fuzzer missed one case that a reviewer found by thinking: a rule replaces a space, another looks at it, and a third hides that by giving all spaces the same glyph (or, with `ROUNDTRIP=1`, the usual one again). `mkrand.py` makes such rules now, and 1 in 250 of its fonts showed the bug. With the final build, there is no difference in 5,000 of the new random fonts nor in the 3,907 that `shapeall.sh` uses. HarfBuzz's flag alone doesn't tell such rules from kerning with a space, and refusing all kerned words made TipTap 17% slower (24199177a02b, corrected by 4e81f69d1e88). So `gfxFont::CanReplaceGlyphWithSpace` looks whether a feature that is on by default can turn a glyph into the space. Then there is no difference in 5,000 fonts of `ROUNDTRIP=1` either, where 1 in 1,000 had one. A page that turns on such a feature itself isn't covered: `pnum` does that in Inter, though without a rule that looks at the space in between. A test font needs a `kern` feature too, or its words never come from the word cache. `wordbench.mjs` didn't show that, so run Speedometer after changes to `DependsOnSentinels`. `spaceback.py FONT...` lists real fonts with such rules: only Playpen Sans.
- Three of the causes are flags that HarfBuzz 15.2.0 doesn't set. The fixes are in `gfx/harfbuzz/*.patch`, which `mach vendor` applies again (since a08c8becf8ea; before, it refused our `moz.yaml`). `ai-notes/Rebasing prime onto upstream.md` says when to drop them. The one for reverse chaining is ours; HarfBuzz's main branch still had the bug on 2026-12-28.
- The user's `layout.css.system-ui.enabled=false` kept all built-in style sheets out of the memory that processes share, since 2022: 1.1 MB and 4-7 ms of CPU time per content process. Built-in sheets now ignore the pref. For the same reason, debug builds with this pref crashed at startup.
- Extensions that call `suspend()` on a `StreamFilter` lost data of the response (23 of 64 in the new test), or got "stop" while the filter was suspended, so that their last `write()` threw; also if `ondata` ran a nested event loop. After `close()` on a suspended filter, the channel never finished, nor did it if the extension's process died right after `suspend()` or `disconnect()`. The parent's side of a filter lives in the page's process, so a test that wants to delay it has to block that one.
- `Report-To` headers: expired groups are all removed, numbers are clamped, long headers aren't kept.

**Bugs of upstream found on the way.** Fixed here: a response loses data when a `StreamFilter` disconnects at the wrong moment (`webRequest.filterResponseData()`; a race, 305 of 320 responses with an added delay of 20 ms); a division by zero for `Report-To` endpoints of weight 0, and reports without an endpoint; an empty absolutely positioned box counts as overflow after some changes; a wrong dirty rectangle in scroll frames with borders. Not fixed: partial updates of the display list paint something wrong in 2% of the fuzzer's documents, which are extreme on purpose; debug builds assert in layout for a `<dialog open>` in a `<details>` ("Out-of-flow frame got reflowed before its placeholder"); a box anchored to a scroller stays behind if that can't scroll sideways anymore (`retained-dl-anchor-2.html` in `l1-anchor.patch`); flex layout marks frames as modified while it measures them, so that pages like HuggingChat rebuild the whole display list while text streams in; `CacheFileIOManager::DoomFileByKeyInternal` reads the key after the removal; the first native event of a drag gets lost (patch in `results/x/`, see below).

**Rejected**, with numbers in `~/tmp/ffperf/results/x/rejected-*.md`, patches beside them:

- JS engine: `has` traps of proxies from ICs (works, passes all tests, 44 → 4.6 ns, but ±0 in Speedometer and in the capture), other Ion thresholds, a larger filter for JIT hints, other nursery sizes, arguments objects.
- Freeing dead objects at once in `nsCycleCollector::FreeSnowWhite`: its repeated passes look quadratic, but there are never more than 6. A quarter of the main thread in the jQuery suite goes there (not in the measured time) because the purple buffer has up to 2.2 million entries when a page is never idle.
- Partial updates of the display list on pages with CSS anchor positioning, second attempt (ChatGPT, GitHub), and comparing the rects of frames only at the next paint (HuggingChat): see `rejected-l1.md`. Also there: not rebuilding the items of other scrollers that can't overlap the change, which takes 10% (HuggingChat) and 6% (mail) of the main thread's time per frame away while hovering. The fuzzer found no wrong picture, but it doesn't notice either when descendants that are sticky or animated are ignored, which is wrong. A fuzzer that does is what's missing.
- An arena for DOM nodes (-0.7% ± 0.4, but 31,000 more page faults per run) and keeping chunks of the nursery (no gain): `~/tmp/ffperf/chromecmp/dom/dropped/`.
- One notification for each dispatch to the main thread: saves no native event. Gecko events from the first callback of a native loop on (fixes the lost event of a drag: gaps of 238 → 56 ms): then scripts also run in every short native loop of IME, OLE and accessibility, which nobody has tested.
- Bodies of responses sent to the child from the background thread: main thread 3.2 → 1.1 ms for 10 MB, nothing for small ones.
- Upstream's patches for the end points of transitions (no gain, and wrong with "Zoom text only"), counters (bug 1897782), text fitting (bug 2089278) and D317307.

**The rig since then**: `hq CMD` queues builds and benchmarks of all sessions first come, first served (`-b` for benchmarks, which go to the end of the queue while the machine is busy; `-p` to retry a failed build next), `tq COPY STREAM...` runs correctness tests on xclank, one after another, with the build from aclank. `tests.sh` takes the mozconfig from the copy's objdir; before, `mach gtest` built everything again. Commands for `ssh aclank '...'` run in zsh: an unquoted glob without a match is an error, and `$v` isn't split into words, so pipe a script into `ssh aclank bash -s` instead. Two test runs "passed" without having started because of this: check that a log has the number of tests. `dbgbuild` builds what is on aclank: run `rbuild` before it after a change on xclank. `failcmp.py LOG...` lists the failures of a run that no run of unchanged prime had. Debug builds found two mistakes that release builds and 600,000 compared text runs didn't show, both assertions without a wrong result in release builds (glyphs copied over others, and the `selected` attribute of a repeated start tag), so run the new tests with one before landing. A single plain mochitest keeps the browser open until a timeout of 370 seconds; add a second one (`b13/t1.sh COPY.t NAME TEST...`). `mach gtest` builds everything again in the `.t` copies on xclank, which have no object files, so run it on aclank. Headless mochitests there sometimes lose the focus for good ("Unable to restore focus, expect failures and timeouts"), with old builds too; run them again before looking for a cause.

Tests that fail now and then, on a fast idle machine more often, because they need two bookmarks to be added in different milliseconds: `test_async_transactions.js` (test_copy) and `test_keywords.js` (test_deleteKeywordMultipleBookmarks) in `toolkit/components/places/tests/unit`. `test_FinderIterator.js` (test_parallel_starts) compares counts that depend on the machine's speed. All three fail on `prime` before batch 14 as well.

## Candidates

### From Astra, Neon and Bugzilla

All checked. The last ones: the declarations of a block are read in order in linear time, property names are looked up without SipHash, and deferred style data is freed in slices of a millisecond (bug 2108892); 198455734c59^..a03a1ffda254.

Measured and too small to bother with (at most 0.2% of the main thread on real pages, or already in the tree): bugs 2107007, 2038966, 2093751, 2013749, 2045455, 2100255, 2079371, 2105662, 2094898; use counters, `HasCharacter`, `gfxHarfBuzzShaper`'s language lookup, `PlaceTopBottomCenterFrames`, rayon's ScopeFifo, `rule.cssRules`, `mozglue/misc/SSE.h`, a shared CascadeDataCache for user-origin sheets. Upstream works on bugs 2100794 and 2102950.

Still open:

- `privacy.timezone_override` (the fork's own) turns off JIT inlining of Date getters.
- Control Flow Guard, stack cookies, and the Spectre mitigations in the parent and extension processes: security decisions, see the questions below.

### Measured: live Amazon search page (logged out, uBO + Dark Reader, baseline build; `~/tmp/ffperf/prof/amazon-search.data`), share of the page's main thread

- 9.9% `Servo_StyleSet_FlushStyleSheets`: `CascadeData::rebuild` from scratch, mostly once per frame from the refresh driver. Idea: leave gaps in `source_order` so that inserting a sheet in the middle or appending rules to a sheet can be done incrementally (matching sorts by source_order anyway).
- 21.9% in mutation observer callbacks, 15% through Xray wrappers (Dark Reader / uBO content scripts).
- 6.2% malloc/free, of which 4.1% is arena mutex lock + unlock (mozjemalloc has no thread cache).
- 3.4% `PropertyDeclarationBlock::to_css` (Astra 1), 3.2% `Servo_SelectorList_QueryFirst` (Astra 3).

**How the user's build differs from Mozilla's**: with a plain `MOZ_PGO=1` and `--enable-lto`, `mach build` compiles Rust (Stylo, WebRender: 9% of the time of tabs in the capture, 24% of the GPU process) without PGO, does no inlining between C++ and Rust, and uses thin LTO; Mozilla's Windows builds use `=cross` for both, full LTO and context-sensitive PGO (bug 2105717). Since "mach build: use PGO for Rust code with --enable-lto=cross", `ac_add_options --enable-lto=cross` in the mozconfig gives Rust a profile too, and `MOZ_PGO_CS=1` adds the second training run. Needs a clang and a rustc with LLVM versions that fit together; tested only on Linux. On aclank, medians against `pgo-b7` (batch 7 with the user's options), with other jobs running: cross: StyleBench -6.7% (-5.6% for the fastest rounds), restyling saved pages -7 to -10%, loading them -2%, Speedometer 3 -3% (+1.5% for the fastest rounds, so noise). Context-sensitive on top (and `--enable-rust-simd`, which the user's build lacks): StyleBench -3.8%, Speedometer 3 -8% (-2% for the fastest rounds), so no clear gain over cross. Builds: `pgo-b7`, `pgo-b7x-cross`, `pgo-b7x-cs` in `bin/` on aclank, made with `rpgo` on guest1; `/tmp/pgo3.sh` compares them. Worth repeating on a quiet machine. Rust without LTO in instrumented builds saves 21 GB of RAM and 14 of 65 minutes. The training corpus itself is fine: functions that it never runs have only 0.6% of the capture's time (`~/tmp/ffperf/pgo/cov.py`).

### Left from the comparison with Chrome

`~/tmp/ffperf/chromediff-p` on aclank (`run.mjs`, `cmp.mjs`): 572 small scenarios for style, layout, painting, DOM, JS and storage, final state against Chrome, one run each on a busy machine. The median of Firefox's time is 1.1 times Chrome's; 253 scenarios are faster than in Chrome, 118 take more than twice as long, 28 more than four times. The largest gaps for documents of a realistic size: 5,000 custom highlights (44 times), a changed text in blocks with `::first-letter` and `::first-line` (24), `:has()` with sibling combinators (21), `measureText` (8), `Promise.all` (6), `getBoundingClientRect` or `getComputedStyle` after each of many changes (2-5; bug 2099998), typing in a paragraph of 10,000 characters (4). Frames while scrolling take 2 ms against 0.2, since display lists are rebuilt.

### Own

Not tried yet, none of them measured as big: collisions in the lookup cache of Xray wrappers; the address bar's join with `moz_openpages_temp` and its second scan of the history; larger first segments for some more IPC messages (`message-metadata.ini`); fewer listeners for each lazy tab; a quit that waits for a session save in progress; threads of media playback that wake up without work; reference counts of `UrlExtraData` in declarations; atomizing strings; a bulk copy for `[...nodeList]`; Stylo's rule cache for elements with a `style` attribute; `IdleTaskRunner`s that starve on a busy page; freeing the style data whose release was deferred when memory gets low.

`NS_IsMainThread` and `malloc_init` are calls, not inlined.

Measured on live chatgpt.com (baseline build): 64% of the page's main thread, about 4.9 s, is in Dark Reader's MutationObserver callbacks, mostly uncached Xray lookups and `cssText`.

Profile queries: `bench/pq.py FILE.data --self N --incl N --grep RE --callers RE --callees RE --under RE`.

## Rejected or already fine

- From the comparison with Chrome: reshaping only the changed part of a long paragraph (200+ lines, and shaping is 0.09% of the capture), a lighter path for margin collapsing (0-4%, `~/tmp/ffperf/ld/margin-light.patch`), a cache for `var()` across elements (nothing on saved pages), restyling descendants for an inherited color (at most 0.2% of the capture).
- Mozilla's patches for bug 2099998 (`getBoundingClientRect` doesn't lay out unrelated scrollers, 20-24% less time in Speedometer 3's NewsSite): large and behind prefs of Nightly; wait until upstream turns them on.
- A pref to keep Firefox on the cores that share one L3 cache: the user doesn't want it (2026-12-25), has Process Lasso and a 9950X3D2 (96 MB on both CCDs). On xclank (9950X3D, `lavd`, other jobs running), Speedometer 3 took 12% less time on the 96 MB CCD than on all cores, 6% less on the other one (`bench/topo.mjs`).
- FontFaceSet work, line breaking (except for curly quotes), mutation receiver filtering: at most 0.2% on real pages.
- From the reviews of the landed commits: Sync may show an outdated favicon for a background tab until it is used again; WebRender captures of older builds can't be replayed; comments and docs that say "Nightly" for the diagnostics are left alone, to avoid conflicts with upstream.
- WebRender: a clip tree with fewer hash tables (correct, but 300 changed lines for less than 0.1% of CPU; `~/tmp/ffperf/shelved/`). The GPU process' busy wait in `WaitForFrameGPUQuery` (2.9 s in the capture) needs a fence on Windows; skipped. Display lists are rebuilt completely while scrolling by upstream's design.
- A thread cache in mozjemalloc: hardly faster than the biased mutex (batch 7), needs an atomic operation per free to stay as strong against double frees, holds memory. Mozilla works on one (bug 1980064).

## Notes

- Better code in Chromium or WebKit may be copied (`~/cloned/chromium-src`, `~/cloned/WebKit`; the user, 2026-12-25), only from BSD-licensed files, with their copyright notice, in a file of its own.
- The user's list of extensions is private: don't name any in Firefox commits or here, except uBlock Origin and Dark Reader.
- Don't close a browser that has thousands of lazy tabs with WebDriver BiDi's `browser.close`: it removes the tabs one by one, and each one loads first, in a process of its own (200,000 threads on aclank on 2026-12-25).
- `tab.setAttribute("image", ...)` doesn't reach an extension's `favIconUrl`. For many tabs with favicons, start with a generated `sessionstore.js` with `image` in each tab (`~/tmp/ffperf/tst/measure.mjs`); this also takes seconds instead of minutes.

## Questions for the user

- Control Flow Guard, stack cookies and the Spectre mitigations cost time; turning any of them off is a security decision.
- `widget.windows.window_occlusion_tracking.enabled=false` as an experiment; context-sensitive PGO (`--enable-cs-profile-generate`) as a build option.
