const PREF_SETTINGS_SERVER = "services.settings.server";

// content_signing_onecrl_ee_expired.pem of security/manager/ssl/tests/unit.
const EXPIRED_CERT = `-----BEGIN CERTIFICATE-----
MIICTjCCATagAwIBAgIUOQNrYQz01j0SirgoHMLKbtGL9RowDQYJKoZIhvcNAQEL
BQAwETEPMA0GA1UEAwwGaW50LUNBMCIYDzIwMTMwMTAxMDAwMDAwWhgPMjAxNDAx
MDEwMDAwMDBaMBwxGjAYBgNVBAMMEWVlLWludC1DQS1leHBpcmVkMHYwEAYHKoZI
zj0CAQYFK4EEACIDYgAEoWhyQzYrXHsYifN5FUYVocc/tI3uhj4CKRXbYI4lLeS3
Ey2ozpjoMVNOapwMCwnI1jmt6DIG5bqBNHOhH6Mw4F2oyW5Dg/4nhz2pcQO+KIjP
8ALwWvcaH93Mg3SqbqnOoz0wOzATBgNVHSUEDDAKBggrBgEFBQcDAzAkBgNVHREE
HTAbghlvbmVDUkwtc2lnbmVyLm1vemlsbGEub3JnMA0GCSqGSIb3DQEBCwUAA4IB
AQBZJPo4llgMe5588+BnRLnFguspIiwMWmTeqCfi8VQBx/tUwRiTizbU7J2Yh9bo
yZEPKfPSP2o8J0eSUgvXdVOxU1fNRuocsVfXUlveq5x10ddjXBT9X4AY1mtR7HJw
hl/7269N8b4itfrfvZmCBToJayjv0I2N84bqjpOnXJ/iB5YVdk8oZIJDXWi4SR3B
E9IejwA1fikpt++RjpJSZ1BSNU7FfiyGGUonxHDoP/29znaOJnpAqaH5LVJCRkfN
H12vePBbunZd+ay5r+mMJPaXR+V2sY8OaOfcrPSHQLa8Eb/EEhBuITMKkOucohjx
zqvM6S2iOI9GbwHClybEHRO7
-----END CERTIFICATE-----`;

let server;
let client;

async function clear_state() {
  await client.db.clear();
}

function setJSONResponse(response, changeset) {
  response.setStatusLine(null, 200, "OK");
  response.setHeader("Content-Type", "application/json; charset=UTF-8");
  response.setHeader("Date", new Date().toUTCString());
  response.write(JSON.stringify(changeset));
}

add_setup(() => {
  Services.prefs.setStringPref("services.settings.loglevel", "debug");

  // Set up an HTTP Server
  server = new HttpServer();
  server.start(-1);

  Services.prefs.setStringPref(
    PREF_SETTINGS_SERVER,
    `http://localhost:${server.identity.primaryPort}/v1`
  );

  client = RemoteSettings("some-cid");

  const bodies = {
    // First successful sync at timestamp=333
    "/v1/buckets/main/collections/some-cid/changeset?_expected=333": {
      timestamp: 333,
      metadata: {
        signatures: [{ signature: "abc", x5u: "data:text/plain;base64,pem" }],
      },
      changes: [
        { id: "rid2", last_modified: 22 },
        { id: "rid1", last_modified: 11 },
      ],
    },
    // Client fetches with _expected=222&_since=333
    "/v1/buckets/main/collections/some-cid/changeset?_expected=222&_since=333":
      {
        timestamp: 222,
        metadata: {
          signatures: [{ signature: "ghi", x5u: "data:text/plain;base64,pem" }],
        },
        changes: [{ id: "rid1", last_modified: 11 }],
      },
    // Client refetches full collection with _expected=222 after signature fails.
    "/v1/buckets/main/collections/some-cid/changeset?_expected=222": {
      timestamp: 222,
      metadata: {
        signatures: [{ signature: "ghi", x5u: "data:text/plain;base64,pem" }],
      },
      changes: [{ id: "rid1", last_modified: 11 }],
    },
    // A newer changeset whose certificate chain can't be fetched.
    "/v1/buckets/main/collections/some-cid/changeset?_expected=555&_since=333":
      {
        timestamp: 555,
        metadata: {
          signatures: [
            { signature: "abc", x5u: "http://localhost:1/unreachable.pem" },
          ],
        },
        changes: [{ id: "rid5", last_modified: 555 }],
      },
    // Metadata for local data that is up-to-date.
    "/v1/buckets/main/collections/some-cid/changeset?_expected=333&_since=333":
      {
        timestamp: 333,
        metadata: {
          signatures: [{ signature: "abc", x5u: "data:text/plain;base64,pem" }],
        },
        changes: [],
      },
    // Metadata with an invalid signature, when local data is up-to-date.
    "/v1/buckets/main/collections/some-cid/changeset?_expected=666&_since=666":
      {
        timestamp: 666,
        metadata: {
          signatures: [{ signature: "bad", x5u: "data:text/plain;base64,pem" }],
        },
        changes: [],
      },
    // A newer changeset with an invalid signature, also from scratch.
    "/v1/buckets/main/collections/some-cid/changeset?_expected=666&_since=333":
      {
        timestamp: 666,
        metadata: {
          signatures: [{ signature: "bad", x5u: "data:text/plain;base64,pem" }],
        },
        changes: [{ id: "rid6", last_modified: 666 }],
      },
    "/v1/buckets/main/collections/some-cid/changeset?_expected=666": {
      timestamp: 666,
      metadata: {
        signatures: [{ signature: "bad", x5u: "data:text/plain;base64,pem" }],
      },
      changes: [{ id: "rid6", last_modified: 666 }],
    },
  };
  const handler = (request, response) => {
    const body = bodies[`${request.path}?${request.queryString}`];
    if (!body) {
      const err = new Error(
        `Unexpected request ${request.path}?${request.queryString}`
      );
      console.error(err);
      throw err;
    }
    setJSONResponse(response, body);
  };
  Object.keys(bodies).map(path =>
    server.registerPathHandler(path.split("?")[0], handler)
  );

  // In this test suite, the only valid data is the one at timestamp=222 or timestamp=333, but not a mix of the two.
  let backup = client._verifier;
  client._verifier = {
    asyncVerifyContentSignature: serialized => {
      return (
        serialized ==
          '{"collection":"main/some-cid","data":[{"id":"rid2","last_modified":22}],"last_modified":"444"}' ||
        serialized ==
          '{"collection":"main/some-cid","data":[{"id":"rid1","last_modified":11},{"id":"rid2","last_modified":22}],"last_modified":"333"}' ||
        serialized ==
          '{"collection":"main/some-cid","data":[{"id":"rid1","last_modified":11}],"last_modified":"222"}'
      );
    },
  };

  registerCleanupFunction(() => {
    client._verifier = backup;
    server.stop(() => {});
    Services.prefs.clearUserPref(PREF_SETTINGS_SERVER);

    Services.prefs.clearUserPref("services.settings.loglevel");
  });
});

add_task(clear_state);

add_task(
  async function test_older_changeset_is_ignored_if_local_signature_is_valid() {
    await client.maybeSync(333);
    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [333, ["rid1", "rid2"]]
    );

    await client.maybeSync(222);

    // The client should detect that timestamp is older,
    // but it ignores it because local data is good.
    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [333, ["rid1", "rid2"]]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_older_changeset_is_imported_if_local_signature_mismatches() {
    // Import some data in the local DB. Signature will be bad.
    await client.db.importChanges(
      {
        signatures: [{ signature: "abc", x5u: "data:text/plain;base64,pem" }],
      },
      333,
      [{ id: "myid", last_modified: 1234 }]
    );
    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [333, ["myid"]]
    );

    await client.maybeSync(222);

    // The client should detect that timestamp is older,
    // but will replace local data with this old data.
    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [222, ["rid1"]]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_older_changeset_is_ignored_if_local_metadata_is_missing() {
    // Eg. records loaded from a packaged dump.
    await client.db.importChanges({}, 333, [
      { id: "myid", last_modified: 1234 },
    ]);

    await client.maybeSync(222);

    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [333, ["myid"]]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_older_changeset_is_ignored_if_local_chain_is_unreachable() {
    await client.db.importChanges(
      {
        signatures: [
          { signature: "abc", x5u: "http://localhost:1/unreachable.pem" },
        ],
      },
      333,
      [{ id: "myid", last_modified: 1234 }]
    );

    await client.maybeSync(222);

    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [333, ["myid"]]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_older_changeset_is_ignored_if_local_chain_is_expired() {
    await client.db.importChanges(
      {
        signatures: [
          {
            signature: "abc",
            x5u: `data:text/plain,${encodeURIComponent(EXPIRED_CERT)}`,
          },
        ],
      },
      333,
      [{ id: "myid", last_modified: 1234 }]
    );

    await client.maybeSync(222);

    Assert.deepEqual(
      [
        await client.db.getLastModified(),
        (await client.get()).map(({ id }) => id),
      ],
      [333, ["myid"]]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_local_data_is_kept_if_no_chain_is_reachable_for_newer_changeset() {
    await client.db.importChanges(
      {
        signatures: [
          { signature: "abc", x5u: "http://localhost:1/unreachable.pem" },
        ],
      },
      333,
      [{ id: "myid", last_modified: 1234 }]
    );

    await Assert.rejects(
      client.maybeSync(555),
      RemoteSettingsClient.CertFetchError,
      "Sync fails because the newer changeset can't be verified"
    );

    Assert.equal(await client.db.getLastModified(), 333);
    Assert.deepEqual(
      (await client.db.list()).map(({ id }) => id),
      ["myid"]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_local_data_without_metadata_is_kept_if_newer_changeset_is_invalid() {
    await client.db.importChanges({}, 333, [
      { id: "myid", last_modified: 1234 },
    ]);

    await Assert.rejects(
      client.maybeSync(666),
      RemoteSettingsClient.InvalidSignatureError,
      "Sync fails because the newer changeset is invalid"
    );

    Assert.equal(await client.db.getLastModified(), 333);
    Assert.deepEqual(
      (await client.db.list()).map(({ id }) => id),
      ["myid"]
    );
  }
);
add_task(clear_state);

add_task(async function test_corrupted_local_data_is_cleared() {
  await client.db.importChanges(
    { signatures: [{ signature: "abc", x5u: "data:text/plain;base64,pem" }] },
    333,
    [{ id: "myid", last_modified: 1234 }]
  );

  await Assert.rejects(
    client.maybeSync(666),
    RemoteSettingsClient.InvalidSignatureError,
    "Sync fails because the newer changeset is invalid"
  );

  Assert.equal(await client.db.getLastModified(), null);
});
add_task(clear_state);

add_task(
  async function test_older_changeset_is_ignored_if_dump_replaced_synced_data() {
    await client.db.importChanges(
      { signatures: [{ signature: "abc", x5u: "data:text/plain;base64,pem" }] },
      111,
      [{ id: "synced", last_modified: 111 }]
    );
    // Eg. an application update that ships a newer dump.
    await RemoteSettingsWorker._execute("_test_only_import", [
      client.bucketName,
      client.collectionName,
      [{ id: "dumped", last_modified: 333 }],
      333,
    ]);
    Assert.equal(
      await client.db.getMetadata(),
      null,
      "The signature of the replaced data is gone"
    );

    await client.maybeSync(222);

    Assert.equal(await client.db.getLastModified(), 333);
    Assert.deepEqual(
      (await client.db.list()).map(({ id }) => id),
      ["dumped"]
    );
  }
);
add_task(clear_state);

add_task(
  async function test_invalid_metadata_is_not_stored_if_data_is_up_to_date() {
    // Eg. records loaded from a packaged dump.
    await client.db.importChanges(null, 666, [
      { id: "myid", last_modified: 1234 },
    ]);

    await Assert.rejects(
      client.maybeSync(666),
      RemoteSettingsClient.InvalidSignatureError,
      "Sync fails because the signature is invalid"
    );

    Assert.equal(await client.db.getMetadata(), null);
    Assert.equal(await client.db.getLastModified(), 666);
    Assert.deepEqual(
      (await client.db.list()).map(({ id }) => id),
      ["myid"]
    );
  }
);
add_task(clear_state);

add_task(async function test_metadata_is_not_attached_to_newer_data() {
  // Eg. records loaded from a packaged dump.
  await client.db.importChanges(null, 333, [
    { id: "rid1", last_modified: 11 },
    { id: "rid2", last_modified: 22 },
  ]);
  const { validateCollectionSignature } = client;
  client.validateCollectionSignature = async function (...args) {
    await validateCollectionSignature.apply(this, args);
    // Eg. the startup bundle is imported meanwhile.
    await this.db.importChanges(null, 444, [{ id: "new" }], { clear: true });
  };

  try {
    await client.maybeSync(333);
  } finally {
    delete client.validateCollectionSignature;
  }

  Assert.equal(await client.db.getLastModified(), 444);
  Assert.equal(await client.db.getMetadata(), null);
});
add_task(clear_state);

add_task(async function test_first_sync_replaces_records_without_timestamp() {
  await client.db.importChanges(undefined, undefined, [{ id: "leftover" }]);

  await client.maybeSync(333);

  Assert.deepEqual(
    (await client.db.list()).map(({ id }) => id),
    ["rid1", "rid2"],
    "Only the records covered by the signature are stored"
  );
});
add_task(clear_state);
