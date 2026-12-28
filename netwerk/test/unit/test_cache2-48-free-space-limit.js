"use strict";

// The cache may remember the free space of the disk for a moment, but it still
// has to refuse the first write that would leave too little of it.

const { TestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/TestUtils.sys.mjs"
);

const HARD_LIMIT = "browser.cache.disk.free_space_hard_limit";

// Resolves once the entry is written, or discarded.
async function writeEntry(url, expectedFiles) {
  await new Promise(resolve => {
    asyncOpenCacheEntry(
      url,
      "disk",
      Ci.nsICacheStorage.OPEN_NORMALLY,
      null,
      new OpenCallback(NEW | WAITFORWRITE, "meta", "data", () => resolve())
    );
  });
  await TestUtils.waitForCondition(async () => {
    Cu.forceGC();
    Cu.forceCC();
    await flush_cache2_io();
    return (await count_cache2_entry_files()) == expectedFiles;
  }, `${expectedFiles} files after writing ${url}`);
}

add_task(async function test_hard_limit_applies_at_once() {
  let profile = do_get_profile();

  await writeEntry("http://fits/", 1);
  await writeEntry("http://fits-too/", 2);

  let limitInK = Math.floor(profile.diskSpaceAvailable / 1024) + 1024 * 1024;
  if (limitInK >= 2 ** 32) {
    info("The disk has more free space than the pref can express");
    return;
  }
  registerCleanupFunction(() => Services.prefs.clearUserPref(HARD_LIMIT));
  // The pref is unsigned, but setIntPref() isn't.
  Services.prefs.setIntPref(HARD_LIMIT, limitInK | 0);
  await writeEntry("http://does-not-fit/", 2);

  Services.prefs.clearUserPref(HARD_LIMIT);
  await writeEntry("http://does-not-fit/", 3);
});
