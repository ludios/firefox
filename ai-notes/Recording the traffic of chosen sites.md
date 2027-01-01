# Recording the traffic of chosen sites

A proposal from 2027-01-01; nothing is implemented. While recording is on for a site such as `x.com` or `discord.com`, Firefox keeps the HTTP exchanges and WebSocket messages of its pages, for scripts to read years later (see "What it can't see"). "Tested" means: with a prototype in JS, run in release Firefox 162.0.2 against a local test server; it is in `/tmp/fxlog/proto` on xclank and aclank while /tmp lasts.

**In short:** SQLite files, one per site, day and run of Firefox, which never change once they are finished. WARC is an export, made by a script outside Firefox. The recorder is privileged JS in a new directory and needs no C++ change (tested).

"Site" means the registrable domain of the page in the address bar, from `channel.loadInfo.cookieJarSettings.partitionKey` through `ChromeUtils.getBaseDomainFromPartitionKey`. So recording `x.com` includes what its pages load from `twimg.com`, but not what other sites load from there, and not an image opened in a tab of its own. Requests without a partition key, such as Firefox's own, aren't recorded. Tested for pages, iframes, WebSockets, and dedicated, shared and service workers.

## Files

	DIR/live/x.com/2027-01-01T08-15-03Z_HOST_PROFILE.sqlite    being written (WAL mode); leave live/ out of sync and backup
	DIR/x.com/2027-01-01T08-15-03Z_HOST_PROFILE.sqlite         finished

- At midnight UTC, every file is finished and the next request or message starts a new one. What is still open then goes on in the next file under the same IDs, with its rows in `exchange` and `body` written again. All IDs are unique within a run of Firefox (`recording.run`), so a reader joins the files of a run by ID. It needs this for Discord, which can compress all that the server sends on a connection as one zlib or zstd stream: a message can then only be decoded with all earlier ones.
- Keeping a connection whole in one file would be simpler to read, but Firefox's parent process isn't told when a WebSocket drops (tested), so such a file might never be finished, and a tab that stays open for weeks would keep days of traffic out of the backup.
- To finish a file: take what the pipes still hold, commit, set `ended`, switch to `journal_mode = DELETE`, close, delete leftover `-wal` and `-shm` files, and move it out of `live/`. While a script has the file open, the switch fails with "database is locked": leave the file in `live/` and try again later, because moving it without its WAL would lose data.
- Files are also finished when recording is switched off, at shutdown (`Sqlite.shutdown.addBlocker`), and at startup, for what a crash of this HOST and PROFILE left behind. PROFILE is the name of the profile's directory, whose lock proves that nobody writes to those files any more.
- No run of Firefox adds rows to another run's file, so Firefox needs no schema migrations. Scripts look at `user_version`.
- Scripts can read a live file if Firefox opens it with `openNotExclusive` (tested).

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
  ended           INTEGER,         -- NULL: still live, or crashed
  end_reason      TEXT CHECK (end_reason IN ('day over', 'switched off', 'shutdown', 'crash', 'write failed'))
) STRICT;

CREATE TABLE exchange (
  id               INTEGER PRIMARY KEY,  -- channel.channelId, unique within a run
  redirected_from  INTEGER,              -- exchange.id, maybe in an earlier file or in another site's
  started          INTEGER NOT NULL,
  destination      TEXT NOT NULL,        -- externalContentPolicyType in our own words: 'document', 'fetch', 'image', 'websocket', ...
  page_url         TEXT,                 -- of the tab, at the start; NULL for shared and service workers
  tab              INTEGER,              -- browserId, unique within a run
  container        INTEGER NOT NULL,     -- userContextId
  method           TEXT NOT NULL,
  url              TEXT NOT NULL,
  request_headers  TEXT NOT NULL,        -- all headers: JSON [[name, value], ...], each byte as U+0000 to U+00FF
  request_body     INTEGER REFERENCES body,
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
  encoding TEXT        -- what is still to be undone: 'br', 'gzip', 'zstd', ... or ''; NULL: a later file has the end or, if none does, try what the headers say
) STRICT;

CREATE TABLE body_chunk (
  id   INTEGER PRIMARY KEY,              -- in order of arrival
  body INTEGER NOT NULL REFERENCES body,
  time INTEGER NOT NULL,                 -- when it was taken from the pipe, up to a second after it came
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

- **Requests:** at `http-on-before-connect`, clone `uploadStream` (for an `nsIMIMEInputStream`, its `data`). Write the row with the headers known then, for requests that never get a response, and update them at examine time, because Firefox adds the conditional and range headers after before-connect. `redirected_from` needs an `nsIChannelEventSink` in the category `net-channel-event-sinks`, like `ChannelEventSink` in `WebRequest.sys.mjs` (not tested). Skip over internal redirects (`REDIRECT_INTERNAL`), whose old channel may have no row.
- **Responses:** install `nsIStreamListenerTee` into an unlimited `nsIPipe`, once per channel (a retry after a 401 fires examine again), at `http-on-examine-response`, `-cached-response` or `-merged-response`. Not for WebSockets, nor for a 301, 302, 303, 307 or 308 with `Location`: there, the tee would move on to the redirect's target. At a 304, wait for `-merged-response`. Read headers with `visitOriginalResponseHeaders`, which keeps several `Set-Cookie` lines apart. The server's own 304 or 206 is only there at `http-on-examine-response`, before the merge.
- **Writing:** once a second, move what the pipes hold into `body_chunk` and commit. Await each insert, so that the main thread never binds more than one chunk at a time. Set `journal_mode = WAL`, which isn't a default. If more than 64 MB in all is unwritten, `suspend()` the channels until it is written (tested). If a write fails, e.g. because the disk is full, stop recording, tell the user, and finish the file as `write failed` once that is possible, so that the gap can't be taken for silence.
- **What is still encoded:** usually the tee gets the bytes as transferred, but sometimes the parent process has already decoded them. Then `decodedBodySize` is above 0 at `http-on-stop-request`, and `encoding` is `''`. Otherwise it is the `Content-Encoding` header, or `''` without one. Tested: page loads, worker fetches, cross-origin images sent with gzip, `multipart/x-mixed-replace` with gzip, and aborted bodies. Not tested: `dcb` and `dcz`. Don't go by `applyConversion` and `hasContentDecompressed`, which miss the multipart case.
- **Repeats from the cache:** at stop, remember `nsICacheInfoChannel.getCacheEntryId()` of each complete body. At `-cached-response`, or `-merged-response` after a 304, if the ID is known in this file, refer to that body and install no tee. Tested, also for scripts from the bytecode cache. Don't look at the ID at `http-on-examine-response`: when a page has changed, it is still that of the old version (tested).
- **Bytecode:** otherwise, if `alternativeDataType` isn't empty at stop, the tee got bytecode. Take the source from `getOriginalInputStream`, which is still encoded as the header says.
- **WebSockets:** `nsIWebSocketEventService.addListener(innerWindowID, ...)`. Workers report under window 0, so match `httpChannelId`. Add each iframe's window too, as `devtools/server/actors/resources/websockets.js` does. The payload is a string with one byte per character (decode `text` as UTF-8), and `timeStamp` is in microseconds. Remove a window's listener at `window-global-destroyed`.
- **Private windows** aren't recorded (`nsIPrivateBrowsingChannel.isChannelPrivate`).
- **Switching on** offers to reload the site's tabs without the cache. Otherwise open WebSockets are missed, and images in memory never reach the parent process. A connection that a shared or service worker keeps open stays unrecorded even so.

## Where in Firefox

| File | Contents |
|---|---|
| `browser/components/trafficlog/TrafficLog.sys.mjs` | observers, tees, WebSocket listeners, the switch |
| `browser/components/trafficlog/TrafficLogFile.sys.mjs` | one database: queue, commit, finish |
| `browser/components/trafficlog/trafficlog.manifest` | starts it in the category `browser-before-ui-startup` (as `BrowserComponents.manifest` does for SessionStore), because restored tabs load soon after. Register the observers before waiting for any file. `tabnotes` shows how a component has its own manifest |
| `browser/components/trafficlog/moz.build`, `test/` | |
| `browser/components/moz.build` | `"trafficlog"` in `DIRS`: the only change to a file of upstream's |

Prefs: `browser.trafficlog.sites` (`"discord.com x.com"`; empty means off) and `browser.trafficlog.directory`. Sites without a directory are an error.

Outside Firefox, one Python module joins chunks and files, undoes the encoding, and exports WARC. Every script should use it instead of its own joins.

## Cost

On aclank at a load of 25 to 90, per MB on the main thread: 0.3 to 0.8 ms to read and 2.3 to 4.2 ms to bind. A video at 5 MB/s thus costs about 13 to 25 ms of each second. SQLite wrote about 70 MB/s. SHA-256 would add about 2 ms per MB, so leave hashing to scripts. If playback ever stutters, move reading and binding to C++ and keep the format.

## What it can't see

- Bodies of redirects, and of responses that opaque response blocking withholds from the page (tested: 0 bytes).
- Responses that a service worker makes up or takes from Cache Storage. Their original download is recorded, if recording was on then. Only the content process could see them (`service-worker-synthesized-response`).
- Repeated uses of images, scripts and styles in memory.
- That a WebSocket dropped without a close frame: its messages just stop.
- Uploads that a page streams (`fetch` with a `ReadableStream`), because they can't be cloned.
- The 401 before a login in Firefox's password dialog, 103 Early Hints, and trailers.
- WebRTC (calls), WebTransport, and the plain text of end-to-end encrypted messages.
- HTTP/2 and HTTP/3 frames, and chunked encoding.

## WARC export

Write each exchange as `request` and `response` records (only the former if no response came) in HTTP/1.1 syntax, linked by `WARC-Concurrent-To`. Add `WARC-IP-Address` if known, and for h2 and h3 the proposed `WARC-Protocol`. Tested with warcio on 33 exchanges. The headers must fit the stored body:

- Drop `Transfer-Encoding`, `Trailer` and Firefox's own `X-Firefox-*`, and drop `Content-Encoding` if `encoding` is `''`.
- Set `Content-Length` to the stored size, except for `HEAD`, 1xx, 204 and 304.
- Mark an incomplete body with `WARC-Truncated`.

Leave out `Cookie`, `Set-Cookie` and `Authorization` unless told otherwise, and warn that URLs, bodies and other headers can contain credentials too.

WARC 1.1 has no record type for WebSocket messages. The [proposal](https://github.com/iipc/warc-specifications/issues/115) (a `resource` record with JSON Lines) is still open, so the export leaves the messages out, and says so, until that is settled.

## Why not another format

- **WARC directly:** a record states its length before its content, so open streams would need temporary files or records in segments, which few tools read; WebSockets have no settled form; and finding anything needs a separate index.
- **HAR:** one JSON document, which can't be appended to, with binary bodies in base64.
- **A file per body beside SQLite:** tens of thousands of small files per day, which can get out of step with the database.
- **A log of our own (JSON Lines or CBOR):** simplest to write, but every reader needs our parser and an index.
- **mitmproxy or pcap:** outside Firefox. mitmproxy needs its own CA and shows sites a different TLS fingerprint; pcap can only be read with the TLS keys.

[Hoardy-Web](https://github.com/hoardy-tools/hoardy-web) is an extension that does much of this today, but it can't record WebSocket messages in Firefox, because extensions have no API for them.

## For the user to decide

1. **Credentials:** recommended is to store cookies, tokens and posted passwords as they are, with the directory at mode 0700, and to remove the usual headers on export. Leaving out headers while recording can't be undone and wouldn't be enough, because bodies contain tokens too, and so does the first message that Discord's page sends on its WebSocket. Against it: each backup of the recordings can then log in as the user.
2. **Switch:** the pref alone, or also a toolbar button that shows when a site is being recorded.
3. **Directory:** e.g. `~/traffic-log`. Not in the profile, which may get reset, and not in this checkout, which Syncthing shares.
4. **Size limit:** recommended is none, so large videos and downloads are kept as well. A video at 5 MB/s takes 18 GB per hour.
