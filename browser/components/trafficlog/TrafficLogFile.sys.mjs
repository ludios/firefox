/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** @import { OpenedConnection } from "resource://gre/modules/Sqlite.sys.mjs" */

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { Sqlite } from "resource://gre/modules/Sqlite.sys.mjs";
import {
  clearInterval,
  setInterval,
} from "resource://gre/modules/Timer.sys.mjs";

const INTERRUPT_INTERVAL_MS = 1000;

const SCHEMA_VERSION = 1;

// "ai-notes/Recording the traffic of chosen sites.md" explains the columns.
// Scripts depend on this: increase SCHEMA_VERSION with every change.
const SCHEMA = [
  `CREATE TABLE recording (
    run             TEXT NOT NULL,
    site            TEXT NOT NULL,
    host            TEXT NOT NULL,
    profile         TEXT NOT NULL,
    firefox_version TEXT NOT NULL,
    build_id        TEXT NOT NULL,
    started         INTEGER NOT NULL,
    ended           INTEGER,
    end_reason      TEXT CHECK (end_reason IN
      ('day over', 'directory changed', 'switched off', 'shutdown',
       'write failed', 'interrupted'))
  ) STRICT`,
  `CREATE TABLE exchange (
    id                   INTEGER PRIMARY KEY,
    redirected_from      INTEGER,
    started              INTEGER NOT NULL,
    destination          TEXT NOT NULL,
    page_url             TEXT,
    tab                  INTEGER,
    container            INTEGER NOT NULL,
    method               TEXT NOT NULL,
    url                  TEXT NOT NULL,
    request_headers      TEXT NOT NULL,
    request_body         INTEGER REFERENCES body,
    responded            INTEGER,
    source               TEXT CHECK (source IN ('network', 'cache', 'revalidated')),
    protocol             TEXT,
    remote_address       TEXT,
    remote_port          INTEGER,
    status               INTEGER,
    status_text          TEXT,
    response_headers     TEXT,
    revalidation_status  INTEGER,
    revalidation_headers TEXT,
    encoded_size         INTEGER,
    response_body        INTEGER REFERENCES body,
    ended                INTEGER,
    result               TEXT
  ) STRICT`,
  `CREATE TABLE body (
    id       INTEGER PRIMARY KEY,
    encoding TEXT
  ) STRICT`,
  `CREATE TABLE body_chunk (
    id   INTEGER PRIMARY KEY,
    body INTEGER NOT NULL REFERENCES body,
    time INTEGER NOT NULL,
    data BLOB NOT NULL
  ) STRICT`,
  `CREATE INDEX body_chunk_body ON body_chunk (body)`,
  `CREATE TABLE websocket_message (
    id        INTEGER PRIMARY KEY,
    exchange  INTEGER NOT NULL REFERENCES exchange,
    time      INTEGER NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('sent', 'received')),
    type      TEXT NOT NULL CHECK (type IN
      ('text', 'binary', 'close', 'ping', 'pong')),
    data      ANY NOT NULL
  ) STRICT`,
  `CREATE INDEX websocket_message_exchange ON websocket_message (exchange)`,
];

function safeFileName(name) {
  return name.replace(/[^\w.-]/g, "_");
}

/** This run of Firefox. */
const RUN = (() => {
  let host = Services.dns.myHostName;
  let profile = PathUtils.filename(PathUtils.profileDir);
  let started = Services.startup.getStartupInfo().process.toISOString();
  return {
    run: `${started} ${host} ${profile}`,
    host,
    profile,
    firefox_version: AppConstants.MOZ_APP_VERSION_DISPLAY,
    build_id: AppConstants.MOZ_BUILDID,
  };
})();

const FILE_NAME_END = `_${safeFileName(RUN.host)}_${safeFileName(RUN.profile)}.sqlite`;

function insertStatement(table, row) {
  let columns = Object.keys(row);
  // Storage binds an empty array as NULL.
  let values = columns.map(name =>
    name == "data" ? "ifnull(:data, x'')" : `:${name}`
  );
  return [
    `INSERT OR REPLACE INTO ${table} (${columns.join(", ")})
     VALUES (${values.join(", ")})`,
    { ...row },
  ];
}

/**
 * Closes a recording and removes the -wal and -shm files, which it has while it
 * is being written. Then it is a single file that never changes again.
 *
 * @param {OpenedConnection} connection
 * @param {string} path
 * @throws If another program has the file open. Then nothing is removed.
 */
async function seal(connection, path) {
  let timer;
  try {
    // Most of the work, which may take as long as it needs.
    await connection.execute("PRAGMA wal_checkpoint(TRUNCATE)");

    // Storage would retry this until no other program has the file open. Some
    // interrupts get lost between two tries.
    timer = setInterval(() => connection.interrupt(), INTERRUPT_INTERVAL_MS);
    let [row] = await connection.execute("PRAGMA journal_mode = DELETE");
    if (row?.getResultByIndex(0) != "delete") {
      throw new Error("Another program has the file open");
    }
  } finally {
    clearInterval(timer);
    await connection.close();
  }
  // Storage has emptied them, but keeps them.
  await IOUtils.remove(`${path}-wal`);
  await IOUtils.remove(`${path}-shm`);
}

async function finishLeftover(path) {
  let connection = await Sqlite.openConnection({ path });
  try {
    // Firefox may have crashed before it could create the tables.
    if (await connection.getSchemaVersion()) {
      await connection.execute(
        "UPDATE recording SET end_reason = 'interrupted' WHERE end_reason IS NULL"
      );
    }
  } catch (e) {
    await connection.close();
    throw e;
  }
  await seal(connection, path);
}

/**
 * A database with what one site sent and received on one day.
 */
export class TrafficLogFile {
  /** Paths of the files that are open. */
  static #openPaths = new Set();

  #started = new Date();
  /** @type {Promise<OpenedConnection>|undefined} */
  #connection;
  /** Statements that wait to be written: [sql, params, size][] */
  #queue = [];
  /** @type {Promise<void>|null} */
  #writing = null;

  /** @type {string|null} Is null until it is opened. */
  path = null;

  /** Number of bytes of bodies and messages that wait to be written. */
  unwrittenSize = 0;

  /** Cache entry ID => ID of the body that this file has of it. */
  bodiesByCacheEntry = new Map();

  /**
   * @param {string} directory
   * @param {string} site
   */
  constructor(directory, site) {
    this.directory = directory;
    this.site = site;
    this.day = TrafficLogFile.dayOf(this.#started);
  }

  static dayOf(date) {
    return date.toISOString().slice(0, 10);
  }

  async #open() {
    // This throws if the user has chosen something that isn't a full path.
    this.path = PathUtils.join(
      this.directory,
      safeFileName(this.site),
      this.#started.toISOString().replaceAll(":", "-") + FILE_NAME_END
    );
    TrafficLogFile.#openPaths.add(this.path);
    await IOUtils.makeDirectory(this.directory, { permissions: 0o700 });
    await IOUtils.makeDirectory(PathUtils.parent(this.path), {
      permissions: 0o700,
    });
    let connection = await Sqlite.openConnection({
      path: this.path,
      openNotExclusive: true,
    });
    try {
      await connection.execute("PRAGMA journal_mode = WAL");
      await connection.executeTransaction(async () => {
        for (let statement of SCHEMA) {
          await connection.execute(statement);
        }
        await connection.execute(
          ...insertStatement("recording", {
            ...RUN,
            site: this.site,
            started: this.#started.getTime() * 1000,
          })
        );
        await connection.setSchemaVersion(SCHEMA_VERSION);
      });
    } catch (e) {
      await connection.close();
      throw e;
    }
    return connection;
  }

  /**
   * Queues a statement for the next `write()`.
   *
   * @param {string} sql
   * @param {object} params
   * @param {number} [size=0]
   *   Size of the data, if it can be large.
   */
  execute(sql, params, size = 0) {
    this.#queue.push([sql, params, size]);
    this.unwrittenSize += size;
  }

  /**
   * Queues a row, which replaces one with the same ID.
   *
   * @param {string} table
   * @param {object} row
   * @param {number} [size=0]
   */
  put(table, row, size = 0) {
    this.execute(...insertStatement(table, row), size);
  }

  /**
   * Writes and commits everything that is queued. What can't be written stays
   * in the queue.
   *
   * @returns {Promise<void>}
   */
  write() {
    this.#writing ??= this.#writeQueue().finally(() => {
      this.#writing = null;
    });
    return this.#writing;
  }

  async #writeQueue() {
    while (this.#queue.length) {
      this.#connection ??= this.#open();
      let connection = await this.#connection;
      let batch = this.#queue;
      this.#queue = [];
      try {
        await connection.executeTransaction(async () => {
          // One at a time, so that the main thread doesn't copy a lot of data
          // in one go.
          for (let [sql, params] of batch) {
            await connection.executeCached(sql, params);
          }
        });
      } catch (e) {
        this.#queue = batch.concat(this.#queue);
        throw e;
      }
      for (let [, , size] of batch) {
        this.unwrittenSize -= size;
      }
    }
  }

  /**
   * Writes the rest and closes the file.
   *
   * @param {string} reason
   *   Value of `recording.end_reason`.
   */
  async finish(reason) {
    this.execute("UPDATE recording SET ended = :ended, end_reason = :reason", {
      ended: Date.now() * 1000,
      reason,
    });
    try {
      while (this.#queue.length) {
        await this.write();
      }
      await seal(await this.#connection, this.path);
    } catch (e) {
      let connection = await this.#connection.catch(() => null);
      await connection?.close();
      throw e;
    } finally {
      TrafficLogFile.#openPaths.delete(this.path);
    }
  }

  /**
   * Finishes the files that this profile had to leave behind, because Firefox
   * crashed or because another program was reading them.
   *
   * @param {string} directory
   */
  static async finishLeftovers(directory) {
    for (let siteDirectory of await IOUtils.getChildren(directory, {
      ignoreAbsent: true,
    })) {
      // Other files may be there too, such as an export.
      let paths = await IOUtils.getChildren(siteDirectory).catch(() => []);
      for (let walPath of paths) {
        let path = walPath.replace(/-wal$/, "");
        if (
          path == walPath ||
          !path.endsWith(FILE_NAME_END) ||
          this.#openPaths.has(path)
        ) {
          continue;
        }
        await finishLeftover(path).catch(e =>
          console.error(`Can't finish the recording ${path} yet:`, e)
        );
      }
    }
  }
}
