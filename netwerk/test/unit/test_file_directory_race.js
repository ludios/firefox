/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

add_task(async function test_file_deleted_while_directory_is_listed() {
  const dir = do_get_tempdir();
  dir.append("directory_race");
  dir.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o755);
  registerCleanupFunction(() => dir.remove(true));
  for (const name of ["a", "b", "c"]) {
    const file = dir.clone();
    file.append(name);
    file.create(Ci.nsIFile.NORMAL_FILE_TYPE, 0o644);
  }

  const chan = NetUtil.newChannel({
    uri: Services.io.newFileURI(dir),
    loadUsingSystemPrincipal: true,
  });
  // The names are read when the channel is opened, the rest when the stream is.
  const stream = chan.open();
  const deleted = dir.clone();
  deleted.append("b");
  deleted.remove(false);

  const reader = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
    Ci.nsIScriptableInputStream
  );
  reader.init(stream);
  let listing = "";
  while (reader.available()) {
    listing += reader.read(reader.available());
  }
  reader.close();
  const names = listing
    .split("\n")
    .filter(line => line.startsWith("201: "))
    .map(line => line.split(" ")[1]);
  Assert.deepEqual(names, ["a", "c"], "The other files are listed");
});
