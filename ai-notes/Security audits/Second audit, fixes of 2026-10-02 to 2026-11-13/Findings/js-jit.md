# js-jit: variant analysis

File and line references are for /home/at/tmp/secvar2-src.

## Findings

None.

## Weak leads

None.

## Bugs in the group

| Bug | What it was | Result |
|---|---|---|
| 2045457 | magic-typed operand reached MToString lowering (ToStringPolicy didn't box it) | complete, no variants found (read every type policy; 444 generated TDZ tests in js-dbg, not verified that each reached Ion) |
| 2075990, 2089774 | LICM hoisted reserved-slot loads above the self-hosted class checks that made them valid | complete, no variants found (listed every movable op with a load/none alias set, and every guard that the transpiler doesn't thread through) |
| 2076663 | SetArg's value was optimized out although Baseline would store it in the frame's argument | complete, no variants found (read the implicit-use marking of inlined calls, readFrameArgsAndLocals, CompileInfo's observable slots, dead resume point operand elimination) |
| 2076917 | magic value from an arguments object was only checked with a debug assertion | complete, no variants found (listed the isMagic checks in jit/ and vm/, read the creation paths in ArgumentsObject.cpp) |
| 2078727 | RegExpStatics::executeLazy relied on a debug assertion that the rerun matches | complete, no variants found (every RegExpStatics accessor runs executeLazy first; the later, pref-gated regexp global mode cache of bug 1642374 keeps the release assert; didn't read its native-code loop that fills several matches) |
| 2078749, 2082051 | generic call trampoline: missing stack check in the bound function loop, realm entered too early | complete, no variants found (read the whole trampoline, the apply/construct paths and the scripted getter/setter/proxy ICs) |
| 2078769 | arm64: shift emitted at a use that is recovered on bailout | complete, no variants found (read every emitAtUses condition in Lowering.cpp and the arm64, x86-shared and loong64 lowerings) |
| 2078837 | native exit frames: callee in the frame wasn't the called native | complete, no variants found (read every place that pushes a native exit frame, and the tracing) |
| 2078855 | FoldTests discarded a phi without flagging its operands | complete, no variants found (read FoldTests, BranchPruning, GVN, ScalarReplacement, EliminatePhis, replaceRedundantPhi, the block cloning in RangeAnalysis; only skimmed UnrollLoops) |
| 2079040, 2079041 | CacheIR StringToAtom redefined its input; AutoScratchFloatRegister wasn't in the live registers | complete, no variants found (scripted list of masm calls that write an input register in the three CacheIR compilers; read every AutoScratchFloatRegister user) |
| 2080775 | loong64: patchable load misclassified when the next instruction is lu52i.d | complete, no variants found (read; a same-register lu52i.d can't directly follow a 48-bit load; riscv64, mips64 and arm64 look at the sequence's own instructions) |
| 2080778 | riscv64: lui+addi for a patchable Imm32 isn't sign-extended | complete, no variants found (read every lui/auipc user; li_ptr's 31-bit part can't overflow) |
| 2080784 | loong64: patchCall wrote a far offset over unrelated code | complete, no variants found (compared callWithPatch/patchCall/patchFarJump/JumpImmediateRange on every architecture) |
| 2080789 | interpreter entry offset was cached after OOM | complete, no variants found (also read the later upstream change a58a2016edbb of bug 2089025, which keeps the OOM guard, and listed the other cached trampoline offsets; didn't look at the Baseline fallback stubs or irregexp) |
| 2082047 | failure of a recover instruction left a half-written frame / lost state | complete, no variants found (read BailoutIonToBaseline, the exception path, RInstructionResults, RematerializedFrame) |
| 2082092 | regexp literal longer than INT_MAX was truncated in the syntax check | complete, no variants found (the other callers of CheckPatternSyntax pass atoms, which MAX_LENGTH bounds; newRegExp checks the syntax before it interns) |
| 2083665 | recover instructions relied on debug assertions | complete, no variants found (read all of Recover.cpp) |
| 2085198 | alias sets of DOM getters that may create objects | complete, no variants found (read the generator and MCallDOMNative; went through the list of [Pure] members in dom/webidl by signature only, didn't read their C++ for side effects) |
| 2089890 | loong64 MoveEmitter: no stack slot for a SIMD cycle | complete, no variants found (compared the MoveEmitters of every architecture; the others have no SIMD or allocate the slot when used) |
| 2091136 | OSR and entry parameters could end up in different bundles that share an argument slot | complete, no variants found (read tryMergeBundles, mergeAndQueueRegisters, liveness) |

## Later upstream changes

None of the 23 fixes is backed out. The later commits on origin/main that touch the same files were listed; none undoes a fix. The tree that was read includes them.

## Depth and what was not covered

- Everything was done by reading, except for two shell checks on x86-64 with the debug shell: 444 generated tests of uninitialized lexical bindings (2045457) with three flag sets, and recovered BigInt operations after a bailout (2083665). Neither showed an assertion, a crash or a wrong result. It was not verified that each of the 444 tests reaches Ion.
- arm, arm64, loong64, riscv64, mips64 and x86: only read, nothing executed.
- 2078855: UnrollLoops was only skimmed; EffectiveAddressAnalysis and some of the phi handling in MIR.cpp were not read in detail.
- 2085198, 2080789, 2078727: see the table.
