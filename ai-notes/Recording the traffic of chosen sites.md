# Recording the traffic of chosen sites

A proposal from 2027-01-01; nothing is implemented. While recording is on for a site such as `x.com` or `discord.com`, Firefox keeps every HTTP exchange and WebSocket message of its pages, for scripts to read years later. "Tested" means: with a prototype in JS, run in release Firefox 162.0.2 against a local test server.

**In short:** SQLite files, one per site, day and run of Firefox, which never change once they are finished. WARC is an export, made by a script outside Firefox. The recorder is privileged JS in a new directory and needs no C++ change (tested).

"Site" means the registrable domain of the page in the address bar, from `channel.loadInfo.cookieJarSettings.partitionKey` through `ChromeUtils.getBaseDomainFromPartitionKey`. So recording `x.com` includes what its pages load from `twimg.com`, but not what other sites load from there, and not an image opened in a tab of its own. Tested for pages, iframes, WebSockets, and dedicated, shared and service workers.

## Files

	DIR/live/x.com/2027-01-01T08-15-03Z_HOST_PROFILE.sqlite    being written (WAL mode); leave live/ out of sync and backup
	DIR/x.com/2027-01-01T08-15-03Z_HOST_PROFILE.sqlite         finished

- An exchange or WebSocket stays in the file of the UTC day on which it started, however long it lasts. Discord compresses a whole connection as one zlib or zstd stream, so a message can only be decoded with all earlier ones.
- A file is finished once its day is over and its last exchange has ended, when recording is switched off, or at shutdown: set `ended`, checkpoint, `journal_mode = DELETE`, close, move out of `live/`. At startup, do the same with what a crash of this profile left behind (the profile lock proves that nobody writes to those files any more).
- No run of Firefox adds rows to another run's file, so Firefox needs no schema migrations. Scripts look at `user_version`.
- Scripts can read a live file if Firefox opens it with `openNotExclusive` (tested).

## Schema

Times are microseconds since 1970, UTC.

```sql
PRAGMA user_version = 1;

CREATE TABLE recording (           -- always one row
  site            TEXT NOT NULL,
  host            TEXT NOT NULL,
  profile         TEXT NOT NULL,
  firefox_version TEXT NOT NULL,
  build_id        TEXT NOT NULL,
  started         INTEGER NOT NULL,
  ended           INTEGER,         -- NULL: still live, or crashed
  end_reason      TEXT CHECK (end_reason IN ('day over', 'switched off', 'shutdown', 'crash'))
) STRICT;

CREATE TABLE exchange (
  id               INTEGER PRIMARY KEY,  -- channel.channelId, unique within a run
  redirected_from  INTEGER,              -- exchange.id
  started          INTEGER NOT NULL,
  destination      TEXT NOT NULL,        -- 'document', 'fetch', 'image', 'websocket', ...
  page_url         TEXT,                 -- of the tab, at the start; NULL for shared and service workers
  tab              INTEGER,              -- browserId, unique within a run
  container        INTEGER NOT NULL,     -- userContextId
  method           TEXT NOT NULL,
  url              TEXT NOT NULL,
  request_headers  TEXT NOT NULL,        -- JSON [[name, value], ...], each byte as U+0000 to U+00FF
  request_body     INTEGER REFERENCES body,
  responded        INTEGER,              -- NULL, like the columns below, if no response came
  source           TEXT CHECK (source IN ('network', 'cache', 'revalidated')),
  protocol         TEXT,                 -- 'http/1.1', 'h2', 'h3'
  remote_address   TEXT,
  remote_port      INTEGER,
  status           INTEGER,
  status_text      TEXT,
  response_headers TEXT,
  revalidation_status  INTEGER,          -- the server's own 304 or 206, if 'revalidated'
  revalidation_headers TEXT,
  response_body    INTEGER REFERENCES body,  -- NULL: not visible to the recorder
  ended            INTEGER,              -- NULL: still open, or Firefox died
  result           TEXT                  -- 'NS_OK', 'NS_BINDING_ABORTED', ...
) STRICT;

CREATE TABLE body (
  id       INTEGER PRIMARY KEY,
  encoding TEXT        -- what is still to be undone: 'br', 'gzip', 'zstd', ... or ''; NULL: never finished, so go by the headers
) STRICT;

CREATE TABLE body_chunk (
  id   INTEGER PRIMARY KEY,              -- in order of arrival
  body INTEGER NOT NULL REFERENCES body,
  time INTEGER NOT NULL,
  data BLOB NOT NULL                     -- at most 1 MiB
) STRICT;
CREATE INDEX body_chunk_body ON body_chunk (body);

CREATE TABLE websocket_message (
  id        INTEGER PRIMARY KEY,
  exchange  INTEGER NOT NULL REFERENCES exchange,  -- the handshake, status 101
  time      INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('sent', 'received')),
  type      TEXT NOT NULL CHECK (type IN ('text', 'binary', 'close', 'ping', 'pong')),
  data      ANY NOT NULL                 -- TEXT for 'text', otherwise BLOB; whole, permessage-deflate undone
) STRICT;
CREATE INDEX websocket_message_exchange ON websocket_message (exchange);
```

Bodies are chunks so that a video or an event stream that stays open for days is saved while it arrives, without temporary files. After `kill -9`, the file was intact and had everything up to the last commit, at most about a second earlier (tested).

`NS_OK` doesn't prove that a body is complete: when a server dropped the connection in the middle of a gzip body, Firefox reported `NS_OK` and the page got the truncated text (tested). Scripts should compare with `Content-Length`.

## Recorder

All of this runs in the parent process.

- **Requests:** at `http-on-before-connect`, clone `uploadStream` (for an `nsIMIMEInputStream`, its `data`). Read the request headers only at examine time, because Firefox adds the conditional and range headers after before-connect. `redirected_from` needs an `nsIChannelEventSink` in the category `net-channel-event-sinks`, like `ChannelEventSink` in `WebRequest.sys.mjs` (not tested).
- **Responses:** at `http-on-examine-response`, `-cached-response` and `-merged-response`, install `nsIStreamListenerTee` into an unlimited `nsIPipe`, once per channel (an auth retry fires examine again). Not for 101, nor for 3xx other than 304: there, the tee would move on to the redirect's target. Read headers with `visitOriginalResponseHeaders`, which keeps several `Set-Cookie` lines apart. For a 304 or 206, read the server's own at `http-on-examine-response`, before they are merged.
- **Writing:** once a second, move what the pipes hold into `body_chunk` and commit. Await each insert, so that the main thread never binds more than one chunk at a time. Keep mozStorage's defaults (WAL, `synchronous = NORMAL`). If more than 64 MB is unwritten, `suspend()` the channels until it is written (tested). If a write fails, tell the user: a tee drops a failing sink silently.
- **What is still encoded:** usually the tee gets the bytes as transferred, but sometimes the parent has already decoded them, and no single flag says so. At `http-on-stop-request`, `encoding` is `''` if `applyConversion` or `hasContentDecompressed` is true, or if the number of bytes received differs from `encodedBodySize`; otherwise it is the current `Content-Encoding` header. Tested: page loads, worker fetches (`applyConversion`), cross-origin images sent with gzip (only `hasContentDecompressed`), `multipart/x-mixed-replace` with gzip (only the size), and aborted bodies. Not tested: `dcb` and `dcz`.
- **Repeats from the cache:** if `nsICacheInfoChannel.getCacheEntryId()` is that of a complete body in the same file, refer to that body and install no tee. The ID was the same for the first load, later cache hits, 304s and scripts from the bytecode cache (tested).
- **Bytecode:** otherwise, if `alternativeDataType` isn't empty at stop, the tee got bytecode. Take the source from `getOriginalInputStream`, which is still encoded as the header says.
- **WebSockets:** `nsIWebSocketEventService.addListener(innerWindowID, ...)`. Workers report under window 0, so match `httpChannelId`. The payload is a string with one byte per character, and `timeStamp` is in microseconds. `http-on-stop-request` comes right after the upgrade, so `ended` comes from the close frame instead. Remove a window's listener at `window-global-destroyed`, and don't wait for its WebSockets any longer.
- **Private windows** aren't recorded (`nsIPrivateBrowsingChannel.isChannelPrivate`).
- **Switching on** reloads the site's tabs without the cache. Otherwise open WebSockets are missed, and images in memory never reach the parent process.

## Where in Firefox

| File | Contents |
|---|---|
| `browser/components/trafficlog/TrafficLog.sys.mjs` | observers, tees, WebSocket listeners, the switch |
| `browser/components/trafficlog/TrafficLogFile.sys.mjs` | one database: queue, commit, finish |
| `browser/components/trafficlog/trafficlog.manifest` | starts it in the category `browser-before-ui-startup`; `tabnotes` is the pattern |
| `browser/components/trafficlog/moz.build`, `test/` | |
| `browser/components/moz.build` | `"trafficlog"` in `DIRS`: the only change to a file of upstream's |

Prefs: `browser.trafficlog.sites` (`"discord.com x.com"`; empty means off) and `browser.trafficlog.directory`.

Outside Firefox, one Python module joins chunks, undoes the encoding, and exports WARC. Every script should use it instead of its own joins.

## Cost

On aclank at a load of 25 to 90, per MB on the main thread: 0.3 to 0.8 ms to read and 2.3 to 4.2 ms to bind. A video at 5 MB/s thus costs about 13 to 25 ms of each second. SQLite wrote about 70 MB/s. SHA-256 would add about 2 ms per MB, so leave hashing to scripts. If playback ever stutters, move the pipe reader to C++ and keep the format.

## What it can't see

- Bodies of redirects, and of responses that Firefox withholds from the page (opaque response blocking; tested: 0 bytes).
- Responses that a service worker makes up or takes from Cache Storage. Their original download is recorded, if recording was on then.
- Repeated uses of images, scripts and styles in memory.
- A WebSocket that drops without a close frame: the end isn't reported in the parent, so `ended` stays NULL. One in a shared or service worker keeps its file in `live/` until shutdown.
- WebRTC (calls), WebTransport, and the plain text of end-to-end encrypted messages.
- HTTP/2 and HTTP/3 frames, and chunked encoding.

## WARC export

Write each exchange as `request` and `response` records in HTTP/1.1 syntax, with `WARC-IP-Address`, and with `WARC-Protocol` for h2 and h3. If `encoding` is `''`, drop `Content-Encoding`. Set `Content-Length` to the stored size. Tested with warcio on 33 exchanges. Leave out `Cookie`, `Set-Cookie` and `Authorization` unless told otherwise, and warn that bodies and messages can contain credentials too.

WARC 1.1 has no record type for WebSocket messages. The [proposal](https://github.com/iipc/warc-specifications/issues/115) (a `resource` record with JSON Lines) is still open.

## Why not another format

- **WARC directly:** a record states its length before its content, so open streams would need temporary files; WebSockets have no settled form; and every script would need an index of its own.
- **HAR:** one JSON document with base64 bodies, which can't be appended to.
- **A file per body beside SQLite:** tens of thousands of small files per day, which can get out of step with the database.
- **A log of our own (JSON Lines or CBOR):** simplest to write, but every reader needs our parser and an index.
- **mitmproxy or pcap:** outside Firefox. mitmproxy needs its own CA and shows sites a different TLS fingerprint; pcap needs the TLS keys.

[Hoardy-Web](https://github.com/hoardy-tools/hoardy-web) is an extension that does much of this today, but it can't record WebSockets in Firefox, because extensions have no API for them.

## For the user to decide

1. **Credentials:** recommended is to store cookies, tokens and posted passwords as they are, with the directory at mode 0700, and to remove them on export. Leaving out headers can't be undone and wouldn't be enough, because bodies and Discord's first WebSocket message contain tokens too. Against it: each backup of the recordings can then log in as the user.
2. **Switch:** the pref alone, or also a toolbar button that shows when a site is being recorded.
3. **Directory:** e.g. `~/traffic-log`. Not in the profile, which may get reset, and not in this checkout, which Syncthing shares.
4. **Size limit:** recommended is none, so large videos and downloads are kept as well.
