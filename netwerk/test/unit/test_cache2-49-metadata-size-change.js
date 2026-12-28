"use strict";

// The metadata is the last thing in an entry file. The file is only truncated
// after writing it if something is left behind it, so check that nothing is
// left when the metadata gets shorter, and that it can still be read when it
// gets longer.

const URL = "http://metadata-size/";
const DATA = "0123456789";

async function openEntry(behavior, meta, newMeta) {
  await new Promise(resolve => {
    asyncOpenCacheEntry(
      URL,
      "disk",
      Ci.nsICacheStorage.OPEN_NORMALLY,
      null,
      new OpenCallback(behavior, meta, DATA, entry => {
        if (newMeta) {
          entry.setMetaDataElement("meto", newMeta);
        }
        resolve();
      })
    );
  });
  Cu.forceGC();
  Cu.forceCC();
  Cu.forceGC();
  await flush_cache2_io();
}

async function entryFileSize() {
  let dir = getDiskCacheDirectory();
  dir.append("entries");
  let files = await IOUtils.getChildren(dir.path);
  Assert.equal(files.length, 1, "exactly one entry file on disk");
  return (await IOUtils.stat(files[0])).size;
}

add_task(async function test_metadata_size_change() {
  do_get_profile();

  const SHORT = "short";
  const LONG = "long".repeat(1000);

  await openEntry(NEW | WAITFORWRITE, SHORT);
  let shortSize = await entryFileSize();

  // With the handle that wrote the file, and with one that opens it again.
  for (let restart of [false, true]) {
    if (restart) {
      await restart_cache2();
    }
    await openEntry(NORMAL, SHORT, LONG);
    Assert.equal(
      await entryFileSize(),
      shortSize + LONG.length - SHORT.length,
      "the file grew by the difference"
    );

    if (restart) {
      await restart_cache2();
    }
    await openEntry(NORMAL, LONG, SHORT);
    Assert.equal(await entryFileSize(), shortSize, "the file shrank again");
  }

  await restart_cache2();
  await openEntry(NORMAL, SHORT);
});
