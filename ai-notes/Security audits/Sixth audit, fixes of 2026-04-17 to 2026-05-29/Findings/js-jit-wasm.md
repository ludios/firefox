# js-jit-wasm

References are to /home/at/tmp/secaudit6-src (`prime` 726541c48b9e). Nearly everything here was done by reading; where the shell was used, it says so.

## Findings

None. Every fix of the group is in the tree, and no variant survived the refutation.

## Weak leads (one line each, nothing known to be exploitable)

- WEAK: `MCreateThis` (js/src/jit/MIROps.yaml:731) has `alias_set: load: Any`, but `CreateThisFromIon` (js/src/jit/VMFunctions.cpp:1011) can define the lazy `.prototype` of `newTarget`, a write. Same mistake as bug 2040903 (`MObjectToIterator`). Harmless today: an effectful call always follows directly, and inlined constructors don't use it (`WarpBuilder::buildCreateThis`, `WarpCacheIRTranspiler::maybeCreateThis`). Fix: remove the `alias_set`, so that it counts as a store. Upstream has it too.
- WEAK: `AllocSite::pcOffset_` (js/src/gc/Pretenuring.h:96) has 29 bits, checked only by a debug assertion, and the baseline interpreter can make sites for scripts longer than `BaselineMaxScriptLength`. Needs more than 512 MB of bytecode, and could only mix up allocation statistics.

## What was checked, by theme

- **Alias sets and movability.** All ops of MIROps.yaml with `none` (206), `load` (92), `store` (34) and `custom` (5), and all C++ `getAliasSet` overrides, were compared with what the code generator or VM function does. Only `MCreateThis` is wrong. `MGuardIsNativeObject` is `none` on purpose: native objects can't be swapped any more (bug 2037186).
- **Movable loads over their checks (2013762).** `MWasmLoadElement`, `MWasmLoadField`, `MWasmLoadInternalField`, `br_on_null`, `br_on_cast`, `ref.cast`, the folding of wasm casts and tests, and the forwarding of struct loads (95dd7e6833c0).
- **Folding of tests and switches.** FoldTests.cpp, `MTest::foldsTo`, `MTableSwitch::foldsTo`, IonAnalysis.cpp, AliasAnalysis.
- **Registers over calls and stack switches.** The `ReturnCallFallback` design, all wasm call paths, `EmitSwitchStack`, `HandleExceptionWasm`, `GenerateJumpToCatchHandler`, and every load of the pinned registers in WasmStubs.cpp. The register assignments of x64, x86, arm, arm64, loong64, mips64 and riscv64 were compared. arm64 alone has a context register (x28); it isn't allocatable and is set at entry.
- **Custom page sizes.** The bounds check elimination (js/src/jit/WasmBCE.cpp) doesn't know the access size, which would be wrong for memories without guard pages. But `IonDisabledByFeatures` (js/src/wasm/WasmFeatures.cpp:194) turns Ion off for them, Ion has a release assertion, and the baseline compiler skips the elimination for them.
- **Raw pointers over a GC.** All array functions of `Instance` in WasmInstance.cpp, and Ion's array fill and copy. The copies pass the objects, not their data pointers. Data pointers held in frames are updated by `Instance::updateFrameForMovingGC`. Of the baseline compiler's array code only the helpers were read.
- **Atomics.** The register use of arm64, loong64 and riscv64 (there without compare-exchange), with the operand policies of their lowering. On arm64 the output can't share a register with the address, which would be dangerous in the LL/SC loops. loong64 has three scratch registers, and no path that I read needs more.
- **New code that no earlier audit covers: `JSOp::CloneObject` (bug 2066388, December 2026).** Its Warp code leaves out post barriers, and may skip filling the fixed slots, after an inline allocation. That holds: nothing that can GC gets between the allocation and the stores, dynamic slots are always filled, and the shape is only reused for the same base shape and default property flags. Tested with js-dbg in baseline and Ion, with GC zeal 0, 2, 7 and 14, without a failure: `timeout 25 /home/at/tmp/secaudit6/bin/js-dbg --fast-warmup --ion-warmup-threshold=20 --no-threads /home/at/tmp/secaudit6/work/js-jit-wasm/t/clone.js 14 60 401`.

## Bugs of the group

| Bug | What | Result |
|---|---|---|
| 1998050 | IC stub for adding a property, out-of-range typed array index | complete, no variants found (the other uses of the pure lookups in CacheIR.cpp read) |
| 2010315 | wasm memory fault information | complete, no variants found (diff read partly, and both signal handler sites; pref off by default) |
| 2013762 | movable wasm table element load | complete, no variants found (no public bug text) |
| 2020906 | test folding with a representative value | complete, no variants found |
| 2023028 | alloc sites without lazy tiering | complete, no variants found |
| 2024919 | `MGuardIsNativeObject` alias set | complete, no variants found |
| 2029066 | removes dead code | not security |
| 2029435 | jitcode table lookup with shared script data | no variants seen (read only the diff and the key) |
| 2029716 | JSTag exceptions | complete, no variants found (the original was a debug assertion) |
| 2030562 | overapplied arguments in `AssertJitStackInvariants` | not security |
| 2032943 | loong64 scratch registers in atomics | complete, no variants found (loong64 and arm64 read, riscv64 except compare-exchange; mips64 not compared) |
| 2033602 | wasm tail calls | complete, no variants found |
| 2033661 | `EmitSwitchStack` registers | complete, no variants found |
| 2034522 | debug assertions made release assertions | not security (diff read partly) |
| 2034816 | `ImmPtr` instead of `ImmGCPtr` | complete, no variants found (all uses listed, on all architectures) |
| 2034837 | symbol barriers of weak maps in JIT code | fix checked; siblings not searched again, because the earlier audits covered them |
| 2035209 | `nargs` and flags in the frame descriptor | complete, no variants found |
| 2035907 | table growth after a partial failure | complete, no variants found (memories too) |
| 2036978 | `RecoverOffset` truncation | complete, no variants found (Safepoints.cpp and JitcodeMap left to the third audit) |
| 2036983 | pc offsets in `RetAddrEntry` | complete; see the second weak lead |
| 2038081 | `array.copy` raw pointers | complete, no variants found |
| 2038964 | OOM in wasm call and trap site vectors | fix checked; other parallel vectors not searched systematically (an OOM fails the whole compilation) |
| 2039714 | OOM in `ListObject` and `ShapeList` appends | complete, no variants found (the keyed promise combinators too; upstream fixed a sibling in bug 2103251, in the tree) |
| 2040428 | names in wasm error messages | complete, no variants found |
| 2040903 | `MObjectToIterator` alias set | see the first weak lead |

## Not examined

- The atomics of mips64, and compare-exchange on riscv64.
- Typed continuations (`cont.new`, `resume`, `suspend`, `switch`, `cont.bind`) and live wasm global bindings (bug 2078378): off by pref. Only the shared stack switch and one recent fix (7126cdcb52a1) were read.
- The RegExp global cache (bug 1642374): off by pref outside Nightly.
