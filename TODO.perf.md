# TODO.perf.md: handoff for the performance work started 2026-12-25

Re-read this file after a compaction. Session file: `~/.claude/projects/-home-at-code-firefox-firefox/247124cd-8ec0-449b-9e72-a8541614a541.jsonl`.

## The task

The user wants performance improvements in `prime`, especially on 9950X3D / 9950X3D2 and on Windows 10 (clang-cl, PGO+LTO, `--enable-release`, haswell). Ideas from the user: text rendering, CSS and layout; Bugzilla reports of Chrome or Safari being faster; silly mistakes that nobody scanned for. Ask Astra (codex) and Neon (agy) for ideas, use subagents as needed, fix the good ones.

The user on building (2026-12-25 01:42): building and testing here is allowed, but "develop some confidence in your ideas and changes and don't do a fresh build every single time, i.e. consider batching some changes together; there's about 30 hours left". So until about 2026-12-26 07:00.

What the user really runs (from the PGO training commits): uBlock Origin, Dark Reader, `build/pgo/userContent.css` (`@font-face` with `local()`), Inter Display + PragmataPro Mono, `accessibility.force_disabled=1`, reduced motion, Safe Browsing off, `privacy.timezone_override`.

From the user's about:memory (2026-12-25): 14.4 GB resident over ~70 processes, many container tabs. Most memory: Amazon (up to 1.7 GB in one process; the user calls it "slow and bad but probably mostly amazon's fault"), an 851 MB media-amazon.com process, x.com, claude.ai, chatgpt.com, then GitHub, HN, Google, Reddit, Kagi, Fastmail. Main process 1.4 GB, of which 492 MB js-non-window with 259 MB of strings in one zone (odd, look into it). An `inference` process runs (`browser.ml.enable`). The user will attach Superluminal data; I asked for exports, a saved memory report, about:support text, the add-on list and what exactly feels slow.

The user wants this file committed (2026-12-25) and said the websites listed so far are safe to include. The GitHub repo is public, so ask before adding other websites or personal details.

**The user's limit on load (2026-12-25 03:38): don't build or start anything big while the load average is above 60 or more than 90 GB of RAM is in use.** The user had to kill our compilers by hand twice, at loads above 500. Everything heavy goes through these:

- `~/tmp/ffperf/gate` waits for both limits and lets one job pass every 10 seconds; `env.bash` and `bench/lib.mjs` use it. `env.bash` allows one `mach build` and two other `mach` runs at a time, first come, first served. It adds `-j12`, because `mach build` takes the number of jobs only from `-j` or the mozconfig and else starts one per CPU.
- All jobs run in the systemd user slice `ffperf.slice` with `MemoryMax=36G`. Don't set `MemoryHigh`: it slows the compilers down in the kernel instead of stopping one, and each blocked one counts for the load average. The limits are set with `--runtime`, so set them again after a reboot.
- `~/tmp/ffperf/watchdog` (user unit `ffperf-watchdog`, log `watchdog.log`) kills everything in the slice above a load of 300, as the user asked on 2026-12-25; a subagent watches it.
- After a restart of the session, look for leftover processes with `ffperf` in their command lines and stop them.

## Setup (all outside Syncthing)

- Whole-browser benchmarks run on `aclank` (idle, CPUs 0-7,16-23 have 96 MB of L3 there too): `~/tmp/ffperf/send-bin NAME` copies a build, `ssh aclank 'cd tmp/ffperf/bench && flock ../bench.lock node ab.mjs pages 5 base=../bin/base/firefox new=../bin/NAME/firefox'`.

- `~/tmp/ffperf-src`: `git clone --shared` of this repo, branch `perf`, objdir `obj-perf`. Edit and build there; commit onto `prime` here with the patch recipe from AGENTS.md.
- `~/tmp/ffperf-dev`: second clone, **the one with all the work**, one local commit per logical change; build it with `MOZCONFIG=/home/at/tmp/ffperf/mozconfig-dev` set. Logs: `~/tmp/ffperf/build-dev2.log`. `ffperf-src` is now only the baseline's objdir.
- Subagents (the user said on 2026-12-25 that more Opus 5.6 subagents are fine where they get things done faster and no less accurately): brief in `~/tmp/ffperf/AGENT-BRIEF.md`; each has a reflinked copy of `ffperf-dev` in `~/tmp/ffperf-wk/NAME`, and `~/tmp/ffperf/wk NAME CMD` mounts it at `~/tmp/ffperf-dev` so that the objdir works. They commit there; review their commits, cherry-pick into `ffperf-dev`, then move them to `prime`. Started 2026-12-25 02:33: `stylo` (cascade data rebuilds, custom properties, querySelectorAll), `gccc` (GC marking, cycle collector), `xray` (Xrays, proxies, bindings), `parent` (session store, clones, SQLite, Sync), `alloc` (mozjemalloc, locks, Windows flags), `gfx` (WebRender, text), `layout` (reflow, unlanded upstream patches), `ext` (WebExtension APIs and browser chrome with thousands of tabs).
- Benchmarks hold `flock ~/tmp/ffperf/bench.lock` and run on CPUs 0-7,16-23; builds and tests run on 8-15,24-31.
- Profiling: `node bench/prof.mjs OUT.data BIN load PAGE` (see its first line), then `bench/incl.sh OUT.data "Isolated Web Co" N REGEX`. Only the baseline has frame pointers.
- `~/tmp/ffperf/env.bash CMD`: runs CMD with nixpkgs' Firefox toolchain (clang 23.1.6, rustc 1.99.1) and `~/tmp/ffperf/mozconfig` (opt, no LTO/PGO, `-g1`, `--enable-profiling`, tests on, haswell).
- Build: `cd ~/tmp/ffperf-src && bash ../ffperf/env.bash ./mach build > ../ffperf/build.log 2>&1`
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

## Status (2026-12-25 04:45)

Done: baseline build, ideas from Astra and Neon, Bugzilla research, profiles of real pages, batches 1 and 2 (built, tested, measured). Subagent `gfx` is finished; `xray`, `alloc`, `parent` and `layout` work and report commits, which I review and collect; `stylo`, `gccc` and `ext` are paused since the restart at 04:58, to keep the load down.

- **Landing**: `~/tmp/ffperf-land` (branch `land`) has the finished commits with their final messages on top of `prime`; `~/tmp/ffperf/land.sh` commits them here one by one. They wait for the comparison of the font reftests with the baseline. Then `review-commits c5ebe668a3f3..<last>` for everything.
- Not on `land` yet: the Xray commits (`git log --grep -i xray` in `ffperf-dev`; squash the fixups, bug 2075624, D329223), waiting for jit-test and jstests.
- **Batch 3**: `~/tmp/ffperf-wk/b3` (branch `b3`): `ffperf-dev` plus the four tab switch commits (`layout`) and the six commits of `alloc` (huge reallocations in place, no native message after each event, fewer message hooks, occlusion tracker, no memory telemetry). Four of those contain Windows code that was never compiled; `alloc` tries a cross-compile check (`~/tmp/ffperf/win/check`).
- **The extension** that wrote one huge IndexedDB value about once a second is fixed and committed in its own checkout.
- In progress: `parent` session store (only stringify what changed), `ext` tab strip caches and extension APIs, `gccc` garbage and cycle collector, `stylo` rebuilds, `layout` IndexedDB clone, JSON.stringify, flex and grid, `alloc` per-thread malloc cache.

The user decided on 2026-12-25 that this Nightly should have the diagnostics of Release, without PHC.

### Measured so far

Loading with uBlock Origin and Dark Reader, CPU time on aclank, 7 rounds: Wikipedia -19%, a GitHub file -36%, GitHub's home page -21%, ChatGPT -11%, HN -5% (batch 1 alone: -9%, -19%, -3%); Claude, old Reddit and The Verge no clear change. StyleBench -4.3%. Xrays: global name 440 -> 3-6 ns, method call 223 -> 26 ns. CRC-32C 0.6 -> 12.7 GB/s. Tab switch with 7000 tabs 23.2 -> 2.4 ms.

## Candidates

### Batch 1: things the user's build pays for because the milestone is `a1` (NIGHTLY_BUILD), which release Firefox doesn't have

Read in the code on 2026-12-25, not measured yet:

- `memory/build/Globals.h` `OPT_POISON_DEFAULT ALL`: every free() memsets the whole allocation (release: first 256 bytes, `SOME`).
- `build/moz.configure/memory.configure` `replace_malloc_default`: every malloc/free goes through an indirect table.
- `js/moz.configure` `enable_profiling` -> MOZ_PROFILING -> frame pointers in C++ and Rust, `-Oy-` on Windows; also needed by DMD (`toolkit/moz.configure` `dmd_default`).
- TRAP: `xpcom/base/nsDebug.h` turns on `MOZ_THREAD_SAFETY_OWNERSHIP_CHECKS_SUPPORTED` (a thread check in every AddRef/Release) for NIGHTLY_BUILD && !MOZ_PROFILING, so turning off profiling alone could make things slower.
- `moz.configure` `MOZ_DIAGNOSTIC_ASSERT_ENABLED`, `js/src/util/DiagnosticAssertions.h` `JS_CRASH_DIAGNOSTICS`, `js/src/gc/BufferAllocator.cpp` `PoisonAlloc` (whole buffer instead of 256 bytes).
- `tools/profiler/public/ProfilerLabels.h` `SHOULD_CREATE_ALL_NONSENSITIVE_LABEL_FRAMES` and the background hang monitor (MOZ_ENABLE_BACKGROUND_HANG_MONITOR).
- `PHC.cpp`: 16 MB PHC area; `--enable-phc` is on by default and useless without a crash reporter (the user's mozconfig disables it).
- `CycleCollectedJSRuntime.cpp` `CHECK_SINGLE_ZONE_JS_HOLDERS`, `GECKO_TRACE_ENABLE`, execution tracing, Rust `gecko_nightly` feature (webrender display list check).
- Not on: `JS_GC_ZEAL` (debug only), extra nursery poisoning (pref off).

### From Astra (numbers as in astra.md), to verify and measure

1 `PropertyDeclarationBlock::to_css` builds the full longhand set of `all` for each serialization; 2 invalid first font (userContent.css `local("-")`) defeats `gfxFontGroup::ComputeRanges`' fast path (own profile of Wikipedia: `GetFirstValidFont` = 0.9% of all CPU, about a tenth of reflow); 3 querySelectorAll with a list of `[attr]` selectors (Dark Reader, uBO); 4 `LeaveMutationHandling` AutoTArray moved into nsTArray; 5 `TransformWhiteSpaces` checks Unicode context at every space; 6 `InsertRuleFontFace` extracts descriptors before the reuse check; 7 insertRule into an uncommitted sheet makes everything FullyInvalid; 8 `style[i]` + getPropertyValue is quadratic; 9 mutation receivers get all callbacks; 10 `rule.cssRules` of a leaf rule allocates; 13 `PlaceTopBottomCenterFrames` always traverses; 14 MaxAscent + MaxDescent; 16 empty font cleanup runnable; 17 getPropertyPriority without important declarations; 20 canvas color hashing.

### From Neon, not in Astra's list (to verify)

1 clang-cl lacks `-fno-math-errno`, LTO backend gets `-mcpu=x86-64` on Windows, Rust opt-level 2; 2 CFG / stack cookies (security trade-off: ask); 6 `privacy.timezone_override` (the fork's own) disables JIT inlining of Date getters; 7 Spectre mitigations still on in the extension and parent processes (security: ask); 8 `ContentChild.cpp` purges jemalloc's dirty pages in foreground processes; 10 no shared CascadeDataCache for user-origin sheets (userContent.css, uBO); 11 `local()` faces bypass UserFontCache; 12 use counter `LOCK OR` per parsed declaration, Glean locks in `gfxFontCache::Lookup`; 13 webRequest / content script batch; 16 `mozglue/misc/SSE.h` doesn't presume AVX2 under clang-cl; 18 HasCharacter takes an RWLock per character for web fonts; 20 `gfxHarfBuzzShaper` language lookup per call; 22 rayon ScopeFifo for 1-node restyles.

### Measured: live Amazon search page (logged out, uBO + Dark Reader, baseline build; `~/tmp/ffperf/prof/amazon-search.data`), share of the page's main thread

- 9.9% `Servo_StyleSet_FlushStyleSheets`: `CascadeData::rebuild` from scratch, mostly once per frame from the refresh driver. Idea: leave gaps in `source_order` so that inserting a sheet in the middle or appending rules to a sheet can be done incrementally (matching sorts by source_order anyway).
- 21.9% in mutation observer callbacks, 15% through Xray wrappers (Dark Reader / uBO content scripts).
- 6.2% malloc/free, of which 4.1% is arena mutex lock + unlock (mozjemalloc has no thread cache).
- 3.4% `PropertyDeclarationBlock::to_css` (Astra 1), 3.2% `Servo_SelectorList_QueryFirst` (Astra 3).

### From Bugzilla (subagent read the causes in the checkout; numbers are from the bugs)

1 bug 2108810: grid regression of 2026-12-18, extra measuring reflow (`nsGridContainerFrame::ComputeIntrinsicISize`), Buzzfeed first paint 190 -> 303 ms; `d/2108810-fix.diff` applies, or pref `layout.css.grid-intrinsic-sizing.measure-bsize`=false. 2 bug 2067590: `ContentChild::RecvNotifyProcessPriorityChanged` undoes `moz_set_max_dirty_page_modifier(4)` (= Neon 8), about 5% on Windows style tests; D322240 applies. 3 bug 2086182 (Windows): `PuppetWidget::HasPendingInputEvent` for every parser token; set `content.sink.pending_event_mode` to 0. 4 bug 2107007: `ScopeRootCache` inline in each matching context (18% on a :has() test). 5 bug 2108892: `drop_deferred_style_data` drops 20,000 styles in one idle task. 6 bug 2107203: ::before/::after cascades without `content`, D353949. 7 bug 2038966: `ModifyDeclaration` copies the block before knowing that anything changed. 8 bug 2101118: JSON.stringify reserve, D348657. 9 bug 2093751: `[Priority=mediumhigh]` on 4 PNecko messages. 10 bug 2013749: check for :has() before `prev_sibling_element()`. 11 bug 2095510: curly quotes go to ICU4X; D344605, D344606. 12 bug 2045455: early return in `process_sibling_invalidations`. 13 bug 2100794: D348201. 14 bug 2102950: URL classifier, 5-6% on navigation, backed out upstream. 16 transitions: bugs 2100255, 2079371. 17 bug 2105662: D352304 custom property enumeration. 18 bug 2094898: D344126. 20 bugs 2081928, 2081933. Dropped ones are listed in the subagent's report only.

Build idea for the user: bug 2105717 added context-sensitive PGO (`--enable-cs-profile-generate`, `build/moz.configure/lto-pgo.configure`); upstream saw 11% on two Windows style tests. Needs a second instrumented build and training run.

### Own

- `ComputeCrc32c` 1% of all CPU while loading Wikipedia (IndexedDB values, snappy framing): software table where SSE4.2 has an instruction. `NS_IsMainThread` and `malloc_init` are calls, not inlined.

Measured on live chatgpt.com (baseline build): 64% of the page's main thread, about 4.9 s, is in Dark Reader's MutationObserver callbacks, mostly uncached Xray lookups and `cssText`. Dropped because they are <= 0.2% on real pages: FontFaceSet work, line breaking, mutation receiver filtering.


Profile queries: `bench/pq.py FILE.data --self N --incl N --grep RE --callers RE --callees RE --under RE`.

## Rejected or already fine

- FontFaceSet work, line breaking, mutation receiver filtering: at most 0.2% on real pages.
- WebRender: a clip tree with fewer hash tables (correct, but 300 changed lines for less than 0.1% of CPU; `~/tmp/ffperf/shelved/`). The GPU process' busy wait in `WaitForFrameGPUQuery` (2.9 s in the capture) needs a fence on Windows; skipped. Display lists are rebuilt completely while scrolling by upstream's design.
- A biased mutex for the main thread's arena: no gain in the second round of the microbenchmark.

## Notes

- Better code in Chromium or WebKit may be copied (`~/cloned/chromium-src`, `~/cloned/WebKit`; the user, 2026-12-25), only from BSD-licensed files, with their copyright notice, in a file of its own.
- The user's list of extensions is private: don't name any in Firefox commits or here, except uBlock Origin and Dark Reader.
- Don't close a browser that has thousands of lazy tabs with WebDriver BiDi's `browser.close`: it removes the tabs one by one, and each one loads first, in a process of its own (200,000 threads on aclank on 2026-12-25).
- `tab.setAttribute("image", ...)` doesn't reach an extension's `favIconUrl`. For many tabs with favicons, start with a generated `sessionstore.js` with `image` in each tab (`~/tmp/ffperf/tst/measure.mjs`); this also takes seconds instead of minutes.

## Questions for the user

- Control Flow Guard, stack cookies and the Spectre mitigations cost time; turning any of them off is a security decision.
- `widget.windows.window_occlusion_tracking.enabled=false` as an experiment; context-sensitive PGO (`--enable-cs-profile-generate`) as a build option.
