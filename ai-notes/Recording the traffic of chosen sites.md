# Recording the traffic of chosen sites

While recording is on for a site such as `x.com` or `discord.com`, Firefox keeps the HTTP exchanges and WebSocket messages of its pages, for scripts to read years later (see "What it can't see"). Built on 2027-01-01 in `browser/components/trafficlog/`.

- **Switch:** the toolbar button records the site of the current tab, until it is clicked again. The pref `browser.trafficlog.sites` has the list (`"discord.com x.com"`).
- **Files:** in `traffic-log/` in the profile, or in the directory that `browser.trafficlog.directory` names. They hold cookies, tokens and posted passwords as they were sent, have no size limit, and are never deleted by Firefox. It creates these directories so that only the user can read them, but leaves the permissions of existing ones alone. "Refresh Firefox" makes a new profile and leaves them in the old one's folder.
- **Reading:** `browser/components/trafficlog/traffic_log.py`, as a module or a command: `jsonl` prints exchanges and messages as JSON Lines, `warc` converts the exchanges to WARC.

**In short:** SQLite files, at least one per site, day and run of Firefox, which never change once they are finished. WARC is an export, made outside Firefox. The recorder is privileged JS and needs no C++ change. "Tested" means: with the prototype in release Firefox 162.0.2, or with the component itself, against a local test server.

On 2027-01-01, the component also recorded visits to x.com (5 MB) and discord.com (47 MB, with a WebSocket), not logged in, over HTTP/2 and HTTP/3. Every body could be decoded and had the size that `Content-Length` said, where there was one, except for one beacon that Firefox cut off. Pages behind a login, calls and long sessions are untested.

"Site" means the registrable domain of the page in the address bar, from `channel.loadInfo.cookieJarSettings.partitionKey` through `ChromeUtils.getBaseDomainFromPartitionKey`. So recording `x.com` includes what its pages load from `twimg.com`, but not what other sites load from there, and not an image opened in a tab of its own. Requests without a partition key, such as Firefox's own, aren't recorded. Tested for pages, iframes, WebSockets, and dedicated, shared and service workers.

## Files

	DIR/x.com/2027-01-01T08-15-03.123Z_HOST_PROFILE.sqlite

While a file is being written, it has `-wal` and `-shm` files beside it, and the latest data is only in `-wal`. Backups should copy only files without them, because copies of a database and its `-wal` that are made while Firefox writes may not fit together. To copy such a file: `sqlite3 FILE ".backup COPY"`.

- At midnight UTC (up to a second later), every file is finished and the next request or message starts a new one. What is still open then goes on in the next file under the same IDs, with its rows in `exchange` and `body` written again. Within a run of Firefox (`recording.run`), no table has the same ID for two things, so a reader joins the files of a run by ID. It needs this for Discord, which can compress all that the server sends on a connection as one zlib or zstd stream: a message can then only be decoded with all earlier ones.
- Keeping a connection whole in one file would be simpler to read, but Firefox's parent process isn't told when a WebSocket drops (tested), so such a file might never be finished, and a tab that stays open for weeks would keep days of traffic out of the backup.
- To finish a file: take what the pipes still hold, set `ended`, commit, `PRAGMA wal_checkpoint(TRUNCATE)`, switch to `journal_mode = DELETE`, close, and delete the `-wal` and `-shm` files, which mozStorage leaves behind empty. The switch is impossible while a script has the file open, and mozStorage would retry it until the script closes the file, which would hang Firefox's shutdown. So it is interrupted after a second, and the file is finished later (tested). That relies on this fork's fix in mozStorage (`Connection::mInterruptCount`): before it, about 1 in 10 interrupts got lost in a test, because SQLite forgets one that arrives between two tries. Use `sharedMemoryCache: false` to test this within Firefox: otherwise, two connections of one process share their lock.
- Files are also finished when recording is switched off, when the directory changes, and at shutdown (`Sqlite.shutdown.addBlocker`). What a crash or a reading script prevented is made up for when Firefox next starts to record, at midnight, and when the directory changes: every file of this HOST and PROFILE in the current directory that still has a `-wal` file. PROFILE is the name of the profile's directory, whose lock proves that nobody writes to those files any more.
- No run of Firefox adds rows to another run's file, so Firefox needs no schema migrations. Scripts look at `user_version`.
- Scripts can read a file while it is being written, because Firefox opens it with `openNotExclusive` (tested).

## Schema

Times are microseconds since 1970, UTC.

```sql
PRAGMA user_version = 1;

CREATE TABLE recording (           -- always one row
  run             TEXT NOT NULL,   -- when Firefox started, HOST and PROFILE
  site            TEXT NOT NULL,
  host            TEXT NOT NULL,
  profile         TEXT NOT NULL,
  firefox_version TEXT NOT NULL,
  build_id        TEXT NOT NULL,
  started         INTEGER NOT NULL,
  ended           INTEGER,         -- NULL: still being written, or interrupted
  end_reason      TEXT CHECK (end_reason IN ('day over', 'directory changed', 'switched off', 'shutdown',
                    'write failed',      -- recording stopped there
                    'interrupted'))      -- by a crash or a full disk: the end may be missing
) STRICT;

CREATE TABLE exchange (
  id               INTEGER PRIMARY KEY,  -- channel.channelId, unique within a run
  redirected_from  INTEGER,              -- exchange.id of the last recorded one in the chain of redirects, maybe in an earlier file or in another site's
  started          INTEGER NOT NULL,
  destination      TEXT NOT NULL,        -- name of the nsIContentPolicy type: 'document', 'subdocument', 'fetch', 'xmlhttprequest', 'image', 'websocket', ...
  page_url         TEXT,                 -- of the tab, at the start; NULL for shared and service workers
  tab              INTEGER,              -- browserId, unique within a run
  container        INTEGER NOT NULL,     -- userContextId
  method           TEXT NOT NULL,
  url              TEXT NOT NULL,
  request_headers  TEXT NOT NULL,        -- all headers: JSON [[name, value], ...], each byte as U+0000 to U+00FF
  request_body     INTEGER REFERENCES body,  -- NULL: none
  responded        INTEGER,              -- this and all up to response_body: NULL if no response came
  source           TEXT CHECK (source IN ('network', 'cache', 'revalidated')),
  protocol         TEXT,                 -- 'http/1.1', 'h2', 'h3'
  remote_address   TEXT,
  remote_port      INTEGER,
  status           INTEGER,
  status_text      TEXT,
  response_headers TEXT,
  revalidation_status  INTEGER,          -- the server's own 304 or 206, if 'revalidated'
  revalidation_headers TEXT,
  encoded_size     INTEGER,              -- encodedBodySize, for comparing with Content-Length
  response_body    INTEGER REFERENCES body,  -- NULL: not visible to the recorder; an empty body has a row
  ended            INTEGER,              -- of a WebSocket: of the handshake. NULL: not known, e.g. still open
  result           TEXT                  -- 'NS_OK', 'NS_BINDING_ABORTED', ...
) STRICT;

CREATE TABLE body (
  id       INTEGER PRIMARY KEY,
  encoding TEXT        -- what is still to be undone: 'br', 'gzip', 'zstd', ... or ''; NULL: the end is missing here. If no later file has it either, try what the headers say
) STRICT;

CREATE TABLE body_chunk (
  id   INTEGER PRIMARY KEY,              -- in order of arrival within a body
  body INTEGER NOT NULL REFERENCES body,
  time INTEGER NOT NULL,                 -- when it was taken from the pipe, normally up to a second after it came
  data BLOB NOT NULL                     -- at most 1 MiB
) STRICT;
CREATE INDEX body_chunk_body ON body_chunk (body);

CREATE TABLE websocket_message (
  id        INTEGER PRIMARY KEY,
  exchange  INTEGER NOT NULL REFERENCES exchange,  -- the handshake: status 101, or 200 over HTTP/2
  time      INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('sent', 'received')),
  type      TEXT NOT NULL CHECK (type IN ('text', 'binary', 'close', 'ping', 'pong')),
  data      ANY NOT NULL                 -- TEXT for 'text', otherwise BLOB; whole, permessage-deflate undone
) STRICT;
CREATE INDEX websocket_message_exchange ON websocket_message (exchange);
```

Bodies are chunks so that a video or an event stream that stays open for days is saved while it arrives, without temporary files. After `kill -9`, the file was intact and had everything up to the last commit, at most about a second earlier (tested). After a power cut, more can be missing: what the system hadn't written to disk yet. `synchronous = FULL` would prevent that, at the price of an fsync per second.

`NS_OK` doesn't prove that a body is complete: when a server dropped the connection in the middle of a gzip body, Firefox reported `NS_OK` and the page got the truncated text (tested). Scripts should compare `encoded_size` with `Content-Length`, if the response has one and the method isn't `HEAD`.

## Recorder

All of this runs in the parent process.

- **Requests:** at `http-on-before-connect`, clone `uploadStream` (for an `nsIMIMEInputStream`, its `data`) and copy the clone through a pipe of 32 MB, so that a large file isn't read faster than it can be written. `encoding` is the request's own `Content-Encoding`. An upload that can't be cloned gets a row in `body` without data. Write the row with the headers known then, for requests that never get a response, and update them at examine time, because Firefox adds the conditional and range headers after before-connect. `redirected_from`: each recorded channel gets a property with its ID, because a redirect copies the properties of a channel to the next one (`HttpBaseChannel::SetupReplacementChannel`). The property is a double, because Firefox crashed on a Uint64 when it sent a page's channel to a content process (`dom/ipc/PropertyBagUtils.cpp`).
- **Responses:** install `nsIStreamListenerTee` into an unlimited `nsIPipe`, once per channel (a retry after a 401 fires examine again), at `http-on-examine-response`, `-cached-response` or `-merged-response`. Not for WebSockets, nor for a 301, 302, 303, 307 or 308 with `Location`: there, the tee would move on to the redirect's target. At a 304, wait for `-merged-response`. Read headers with `visitOriginalResponseHeaders`, which keeps several `Set-Cookie` lines apart. The server's own 304 or 206 is only there at `http-on-examine-response`, before the merge.
- **Writing:** once a second, move what the pipes hold into `body_chunk` and commit. Await each insert, so that the main thread never binds more than one chunk at a time. Set `journal_mode = WAL`, which isn't a default. If more than 64 MB of a site is unwritten, `suspend()` its channels and take nothing more from the pipes until it is written (tested: a 300 MB upload had at most 65 MB waiting). What a download brings within a second and WebSocket messages can exceed that. If a write fails, e.g. because the disk is full, stop recording the site, tell the user, and finish the file as `write failed` or, if that is impossible too, later as `interrupted`, so that the gap can't be taken for silence.
- **What is still encoded:** usually the tee gets the bytes as transferred, but sometimes the parent process has already decoded them. Then `decodedBodySize` is above 0 at `http-on-stop-request`, and `encoding` is `''`. Otherwise it is the `Content-Encoding` header, or `''` without one. It stays NULL if the body couldn't be copied to its end. Tested: page loads, worker fetches, cross-origin images sent with gzip, `multipart/x-mixed-replace` with gzip, and aborted bodies. Not tested: `dcb` and `dcz`. Don't go by `applyConversion` and `hasContentDecompressed`, which miss the multipart case.
- **Repeats from the cache:** at stop, remember `nsICacheInfoChannel.getCacheEntryId()` of each complete body. At `-cached-response`, or `-merged-response` after a 304, if the ID is known in this file, refer to that body and install no tee. Tested, also for scripts from the bytecode cache. Don't look at the ID at `http-on-examine-response`: when a page has changed, it is still that of the old version (tested).
- **Bytecode:** otherwise, if `alternativeDataType` isn't empty at stop, the tee got bytecode. Take the source from `getOriginalInputStream`, which is still encoded as the header says.
- **WebSockets:** `nsIWebSocketEventService.addListener(innerWindowID, ...)`. The window is the handshake's `loadInfo.innerWindowID`, but workers report under window 0, so match `httpChannelId`. The payload is a string with one byte per character (decode `text` as UTF-8), and `timeStamp` is in microseconds. Storage binds an empty array as NULL, hence the `ifnull` in `insertStatement`. Remove a window's listener at `window-global-destroyed`.
- **Private windows** aren't recorded (`nsIPrivateBrowsingChannel.isChannelPrivate`).
- **Switching on** with the button offers to reload the site's tabs without the cache. Otherwise open WebSockets are missed, and images in memory never reach the parent process. A connection that a shared or service worker keeps open stays unrecorded even so.

## Where in Firefox

| File in `browser/components/trafficlog/` | Contents |
|---|---|
| `TrafficLog.sys.mjs` | the switch, observers, WebSocket listeners, timer, shutdown |
| `TrafficLogRecorder.sys.mjs` | one site: turns channels and frames into rows |
| `TrafficLogFile.sys.mjs` | one database: schema, queue, commit, finish |
| `TrafficLogButton.sys.mjs` | the toolbar button and its messages |
| `trafficlog.manifest` | starts both before the UI, because restored tabs load soon after |
| `traffic_log.py` | reader and WARC export |
| `test/browser/` | `./mach test browser/components/trafficlog` |
| `test/test_traffic_log.py` | tests of the reader; run it directly, no test suite includes it |

Upstream's files with changes: `browser/components/moz.build` (`DIRS`), `browser/components/customizableui/CustomizableUI.sys.mjs` (the button's default place, so that "Restore Defaults" keeps it), `browser/app/profile/firefox.js` (prefs) and `browser/themes/shared/toolbarbutton-icons.css` (icon). The strings are in `browser/locales/en-US/browser/trafficLog.ftl`.

Scripts should use `traffic_log.py` instead of their own joins of chunks and files. Whoever changes the schema increases `SCHEMA_VERSION` in both places.

## Cost

On aclank at a load of 25 to 90, per MB on the main thread: 0.3 to 0.8 ms to read and 2.3 to 4.2 ms to bind. A video at 5 MB/s thus costs about 13 to 25 ms of each second. SQLite wrote about 70 MB/s. SHA-256 would add about 2 ms per MB, so leave hashing to scripts. If playback ever stutters, move reading and binding to C++ and keep the format.

## What it can't see

- Bodies of redirects, and of responses that opaque response blocking withholds from the page (tested: 0 bytes).
- Responses that a service worker makes up or takes from Cache Storage. Their original download is recorded, if recording was on then. Only the content process could see them (`service-worker-synthesized-response`).
- Repeated uses of images, scripts and styles in memory.
- That a WebSocket dropped without a close frame: its messages just stop.
- Uploads that a page streams (`fetch` with a `ReadableStream`), because they can't be cloned. Their row in `body` has no data and no `encoding`.
- The 401 before a login in Firefox's password dialog, 103 Early Hints, and trailers.
- WebRTC (calls), WebTransport, and the plain text of end-to-end encrypted messages.
- HTTP/2 and HTTP/3 frames, and chunked encoding.

## WARC export

`traffic_log.py warc` writes each exchange, except those of WebSockets, as `request` and `response` records (only the former if no response came) in HTTP/1.1 syntax, linked by `WARC-Concurrent-To`, with `WARC-IP-Address` if known and the proposed `WARC-Protocol`. Repeats from the cache are left out if the body is already there. The headers fit the stored body:

- Without `Transfer-Encoding`, `Trailer` and Firefox's own `X-Firefox-*`, and without `Content-Encoding` if `encoding` is `''`.
- `Content-Length` is the stored size, except for `HEAD`, 1xx, 204 and 304.
- An incomplete or unknown body has `WARC-Truncated`.

Each run of Firefox begins with a `warcinfo` record that names its version.

`Cookie`, `Set-Cookie` and `Authorization` are left out without `--with-credentials`, but URLs, bodies and other headers can contain credentials too.

WARC 1.1 has no record type for WebSocket messages. The [proposal](https://github.com/iipc/warc-specifications/issues/115) (a `resource` record with JSON Lines) is still open, so the export leaves WebSockets out, with their handshakes, and says so, until that is settled.

## Why not another format

- **WARC directly:** a record states its length before its content, so open streams would need temporary files or records in segments, which few tools read; WebSockets have no settled form; and finding anything needs a separate index.
- **HAR:** one JSON document, which can't be appended to, with binary bodies in base64.
- **A file per body beside SQLite:** tens of thousands of small files per day, which can get out of step with the database.
- **A log of our own (JSON Lines or CBOR):** simplest to write, but every reader needs our parser and an index.
- **mitmproxy or pcap:** outside Firefox. mitmproxy needs its own CA and shows sites a different TLS fingerprint; pcap can only be read with the TLS keys.

[Hoardy-Web](https://github.com/hoardy-tools/hoardy-web) is an extension that does much of this today, but it can't record WebSocket messages in Firefox, because extensions have no API for them.

## Decisions

The user decided on 2027-01-01: cookies are stored, there is a toolbar button, files go into the profile unless the pref names another directory, there is no size limit, files that are being written are in the same directory as the others, and the gaps under "What it can't see" are acceptable for now.
