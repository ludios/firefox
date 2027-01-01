# js-wasm

Tree: /home/at/tmp/secaudit7-src. Line numbers are for that tree. Scripts are in /home/at/tmp/secaudit7/work/js-wasm/.

One finding (a regression of a fix in this group), four weak leads (one of them reported before), no other variants.

## 1. [CONFIRMED] A module in a buffer of 4 GiB or more is truncated and accepted again: a later refactoring undid the fix of bug 2029414

Rating: CONFIRMED (reproduced in js-dbg, js-opt and in the optimized browser, default settings).

Severity guess: low to moderate. A web page can crash its own content process with a read at address 0x10 on a compiler helper thread. I found no way to make it more than a null dereference: everything after the split works on the truncated bytes only. It also bypasses the 1 GiB limit for modules, but the module that is accepted is just the first N bytes.

Original fix: bug 2029414, 95d1057973fc (2026-04-07, "Refactor BytecodeSource constructor"). `BytecodeRange` is `OffsetsRange<uint32_t>` and its constructor doesn't check for truncation, so `BytecodeRange(0, length)` silently dropped the upper half of a `size_t` length. The fix set `env_ = BytecodeSpan(begin, length)` directly in the branch for "no code section". No test landed with it.

Regression: a56c5e937f55 (bug 2035899, 2026-10-13, "Rework how wasm bytecode is copied from shared memory") moved the split into a new function that builds ranges again. Upstream origin/main has it too (line 403 there as well); it isn't specific to the fork. It isn't in known.md, the fork's notes, or the earlier audits' reports.

js/src/wasm/WasmCompile.cpp, `SplitModule`, lines 399-405:

```cpp
static ModuleRegions SplitModule(const uint8_t* begin,
                                 const uint8_t* headersEnd, size_t length) {
  BytecodeRange codeRange;
  if (!StartsCodeSection(begin, headersEnd, &codeRange)) {
    return ModuleRegions{BytecodeRange(0, length), BytecodeRange(length, 0),
                         BytecodeRange(length, 0)};
  }
```

Path, for a buffer of 2^32 + N bytes whose first N bytes are a valid module:

1. `new WebAssembly.Module(buf)`, `validate`, `compile` or `instantiate` -> `GetBytecodeBufferOrSource` / `GetBytecodeBuffer` (wasm/WasmJS.cpp) -> `BytecodeSource::BytecodeSource(begin, length)`, or `BytecodeBuffer::fromSharedMemory` for a SharedArrayBuffer -> `SplitModule`.
2. `StartsCodeSection` -> `DecodePreamble` (wasm/WasmValidate.cpp:2551) fails because more than `MaxModuleBytes` (1 GiB) remain. That failure is meant to be reported later, by decoding the whole buffer as the "env" region.
3. The env region becomes `uint32_t(2^32 + N)` = N bytes, so the later `DecodePreamble` sees N bytes and the module compiles. `bytecodeSource.hasCodeSection()` is false, although the decoded env contains a code section.
4. `ModuleGenerator::finishModule` (wasm/WasmGenerator.cpp:1371) sets `codeTailMeta->codeSectionBytecode` only `if (bytecodeSource.hasCodeSection())`, so it stays null.
5. When a function gets hot, lazy tiering (on by default) compiles it on a helper thread: `CodeTailMetadata::funcDefBody` (wasm/WasmMetadata.h:381) does `.toSpan(codeSectionBytecode->span())` -> null dereference.

Reproducers:

- Shell: `timeout 20 /home/at/tmp/secaudit7/bin/js-dbg big-module.js` (also with the argument `shared`, and with js-opt). js-dbg: `Assertion failure: mRawPtr != nullptr (You can't dereference a NULL RefPtr with operator->().)` on a helper thread. js-opt: prints `validate: true` and `compiled`, then segfaults (`segfault at 10` in dmesg).
- Browser: `timeout 90 python3 big-module-ff.py /home/at/tmp/secaudit7/ff/firefox 4294967296` loads big-module.html (a plain ArrayBuffer, no cross-origin isolation needed) from 127.0.0.1:31010. dmesg shows `TaskCon~ller #0: segfault at 10 ... in libxul.so` and the page stops responding. With 0 as the last argument the module works normally; with 1073741824 it is rejected with "module too big", as it should be.

What I did to refute it: lengths from 1 GiB to 4 GiB fit in a uint32_t and are rejected. For SharedArrayBuffers the second `SplitModule` disagrees with the first, so the "mutated" fallback runs; it allocates `length` uninitialized bytes but fills and uses only the first N. The other narrowing, `BytecodeRange(codeRange.end, length - codeRange.end)`, isn't reached for such lengths, because `StartsCodeSection` fails first. Streaming compilation enforces the limit itself in `consumeChunk`.

Who: [WEB], any page, no interaction. Platforms: 64-bit only (a 32-bit build can't have such a buffer). It doesn't cost memory: the untouched pages of the buffer are never committed.

Suggested fix: make the length fit before anything is split, at the top of both `BytecodeSource::BytecodeSource(begin, length)` and `BytecodeBuffer::fromSharedMemory`:

```cpp
  // Ranges are 32-bit. One byte over the limit is still rejected as too big.
  length = std::min(length, size_t(MaxModuleBytes) + 1);
```

This also avoids copying gigabytes that will be rejected. I haven't built it. A test like big-module.js would have caught the regression; a release assertion in the `BytecodeRange` constructor against truncation would catch the next one.

## Weak leads

- [WEAK, not reachable] intl/icu/source/common/unormcmp.cpp, `unorm_cmpEquivFold`, lines 331, 376, 421 and 462 have the exact pattern (`--s2; c2=*(s2-1);` without a check against `start2`) that 2029806 fixed in ustrcase.cpp. Nothing in Gecko calls `unorm_compare`. The third audit reported this too (js-jit.md); it is still so.
- [WEAK, hardening] `javascript.options.spectre.index_masking` has no effect on wasm memory and table bounds checks. `CodeGenerator::visitWasmBoundsCheck*` and the baseline compiler call `wasmBoundsCheck32/64(Assembler::Below, ..., &ok)`, which emits `jb ok; cmovb limit, index; ud2; ok: load`: the masking instruction is only on the path that traps (seen in the disassembly: spectre-dis.js with `--spectre-mitigations=on`). It matters only for processes that keep the mitigations, which isolated web processes don't. Upstream too, for years.
- [WEAK, not security] `AtomicsWaitAsyncCriticalSection` (builtin/AtomicsObject.cpp) passes the timeout as a double to a `uint32_t` delay. Timeouts of 2^32 ms and more are undefined behavior and can expire early.
- [WEAK, no path] `isFieldImmutable` (the wasm GC field loads in MIR) indexes `fields_[structFieldIndex]` with only a debug check. I found no caller with a wrong index.

## Every bug in the group

"Read" means that I read the fix and the current code around it. I also checked by script that the lines each fix added are still in the tree: only 2029414 and 2021780 had been rewritten since, and the rewrite of 2021780 is fine.

| Bug | What it was | Result | Depth |
|---|---|---|---|
| 2010050 | memory64 bounds check fell through for large indexes on 32-bit (x86, arm) without Spectre masking | complete, no variants found | read all `wasmBoundsCheck32/64` for x86, x64, arm, arm64, and the table64 clamp; no 32-bit build to run |
| 2013165 | `Function.prototype.call.bind` import optimization applied to wasm functions | complete, no variants found | read, with every user of `callable` |
| 2019808 | back-reference index of SharedArrayBuffers in the structured clone reader | complete, no variants found | read the wasm, shared buffer and view parts of StructuredClone.cpp |
| 2020378 | overflow in the bounds check of atomic wait64 on memory64 | complete, no variants found | read wait, notify and waitAsync; tested the edges in both compilers (misc.js) |
| 2021780 | JSPI cast a wrapped promise without a check | complete, no variants found | read WasmPI.cpp as rewritten since, and the suspend/resume code; stress test jspi-jitexit.js |
| 2023007 | writeSharedWasmMemory in the wrong realm | complete, no variants found | read |
| 2023014 | missing `return false` in the JSString builtin imports | complete, no variants found | read all builtin module and import checks |
| 2024918 | scalar replacement of wasm structs | complete, no variants found | read the wasm parts of ScalarReplacement.cpp, except the out-of-line check in `IsOptimizableWasmStructInstruction`; fuzzed by the fourth audit, not again |
| 2026202 | missing stack reservation in unreachable code (validation) | complete, no variants found | read all of WasmOpIter.h |
| 2026290 | numeric collation: index underflow on a run of zeros | complete, no variants found | read only the diff, plus a short fuzz test (collator.js). Release builds: a Rust panic, so a page can crash its content process, no memory error |
| 2027276 | uint32_t loop counters when inflating UTF-8 | complete, no variants found | read CharacterEncoding.cpp up to the helpers for the narrow and wide encodings, and the atomization callers |
| 2028009 | GLB/LUB of wasm reference types | complete, no variants found | read the type algebra and the passes that use it; fuzzed by the fourth audit |
| 2028729 | Temporal: assertions for durations relative to the minimum PlainDate | not security | read the diff. Release builds not affected |
| 2028733 | the same for ZonedDateTime | not security | read the diff. Release builds not affected |
| 2028868 | Temporal: assertion on the month count in leap-month calendars | not security | read the diff. Release builds not affected |
| 2028881 | unchecked result in the shell function wasmGlobalExtractLane | not security | read the diff. Shell only |
| 2028884 | race on the time resolution set by the shell function `setTimeResolution`: division by zero | not security | read the diff (the function was removed). Browsers not affected: they use the callback instead |
| 2029293 | synchronous tier-up | complete, no variants found | read WasmCode.cpp and the tier-up code. Only with a pref that is off by default |
| 2029297 | assertions in the slice of an immutable buffer after the source shrank | not security | read all slice, transfer and resize functions; tested with user code that resizes and detaches. Nightly-only methods, compiled in here but hidden by `javascript.options.experimental.arraybuffer_immutable`, which was off in the test, so they were only read; release builds not affected |
| 2029299 | shell function `deserialize` used buffer data after user code ran | not security | read. Shell only |
| 2029414 | size_t -> uint32_t truncation in `BytecodeSource` | variant: see 1 (the fix was undone) | read and reproduced |
| 2029735 | UTF-8 compared with a Latin-1 atom | complete, no variants found | read, with the callers and the new name section decoder |
| 2029801 | swallowed OOM in an out-of-line lambda during code generation | complete, no variants found | read the stack map, call site, trap site and code range paths of both compilers and the generator |
| 2029806 | ICU case-insensitive comparison read before the start of the string | complete; same pattern in unused code, see weak leads | read. Release builds were affected through regular expressions with the flags i and u; these no longer use this ICU function |

For Temporal's siblings I looked only for wrong values used as an index or a length: the day tables and the reserved size of the string builder are fine.

memdiff.js (random loads, stores, atomics, fill, copy and grow over several 32- and 64-bit memories) gave the same results with both compilers, with Spectre masking, and without huge memory, for about 3900 modules; the only difference was which of two traps an access that is both misaligned and out of bounds reports.

## Not covered

- 32-bit and ARM64 code: read only, nothing run.
- The wasm commits after 2026-10 that don't touch this group's fixes: I read the one that lets JIT exits run on JSPI stacks (da0f75d7c4ac) and the checked-entry slots for call_indirect (cec6b0eacc25, b2888ff6b2ff), not the rest. Components and stack switching are off by default and weren't examined.
- The ASan and the new debug browser weren't ready; finding 1 doesn't need them.
