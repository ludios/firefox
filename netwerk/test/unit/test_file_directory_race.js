/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

function createDirectory() {
  const dir = do_get_tempdir();
  dir.append("directory_race");
  dir.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o755);
  registerCleanupFunction(() => {
    dir.permissions = 0o755;
    dir.remove(true);
  });
  for (const name of ["a", "b", "c"]) {
    const file = dir.clone();
    file.append(name);
    file.create(Ci.nsIFile.NORMAL_FILE_TYPE, 0o644);
  }
  return dir;
}

function listNames(dir, afterOpen) {
  const chan = NetUtil.newChannel({
    uri: Services.io.newFileURI(dir),
    loadUsingSystemPrincipal: true,
  });
  // The names are read when the channel is opened, the rest when the stream is.
  const stream = chan.open();
  afterOpen();

  const reader = Cc["@mozilla.org/scriptableinputstream;1"].createInstance(
    Ci.nsIScriptableInputStream
  );
  reader.init(stream);
  let listing = "";
  while (reader.available()) {
    listing += reader.read(reader.available());
  }
  reader.close();
  return listing
    .split("\n")
    .filter(line => line.startsWith("201: "))
    .map(line => line.split(" ")[1]);
}

add_task(async function test_file_deleted_while_directory_is_listed() {
  const dir = createDirectory();
  const names = listNames(dir, () => {
    const deleted = dir.clone();
    deleted.append("b");
    deleted.remove(false);
  });
  Assert.deepEqual(names, ["a", "c"], "The other files are listed");
});

add_task(async function test_files_that_cannot_be_examined() {
  const dir = createDirectory();
  const names = listNames(dir, () => {
    dir.permissions = 0o444;
  });
  Assert.deepEqual(names, ["a", "b", "c"], "The files are listed");
});
