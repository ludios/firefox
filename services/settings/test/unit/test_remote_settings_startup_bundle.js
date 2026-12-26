const { Database } = ChromeUtils.importESModule(
  "resource://services-settings/Database.sys.mjs"
);
const { RemoteSettings } = ChromeUtils.importESModule(
  "resource://services-settings/remote-settings.sys.mjs"
);

let server;
let startupClients;

add_setup(async () => {
  // Disable signature verification of collections listed in test startup.json.mzlz4
  // since their metadata will eventually expire.
  startupClients = [
    "message-groups",
    "nimbus-desktop-experiments",
    "search-categorization",
    "tracking-protection-lists",
    "query-stripping",
    "cfr",
  ].map(id => {
    const c = RemoteSettings(id);
    c.verifySignature = false;
    return c;
  });

  // Setup an HTTP server to serve the 'startup.json.mzlz4' bundle.
  server = new HttpServer();
  server.start(-1);
  server.registerDirectory(
    "/cdn/bundles/",
    do_get_file("test_remote_settings_startup_bundle")
  );
  server.registerPathHandler("/v1/", (request, response) => {
    response.write(
      JSON.stringify({
        capabilities: {
          attachments: {
            base_url: `http://localhost:${server.identity.primaryPort}/cdn/`,
          },
        },
      })
    );
    response.setHeader("Content-Type", "application/json; charset=UTF-8");
    response.setStatusLine(null, 200, "OK");
  });
  Services.prefs.setStringPref(
    "services.settings.server",
    `http://localhost:${server.identity.primaryPort}/v1`
  );
  registerCleanupFunction(() => {
    server.stop(() => {});
    Services.prefs.clearUserPref("services.settings.loglevel");
  });
});

async function clear_state() {
  await Database.destroy();
  RemoteSettings._ongoingExtractBundlePromise = null;
}

add_task(async function test_bundle_is_pulled_when_get_needs_sync() {
  const client = startupClients[0];

  Assert.ok(
    !(await Utils.hasLocalDump(client.bucketName, client.collectionName)),
    "Client has no packaged dump"
  );

  const records = await client.get();

  Assert.equal(records.length, 6, "Records were read from startup bundle");
});
add_task(clear_state);

add_task(
  async function test_signature_of_extracted_data_from_bundle_is_verified() {
    const c = RemoteSettings("tracking-protection-lists"); // part of startup.json.mzlz4
    c.verifySignature = true;

    let called = null;
    c.validateCollectionSignature = (records, timestamp, metadata) => {
      called = { records, timestamp, metadata };
    };

    await c.get();

    Assert.ok(!!called.records.length);
    Assert.greaterOrEqual(called.timestamp, 1694684362860);
    Assert.ok(called.metadata.flags.includes("startup"));
  }
);
add_task(clear_state);

add_task(async function test_bundle_is_not_importent_when_signature_fails() {
  const c = RemoteSettings("tracking-protection-lists"); // part of startup.json.mzlz4
  c.verifySignature = true;

  let called = false;
  c.validateCollectionSignature = () => {
    called = true;
    throw new Error("boom!");
  };

  let error;
  try {
    await c.get({ emptyListFallback: false });
    Assert.ok(false, ".get() should fail without network");
  } catch (e) {
    error = e;
  }
  Assert.ok(called, "Signature was verified");
  Assert.equal(
    error.name,
    "UnknownCollectionError",
    ".get() fails without network and with bad startup bundle"
  );
});
add_task(clear_state);

add_task(async function test_sync_occurs_if_collection_not_part_of_bundle() {
  const c = RemoteSettings("foo");

  let error;
  try {
    await c.get({ emptyListFallback: false });
    Assert.ok(false, ".get() should fail when bundle disabled");
  } catch (e) {
    error = e;
  }
  Assert.equal(
    error.name,
    "UnknownCollectionError",
    ".get() fails to sync data"
  );
});
add_task(clear_state);

add_task(async function test_several_clients_wait_for_bundle() {
  // several clients calling .get() in parallel will all take content from bundle.
  const results = await Promise.allSettled(
    startupClients.map(c => c.get({ emptyListFallback: false }))
  );

  Assert.deepEqual(
    [6, 70, 5, "UnknownCollectionError", 3, 11],
    results.map(({ status, value, reason }) =>
      status == "fulfilled" ? value.length : reason.name
    )
  );
});
add_task(clear_state);

async function pullBundle(changesets) {
  const backup = Utils.fetchChangesetsBundle;
  Utils.fetchChangesetsBundle = async () => changesets;
  try {
    return await RemoteSettings.pullStartupBundle();
  } finally {
    Utils.fetchChangesetsBundle = backup;
  }
}

function signedMetadata(bucket, id) {
  return {
    bucket,
    id,
    signatures: [{ signature: "abc", x5u: "data:text/plain;base64,pem" }],
  };
}

add_task(async function test_signature_is_verified_over_the_stored_records() {
  const c = RemoteSettings("duplicates");
  c._verifier = {
    asyncVerifyContentSignature: async serialized =>
      serialized ==
      '{"collection":"main/duplicates","data":[{"id":"a","last_modified":1}],"last_modified":"42"}',
  };
  const metadata = signedMetadata("main", "duplicates");
  const signed = { id: "a", last_modified: 1 };

  for (const changes of [
    [signed, { id: "evil", v: "unsigned" }, { id: "evil", deleted: true }],
    [{ id: "a", v: "unsigned" }, { ...signed, deleted: true }, signed],
    [signed, { id: "a", v: "unsigned" }],
  ]) {
    await pullBundle([{ metadata, timestamp: 42, changes }]);
    const stored = await c.db.list().catch(() => []);
    Assert.ok(
      !stored.some(r => r.v == "unsigned"),
      `No unsigned record was stored (${JSON.stringify(stored)})`
    );
    await clear_state();
  }

  Assert.deepEqual(
    await pullBundle([
      {
        metadata,
        timestamp: 42,
        changes: [signed, { id: "b", last_modified: 2, deleted: true }],
      },
    ]),
    ["main/duplicates"],
    "Tombstones are applied before the signature is verified"
  );
  Assert.deepEqual(await c.db.list(), [signed]);
});
add_task(clear_state);

add_task(async function test_bundle_does_not_register_clients() {
  await pullBundle([
    {
      metadata: { bucket: "main", id: "not-registered", signatures: [] },
      timestamp: 42,
      changes: [],
    },
  ]);

  const c = RemoteSettings("not-registered", {
    bucketName: "security-state",
    signerName: "onecrl.content-signature.mozilla.org",
  });

  Assert.equal(c.identifier, "security-state/not-registered");
  Assert.equal(c.signerName, "onecrl.content-signature.mozilla.org");
});
add_task(clear_state);

add_task(async function test_bundle_is_imported_for_other_bucket_than_client() {
  const registered = RemoteSettings("same-name");
  const other = new RemoteSettingsClient("same-name", {
    bucketName: "security-state",
  });
  const verified = [];
  const { validateCollectionSignature } = RemoteSettingsClient.prototype;
  RemoteSettingsClient.prototype.validateCollectionSignature =
    async function () {
      verified.push([this.identifier, this.signerName]);
    };

  let pulled;
  try {
    pulled = await pullBundle([
      {
        metadata: signedMetadata("security-state", "same-name"),
        timestamp: 42,
        changes: [{ id: "a", last_modified: 1 }],
      },
    ]);
  } finally {
    RemoteSettingsClient.prototype.validateCollectionSignature =
      validateCollectionSignature;
  }

  Assert.deepEqual(pulled, ["security-state/same-name"]);
  Assert.deepEqual(verified, [
    ["security-state/same-name", "onecrl.content-signature.mozilla.org"],
  ]);
  Assert.equal(await registered.db.getLastModified(), null);
  Assert.equal(await other.db.getLastModified(), 42);
  Assert.equal(RemoteSettings("same-name"), registered);
});
add_task(clear_state);

add_task(async function test_bundle_does_not_replace_newer_local_data() {
  const c = RemoteSettings("rollback");
  c._verifier = { asyncVerifyContentSignature: async () => true };
  const local = [{ id: "new", last_modified: 333 }];
  const metadata = signedMetadata("main", "rollback");
  await c.db.importChanges(metadata, 333, local);

  for (const timestamp of [222, 333]) {
    Assert.deepEqual(
      await pullBundle([
        { metadata, timestamp, changes: [{ id: "old", last_modified: 222 }] },
      ]),
      [],
      `Changeset of ${timestamp} was not imported`
    );
    Assert.equal(await c.db.getLastModified(), 333);
    Assert.deepEqual(await c.db.list(), local);
    RemoteSettings._ongoingExtractBundlePromise = null;
  }

  Assert.deepEqual(
    await pullBundle([
      {
        metadata,
        timestamp: 444,
        changes: [{ id: "newer", last_modified: 444 }],
      },
    ]),
    ["main/rollback"]
  );
  Assert.equal(await c.db.getLastModified(), 444);
});
add_task(clear_state);

add_task(async function test_malformed_changesets_are_skipped() {
  const c = RemoteSettings("well-formed");
  c._verifier = { asyncVerifyContentSignature: async () => true };
  const metadata = signedMetadata("main", "well-formed");
  const changes = [{ id: "a", last_modified: 1 }];

  Assert.deepEqual(
    await pullBundle([
      null,
      { timestamp: 42, changes },
      { metadata, timestamp: 42 },
      { metadata, timestamp: 42, changes: [null] },
      { metadata, timestamp: "42", changes },
      { metadata, changes },
      { metadata, timestamp: 41, changes },
    ]),
    ["main/well-formed"]
  );
  Assert.equal(await c.db.getLastModified(), 41);
});
add_task(clear_state);

add_task(async function test_preview_changesets_are_skipped() {
  const c = RemoteSettings("previewed");
  c.verifySignature = false;
  await c.db.importChanges({}, 100, [{ id: "a" }]);

  Assert.deepEqual(
    await pullBundle([
      {
        metadata: { bucket: "main", id: "previewed" },
        timestamp: 100,
        changes: [{ id: "a" }],
      },
      {
        metadata: { bucket: "main-preview", id: "previewed" },
        timestamp: 120,
        changes: [{ id: "unreviewed" }],
      },
    ]),
    []
  );
  Assert.deepEqual(await c.db.list(), [{ id: "a" }]);
});
add_task(clear_state);

add_task(async function test_bundle_does_not_replace_data_of_parallel_sync() {
  const c = RemoteSettings("parallel");
  const metadata = signedMetadata("main", "parallel");
  const { importChanges } = c.db;
  c._verifier = { asyncVerifyContentSignature: async () => true };
  c.db.importChanges = async function (...args) {
    await importChanges.call(this, metadata, 333, [{ id: "synced" }]);
    return importChanges.apply(this, args);
  };

  Assert.deepEqual(
    await pullBundle([{ metadata, timestamp: 222, changes: [{ id: "old" }] }]),
    []
  );
  Assert.equal(await c.db.getLastModified(), 333);
  Assert.deepEqual(await c.db.list(), [{ id: "synced" }]);
});
add_task(clear_state);
