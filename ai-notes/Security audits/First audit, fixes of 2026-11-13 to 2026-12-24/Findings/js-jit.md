# js-jit

Code read at HEAD d126de8347ce (branch `prime`). Everything about arm, arm64, loong64, riscv64, mips64 and 32-bit x86 comes from reading only: the shells are x86-64 without simulators.

## Findings

None confirmed or likely.

None of the group's fixes is currently backed out. Only the test of bug 2089584 was reverted (6a8b271cc2b6); its fix is still in Ion.cpp, and the reverted test exits normally on js-dbg here. Bug 2102307 was backed out once and relanded.

Bug 2104737 landed as "Part 1" and no Part 2 is in this base. I found no other wrong zero shift, so I can't say what Part 2 is; look for it at the next rebase.

## Weak leads

1. `CallIRGenerator::tryAttachCallHook` (js/src/jit/CacheIR.cpp) is the only stub in `CallIRGenerator` that copies the caller's arguments without the `argsLength() > JIT_ARGS_LENGTH_MAX` check that bug 2089816 (fe51dd174a21) added to its siblings `tryAttachCallNative` and `tryAttachBoundNative`. A bound function or callable proxy called with 376..65534 arguments gets a Baseline stub that copies them all with no stack check. The copy pushes one value at a time and the IC fallback path makes the same copy, so by reading at most a guard-page crash. Observed: up to 60000 arguments ran fine; 65500 arguments in a shell worker close to its stack limit segfaulted for bound, proxy, native and scripted callees alike, so not because of this stub (I didn't inspect the faulting address). Ion isn't affected: `WarpOracle` refuses to compile call ops with more than 375 arguments (bug 2010945). Fix: `if (argsLength() > JIT_ARGS_LENGTH_MAX) return AttachDecision::NoAction;` after the `isSpread` check.
2. `EnterJit` accepts `JitOptions.maxStackArgs` (20'000 arguments, 160KB) while the safe margin on the Linux main thread is 128KB. Values are pushed one at a time, so at most a guard-page crash.
3. The Ion prologue (`CodeGeneratorShared::generatePrologue`) reserves the whole frame before `MCheckOverRecursed` runs. On x86 and x64 `subFromStackPtr(Imm32)` touches every page, so a huge frame hits the guard page. On arm, arm64, loong64, riscv64 and mips64 it is a single subtraction that touches nothing. A bad write needs a frame larger than the stack left below the limit (smallest I found for these: 256KB, Android). I estimate the largest frame at 115-160KB, from the 100KB bytecode limit; not measured.

## The fork's own commits

`git log origin/main..HEAD -- js/src/jit` has nine commits (ac7d76b89488, 918abce72c92, f264dbddda3b, 054042e5c1b7, dd1a58a8e682, c1195016be9f, cbcbf864e9d1, 67a35e807f8c, 91676d7de64d), all Xray / DOM-list CacheIR stubs. I read the full diff: none touches the fixed code or weakens a fix. None of the fork's commits touches js/src/wasm, js/src/irregexp or the per-architecture directories.

## Every bug in the group

| Bug | What it was | Result |
|---|---|---|
| 2071748 | Removes the Ion instruction reordering pass | complete, no variants found (read only the diff) |
| 2088533 | Profiler looked up JitcodeGlobalTable without a lock while streaming | complete, no variants found (read JitcodeMap.cpp; `lookupForSampler` is unlocked by design) |
| 2089584 | No over-recursion check on OSR from Baseline into Ion | complete, no variants found (read the other tier transitions; ran the test) |
| 2089774 | LICM hoisted reserved-slot loads above self-hosted class checks (fix 5f9d103c01dc) | complete, no variants found (checked every intrinsic in InlinableNativeIRGenerator without a class guard) |
| 2089816 | Native and bound calls with too many arguments | weak lead 1 only |
| 2091136 | OSR block parameters not merged with entry parameters in the register allocator (fix cb416fb19941) | complete, no variants found (now a release assertion; SimpleAllocator doesn't merge bundles) |
| 2091144 | arm64 wasm trap without syncing the stack pointer | complete, no variants found (read the other raw trap instructions and the trap exit stub) |
| 2091809 | Functions with too many formals entered from JIT code | complete, no variants found (read every entry path: ICs, Ion generic call, apply/construct, generator resume, EnterJit, sort comparator, wasm exit); weak lead 2 is next to it |
| 2093294 | Stale `targetFunction` after a non-function guard in trial inlining | complete, no variants found (read all three Find*Data functions) |
| 2093667 | Realm set by JIT code not kept alive during exception and interrupt handling | complete, no variants found (`Realm::destroy` has a release assertion, so a missed path crashes safely) |
| 2094235 | `PatchWrite_NearCall` on loong64 and riscv64 | complete, no variants found (compared patch sizes on all architectures; reading only) |
| 2094801 | Debug check that invalidation patches don't overwrite out-of-line rejoins | not security (assertion only) |
| 2094858 | BaselineCompileQueue not cleared at shutdown | complete, no variants found (read the queue's tracing, removal and shutdown) |
| 2095633 | Resumable `breakpoint()` used as a crash | complete, no variants found (read `crash()` on all architectures; the one resumable user left is a debug op) |
| 2095733 | Stack checks that subtract from the stack pointer could underflow | complete, no variants found (read all tiers, simulators, irregexp, wasm, trampolines); weak lead 3 is next to it |
| 2097684 | BigIntMulMod became effect-free but had taken a resume point | complete, no variants found (read every `stealResumePoint` and state-dependent alias set; 57029 random mulmod cases gave correct results) |
| 2102226 | irregexp SIMD code clobbered non-volatile xmm15 on Win64 | complete, no variants found (only one SIMD user) |
| 2102307 | arm64 stack pointer sync in the Ion generic call stub with `--enable-stub-frame-pointers` | complete, no variants found (an option for profiling builds, off by default) |
| 2104456 | ARM32 move emitter cycle slots | complete, no variants found (read only the diff) |
| 2104737 | ARM32 shift by zero encoded as shift by 32 | complete, no variants found (compared immediate shifts and rotates on all architectures; callers mask rotate counts); Part 2 not in this base |
| 2105802 | At-start and normal register uses mixed in one ARM32 instruction | complete, no variants found (scripted scan of all Lowering files, then read the candidates) |
| 2105813 | Move emitters computed an address from the stack pointer after a push | complete, no variants found (compared all architectures) |
| 2106045 | riscv64 invalidation patch could overwrite a veneer after the pool guard | complete, no variants found (compared pool guard and patch sizes on all architectures) |

The 13 regression tests of the group's fixes that I ran from the tree, and the related bug2097154.js and bug1804634.js, all exit with 0 on js-dbg. So does the reverted test of bug 2089584.

## Not done

- Nothing was run on any architecture but x86-64.
- The largest possible Ion frame wasn't measured (weak lead 3): my larger test functions stayed in Baseline.
- The Win64 entry trampoline's saving of non-volatile registers wasn't checked in detail.
