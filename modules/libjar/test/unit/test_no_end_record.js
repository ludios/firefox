/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Only Firefox's own omni.ja may be read without its End Of Central Directory
// record, which other programs need to find the entries.
add_task(async function test_no_end_record() {
  const name = new TextEncoder().encode("a.txt");
  const data = new TextEncoder().encode("hello");
  const CRC32 = 0x3610a686;
  const centralLength = 46 + name.length;
  const localLength = 30 + name.length + data.length;

  const bytes = new Uint8Array(4 + centralLength + 4 + localLength + 40);
  const view = new DataView(bytes.buffer);

  const central = 4;
  const end = central + centralLength;
  const local = end + 4;
  view.setUint32(central, 0x02014b50, true);
  view.setUint32(central + 16, CRC32, true);
  view.setUint32(central + 20, data.length, true);
  view.setUint32(central + 24, data.length, true);
  view.setUint16(central + 28, name.length, true);
  view.setUint32(central + 42, local, true);
  bytes.set(name, central + 46);
  // The signature of a zip64 record ends the central directory too.
  view.setUint32(end, 0x06064b50, true);
  view.setUint32(local, 0x04034b50, true);
  view.setUint32(local + 14, CRC32, true);
  view.setUint32(local + 18, data.length, true);
  view.setUint32(local + 22, data.length, true);
  view.setUint16(local + 26, name.length, true);
  bytes.set(name, local + 30);
  bytes.set(data, local + 30 + name.length);

  const path = await IOUtils.createUniqueFile(
    PathUtils.tempDir,
    "no_end_record.zip"
  );
  registerCleanupFunction(() => IOUtils.remove(path));
  await IOUtils.write(path, bytes);

  const reader = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(
    Ci.nsIZipReader
  );
  const file = await IOUtils.getFile(path);
  Assert.throws(() => reader.open(file), /NS_ERROR_FAILURE/, "must throw");
});
