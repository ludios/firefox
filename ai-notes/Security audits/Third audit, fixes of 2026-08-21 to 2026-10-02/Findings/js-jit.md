# js-jit: variant analysis

Result: **no finding**. None of the fixes in the group turned out to be incomplete, and no sibling with the same mistake survived checking. Below: weak leads, what was checked per theme (so that nobody repeats it), the table, and the limits.

File references are for `/home/at/tmp/secvar2-src`. "Tested" means `/tmp/secvar/bin/js-dbg`, which is `prime` of 2026-12-25 without the 211 pending commits.

## Weak leads

- WEAK, dead code: `intl/icu/source/common/unormcmp.cpp` `unorm_cmpEquivFold` has the unguarded `--s2; c2=*(s2-1)` / `--s1; c1=*(s1-1)` (4 places) that a3026b995174 (bug 2029806) guarded in `_cmpFold`; I found no caller of `unorm_compare` or `Normalizer::compare` outside ICU. Same guard fixes it. Upstream has it too.
- WEAK, latent: `jit/StubFolding.cpp` `TryFoldingGuardShapes`: `guardMultipleShapesToOffset` allocates an operand id in the middle of the cloned ops, but `CacheIRCloner` copies the later ops with their old result ids, so an op that defines an operand between the folded `GuardShape` and the slot op would share its id with the offset. No current generator emits that (all users of `EmitLoadSlotResult` and `EmitStoreSlotAndReturn` read). Fix: give up on folding if an op that defines an operand is cloned after `offsetId` is set.
- WEAK, correctness only, untested: a pure DOM call that defines an interface constructor on the global without growing its slots doesn't invalidate a hoisted `MGuardShape(global)`, so a later `MAddAndStoreSlot` could overwrite the new constructor's slot and shape. The slot stays in bounds; a property gets lost.
- WEAK, correctness only, seems unreachable: `EvaluateIntConstantOperands` in `jit/MIR.cpp` folds an Int32 `Mul` such as `0 * -5` to `0` without the negative zero check that `Mod` has. The Int32 IC would have failed in Baseline first. Tests gave `-0` in all tiers.

## What was checked

- **Global and other slots (2074632, 2074164, 2076269, 2073267):** every MIR op with a none/load/ExceptionState alias set that makes a VM or ABI call, for lazy resolution on the global; the WarpOracle paths; `MNewTypedArrayDynamicLength`, `MCreateThis`, `MFunctionWithProto`; the DOM call sites of the 2074632 fix. For 2073267, all generators for global names, environment names, BindName, SetProp on the global, lexical environment and WindowProxy, plus the Warp ops for them: each either guards the shape or object, or its operand is a constant, or the scope is static.
- **Alias sets (2040903, 2068315):** all `mightAlias` overrides, `MObjectToIterator`, the wasm GC loads and stores with `congruentTo` and `foldsTo`.
- **Constant folding (2073661, 2074161, 2074892):** all `foldsTo` and evaluate helpers in `MIR.cpp`, the relevant ones in `MIR-wasm.cpp`. Tested with warm branches in four configurations.
- **Range analysis (2074308):** every remaining use of `->range()`.
- **LICM and generator resume (2073268):** LICM, bounds check hoisting, GVN, Sink, shape guard elimination, loop unrolling.
- **Refined wasm types (2074160):** br_on_null, br_on_non_null, br_on_cast(_fail), ref.as_non_null, exception payload loads, call results.
- **Fuses (2027993, 2057465):** ObjectFuse, realm and runtime fuses, dependency registration and its OOM paths, the Watchtower hooks and their callers, generation counters (they saturate), iterator indices (disabled for watched objects), swapping (proxies only).
- **Weak map barriers (2034837, and 2045307):** Ion inline path, ABI path, CacheIR path, WeakSet and has.
- **Stub folding and limits (2045572, 2036983):** folding and adding to a folded stub, trial inlining's stub replacement, `tooLarge` checks, RetAddrEntry, JitScript and IonScript sizes, snapshots, the profiler's region table, frame descriptors, fixed argument slots (tested natives with 254 to 300 arguments). Folded stubs tested over prototypes, realms and compartments.
- **Spread arrays (2068385):** all users of the args array, the argument count checks in Baseline, Warp's handling, the PBL ops. No other op relies on implicit unboxing in PBL.
- **Overrecursion (2045456):** all Ion ICs that can call JIT code (get, super get, name, set, has own, close iterator) set the flag; every other LIR node that calls JIT code directly is a call instruction, which sets it too.
- **Shape guards on proxies (2074224) and proxy result validation (2073652):** all `guardShape*` uses that can see a proxy; frozen elements, strings, immutable typed arrays, resolve hooks and non-native targets all reach validation.
- **Post write barriers (2053678):** the pass, all stores in `CodeGenerator.cpp`, all users of `setNeedsPostBarrier(false)`. The pass runs last before lowering. In wasm the store and its barrier are still separate MIR nodes, but the instruction reordering pass that could move an allocation between them has been removed (55ae858c5456), and allocations aren't movable for LICM.

## Table

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 2027993 | object fuse dependency of Warp code | complete, no variants found | fix and siblings read |
| 2029806 | out-of-bounds read in ICU's case folding compare, ill-formed UTF-16 | complete, no reachable variant (weak lead) | fix read, callers searched |
| 2034837 | missing weak map read barrier inlined in Ion | complete, no variants found | all paths read |
| 2036983 | baseline compile without the script size check | complete, no variants found | all compile callers and size fields read |
| 2040903 | too optimistic alias set | complete, no variants found | all overrides read |
| 2045456 | no overrecursion check for CloseIter IC | complete, no variants found | all ICs and JIT calls read |
| 2045572 | stub folding discarded stubs, then failed | complete, no variants found (latent weak lead) | read and tested |
| 2053678 | code could move between post barrier and store | complete, no variants found | pass and stores read; reverted part 4 was relanded |
| 2057465 | OOM while removing a property with an ObjectFuse | complete, no variants found | read |
| 2068315 | `MWasmLoadField::mightAlias` and phis | complete, no variants found | read |
| 2068385 | SpreadMathMinMax with sparse arrays | complete, no variants found | read, including PBL; last landing is in |
| 2073267 | SetGName stub without object guard | complete, no variants found | generators read |
| 2073268 | hoisting across a generator resume dispatch | complete, no variants found | all passes read |
| 2073652 | proxy get validation skipped for array length | complete, no variants found | all setters of the flag read |
| 2073661 | BigIntPtrLsh constant folding | complete, no variants found | all folds read, tested |
| 2074160 | br_on_cast without ref.cast | complete, no variants found | read, not tested |
| 2074161 | MUrsh constant folding | complete, no variants found | all folds read, tested |
| 2074164 | constructors resolved after the snapshot | complete, no variants found | read, tested typed array case |
| 2074224 | IsTypedArray shape guard on proxies | complete, no variants found | all shape guards read |
| 2074308 | pre-bailout range in analyzeLoopPhi | complete, no variants found | all range uses read, no bug text available |
| 2074632 | pure DOM call reallocates the global's slots | complete, no memory-unsafe variant (weak lead) | read |
| 2074892 | over-aggressive assertion | not security | read |
| 2076269 | missing default array shape | complete, no variants found | read, upstream test run |

## Limits

- Everything was read; only the themes marked "tested" ran in a shell, on x86-64. Nothing ran on ARM, ARM64, RISC-V, LoongArch, MIPS or 32-bit x86, and I didn't review their back ends beyond the prologue and limits.
- PBL was only read; no shell with PBL was available.
- The 211 pending commits were read, not run.
- Wasm limits outside the JIT (call site and trap descriptors, function size on ARM) weren't examined.
