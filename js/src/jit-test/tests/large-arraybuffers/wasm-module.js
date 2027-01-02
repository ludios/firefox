// |jit-test| include:wasm.js

load(libdir + "wasm-binary.js");

// Modules over the size limit of 1 GiB are too big, also if their size or the
// start of their code section doesn't fit in 32 bits.

const GiB = 1024 * 1024 * 1024;
const code = wasmTextToBinary('(module (func (export "f")))');

// Parts are pairs of an offset and the bytes there.
function checkTooBig(size, parts) {
  for (const Buffer of [ArrayBuffer, SharedArrayBuffer]) {
    const buffer = new Buffer(size);
    for (const [offset, bytes] of parts) {
      new Uint8Array(buffer).set(bytes, offset);
    }
    assertEq(WebAssembly.validate(buffer), false);
    assertErrorMessage(
        () => new WebAssembly.Module(buffer), WebAssembly.CompileError,
        /module too big/);
  }
}

checkTooBig(4 * GiB + code.length, [[0, code]]);

// A custom section that ends over the limit, or over 4 GiB, and then the
// sections of the module.
const preamble = code.subarray(0, 8);
const sections = code.subarray(8);
for (const length of [GiB + GiB / 8, 2 ** 32 - 1]) {
  const start = [...preamble, userDefinedId, ...varU32(length)];
  const end = start.length + length;
  checkTooBig(end + sections.length, [[0, start], [end, sections]]);
}
