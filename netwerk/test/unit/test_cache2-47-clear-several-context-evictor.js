/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Clears that follow each other before CacheFileContextEvictor is done with the
// first one, as when the data of one host is cleared for http and https. As in
// test_cache2-44, the cache is restarted so that the entries have no active
// handles and only the context evictor can delete them.

const HTTP = "http://example.net";
const HTTPS = "https://example.net";
const OTHER = "https://foo.bar";
const KEPT = "https://kept.example";

function openEntry(behavior, url) {
  return new Promise(resolve => {
    asyncOpenCacheEntry(
      url,
      "disk",
      Ci.nsICacheStorage.OPEN_NORMALLY,
      null,
      new OpenCallback(behavior, "meta", "data", resolve)
    );
  });
}

async function createEntries() {
  for (const origin of [HTTP, HTTPS, OTHER, KEPT]) {
    await openEntry(NEW | WAITFORWRITE, origin + "/a");
  }
  // An entry whose output stream isn't closed yet has no file, and the restart
  // would lose it.
  do {
    await flush_cache2_io();
  } while ((await count_cache2_entry_files()) < 4);
  await restart_cache2();
  Assert.equal(await count_cache2_entry_files(), 4, "four entries on disk");
}

async function checkAndRemoveEntries(expected) {
  for (const [origin, behavior] of expected) {
    await openEntry(behavior, origin + "/a");
  }
  Services.cache2.clear();
  await wait_for_context_eviction();
}

function clearOrigin(origin) {
  Services.cache2.clearOriginsByPrincipal(
    Services.scriptSecurityManager.createContentPrincipal(
      Services.io.newURI(origin),
      {}
    )
  );
}

add_setup(function () {
  do_get_profile();
  Services.prefs.setIntPref(
    "browser.cache.disk.index.update_start_delay_ms",
    0
  );
});

add_task(async function test_two_origins() {
  await createEntries();
  clearOrigin(HTTP);
  clearOrigin(HTTPS);
  await wait_for_context_eviction();
  Assert.equal(await count_cache2_entry_files(), 2);
  await checkAndRemoveEntries([
    [HTTP, NEW],
    [HTTPS, NEW],
    [OTHER, NORMAL],
    [KEPT, NORMAL],
  ]);
});

add_task(async function test_origin_and_base_domain() {
  await createEntries();
  clearOrigin(HTTPS);
  Services.cache2.clearBaseDomain("foo.bar");
  await wait_for_context_eviction();
  Assert.equal(await count_cache2_entry_files(), 2);
  await checkAndRemoveEntries([
    [HTTP, NORMAL],
    [HTTPS, NEW],
    [OTHER, NEW],
    [KEPT, NORMAL],
  ]);
});

add_task(async function test_two_base_domains() {
  await createEntries();
  Services.cache2.clearBaseDomain("example.net");
  Services.cache2.clearBaseDomain("foo.bar");
  await wait_for_context_eviction();
  Assert.equal(await count_cache2_entry_files(), 1);
  await checkAndRemoveEntries([
    [HTTP, NEW],
    [HTTPS, NEW],
    [OTHER, NEW],
    [KEPT, NORMAL],
  ]);
});

add_task(async function test_restart_during_eviction() {
  await createEntries();
  // The shutdown runs before the eviction, but after the clears have been noted
  // on the disk. It spins the event loop while it waits for the IO thread.
  const testing = Services.cache2.QueryInterface(Ci.nsICacheTesting);
  testing.suspendCacheIOThread(7);
  clearOrigin(HTTPS);
  Services.cache2.clearBaseDomain("foo.bar");
  executeSoon(() => testing.resumeCacheIOThread());
  testing.shutdownCacheForTesting();
  testing.startupCacheForTesting();
  await new Promise(wait_for_cache_index);
  // The cache looks for unfinished evictions when it opens the first entry.
  await openEntry(NORMAL, KEPT + "/a");
  await wait_for_context_eviction();
  Assert.equal(await count_cache2_entry_files(), 2);
  await checkAndRemoveEntries([
    [HTTP, NORMAL],
    [HTTPS, NEW],
    [OTHER, NEW],
    [KEPT, NORMAL],
  ]);
});

add_task(async function test_open_during_eviction() {
  await createEntries();
  // Keep the evictor from deleting files, as if the disk were slow.
  const testing = Services.cache2.QueryInterface(Ci.nsICacheTesting);
  testing.suspendCacheIOThread(7);
  clearOrigin(HTTPS);
  const opened = Promise.all([
    openEntry(NORMAL, HTTP + "/a"),
    openEntry(NEW, HTTPS + "/a"),
    openEntry(NORMAL, KEPT + "/a"),
  ]);
  testing.resumeCacheIOThread();
  await opened;
  await wait_for_context_eviction();
  await checkAndRemoveEntries([[OTHER, NORMAL]]);
});
