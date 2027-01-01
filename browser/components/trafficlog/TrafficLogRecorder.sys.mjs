/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { NetUtil } from "resource://gre/modules/NetUtil.sys.mjs";
import { TrafficLogFile } from "moz-src:///browser/components/trafficlog/TrafficLogFile.sys.mjs";

const MAX_CHUNK_SIZE = 1024 * 1024;
const MAX_UNWRITTEN_SIZE = 64 * 1024 * 1024;

const PIPE_SEGMENT_SIZE = 64 * 1024;
// For what is copied from a stream and not from the network, so that it waits
// until the recorder has taken the last 32 MB.
const MAX_COPY_SEGMENTS = 512;

// The ID of an exchange, as a property of its channel. When a channel is
// redirected, the next channel gets a copy of its properties. It is a double,
// because Firefox would crash when it sends a Uint64 to a content process.
const EXCHANGE_ID = "trafficlog-exchange-id";

const REDIRECTS = [301, 302, 303, 307, 308];

const MESSAGE_TYPES = {
  [Ci.nsIWebSocketFrame.OPCODE_TEXT]: "text",
  [Ci.nsIWebSocketFrame.OPCODE_BINARY]: "binary",
  [Ci.nsIWebSocketFrame.OPCODE_CLOSE]: "close",
  [Ci.nsIWebSocketFrame.OPCODE_PING]: "ping",
  [Ci.nsIWebSocketFrame.OPCODE_PONG]: "pong",
};

/** Content policy type => "document", "image", "fetch", "websocket", ... */
const DESTINATIONS = new Map(
  Object.keys(Ci.nsIContentPolicy)
    .filter(name => /^TYPE_(?!INTERNAL_)/.test(name))
    .map(name => [Ci.nsIContentPolicy[name], name.slice(5).toLowerCase()])
);

/** @returns {number} Microseconds since 1970. */
function now() {
  return Date.now() * 1000;
}

/**
 * @param {string} byteString
 *   Has one character per byte.
 * @returns {Uint8Array}
 */
function byteStringToArray(byteString) {
  let stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
    Ci.nsIStringInputStream
  );
  stream.setByteStringData(byteString);
  return new Uint8Array(NetUtil.readInputStream(stream, byteString.length));
}

function orNull(get) {
  try {
    return get();
  } catch {
    return null;
  }
}

/**
 * @param {(visitor: nsIHttpHeaderVisitor) => void} visitHeaders
 * @returns {string} JSON: [[name, value], ...], with one character per byte.
 */
function headersToJSON(visitHeaders) {
  let headers = [];
  visitHeaders({ visitHeader: (name, value) => headers.push([name, value]) });
  return JSON.stringify(headers);
}

/**
 * @param {nsIInputStream|null} stream
 * @param {nsIOutputStream} sink
 * @param {(isComplete: boolean) => void} callback
 */
function copy(stream, sink, callback) {
  if (stream) {
    NetUtil.asyncCopy(stream, sink, status =>
      callback(Components.isSuccessCode(status))
    );
  } else {
    callback(false);
  }
}

function getResponseHeader(channel, name) {
  return orNull(() => channel.getResponseHeader(name)) ?? "";
}

function getCacheEntryId(channel) {
  return orNull(() =>
    channel.QueryInterface(Ci.nsICacheInfoChannel).getCacheEntryId()
  );
}

/**
 * An HTTP request with its response.
 *
 * @typedef {object} Exchange
 * @property {nsIHttpChannel|null} channel
 *   The channel, until it has stopped.
 * @property {object} row
 *   The row for the table `exchange`.
 * @property {TrafficLogFile} [file]
 *   The latest file that has the row.
 * @property {Body} [response]
 *   The body of the response, unless it is that of an earlier exchange.
 * @property {boolean} [isSuspended]
 *   Whether the recorder has suspended the channel.
 */

/**
 * The body of a request or response, while it arrives.
 */
class Body {
  #recorder;
  #exchange;
  #row;
  /** The latest file that has the row. */
  #file = null;
  #pipe = Cc["@mozilla.org/pipe;1"].createInstance(Ci.nsIPipe);

  /** Whether all of it is in the same file. */
  isInOneFile = true;

  /**
   * @param {TrafficLogRecorder} recorder
   * @param {Exchange} exchange
   * @param {number} maxSegments
   *   Size of the pipe.
   */
  constructor(recorder, exchange, maxSegments) {
    this.#recorder = recorder;
    this.#exchange = exchange;
    this.#row = { id: recorder.nextId(), encoding: null };
    this.#pipe.init(true, true, PIPE_SEGMENT_SIZE, maxSegments, null);
  }

  get id() {
    return this.#row.id;
  }

  /** The stream that wants the bytes of the body. */
  get sink() {
    return this.#pipe.outputStream;
  }

  #putRow() {
    let { file } = this.#recorder;
    if (this.#file && this.#file != file) {
      this.isInOneFile = false;
    }
    this.#file = file;
    this.#recorder.ensureExchange(this.#exchange);
    file.put("body", this.#row);
  }

  /** Queues what has arrived since the last time. */
  take() {
    let { inputStream } = this.#pipe;
    // It throws once the sink is closed and everything has been read.
    let size = orNull(() => inputStream.available()) ?? 0;
    while (size) {
      let data = new Uint8Array(
        NetUtil.readInputStream(inputStream, Math.min(size, MAX_CHUNK_SIZE))
      );
      size -= data.length;
      if (this.#file != this.#recorder.file) {
        this.#putRow();
      }
      this.#file.put(
        "body_chunk",
        { id: this.#recorder.nextId(), body: this.id, time: now(), data },
        data.length
      );
    }
  }

  /** Takes the rest. What still comes is ignored. */
  close() {
    this.take();
    this.sink.close();
  }

  /**
   * @param {string|null} encoding
   *   What is still to be undone, like the value of Content-Encoding. It is
   *   null if the end is missing.
   */
  finish(encoding) {
    this.close();
    this.#row.encoding = encoding;
    this.#putRow();
  }

  /** Removes what has been queued or written. */
  discard() {
    this.close();
    let { file } = this.#recorder;
    file.execute("DELETE FROM body_chunk WHERE body = :id", { id: this.id });
    file.execute("DELETE FROM body WHERE id = :id", { id: this.id });
  }
}

/**
 * Turns the channels and WebSocket frames of one site into rows.
 */
export class TrafficLogRecorder {
  #log;
  #site;
  /** @type {TrafficLogFile|null} */
  #file = null;
  /** @type {Map<number, Exchange>} Those that haven't stopped, by channel ID. */
  #exchanges = new Map();
  /** @type {Map<number, Exchange>} Handshakes by channel ID. */
  #webSockets = new Map();
  /** @type {Set<Body>} Those that aren't finished. */
  #bodies = new Set();

  /**
   * @param {TrafficLog} log
   * @param {string} site
   */
  constructor(log, site) {
    this.#log = log;
    this.#site = site;
  }

  /** The file for new rows. */
  get file() {
    this.#file ??= this.#log.createFile(this.#site);
    return this.#file;
  }

  nextId() {
    return this.#log.nextId();
  }

  #putExchange(exchange) {
    exchange.file = this.file;
    exchange.file.put("exchange", exchange.row);
  }

  /**
   * Makes sure that the current file has the row that other rows refer to.
   *
   * @param {Exchange} exchange
   */
  ensureExchange(exchange) {
    if (exchange.file != this.file) {
      this.#putExchange(exchange);
    }
  }

  #createBody(exchange, maxSegments = 0xffffffff) {
    let body = new Body(this, exchange, maxSegments);
    this.#bodies.add(body);
    return body;
  }

  #finishBody(body, encoding) {
    // It is no longer there if the recorder has been stopped.
    if (this.#bodies.delete(body)) {
      body.finish(encoding);
    }
  }

  /**
   * @param {nsIHttpChannel} channel
   * @returns {Exchange}
   */
  #getExchange(channel) {
    let id = channel.channelId;
    let exchange = this.#exchanges.get(id);
    if (!exchange) {
      exchange = { channel, row: this.#createRow(channel) };
      this.#exchanges.set(id, exchange);
      channel
        .QueryInterface(Ci.nsIWritablePropertyBag2)
        .setPropertyAsDouble(EXCHANGE_ID, id);
    }
    return exchange;
  }

  #createRow(channel) {
    let { loadInfo } = channel;
    let type = loadInfo.externalContentPolicyType;
    let tab = (
      loadInfo.targetBrowsingContext ?? loadInfo.associatedBrowsingContext
    )?.top;
    let previousId = orNull(() =>
      channel
        .QueryInterface(Ci.nsIPropertyBag2)
        .getPropertyAsDouble(EXCHANGE_ID)
    );
    return {
      id: channel.channelId,
      // The ID is the channel's own if recording was off for a moment.
      redirected_from: previousId == channel.channelId ? null : previousId,
      started: channel.QueryInterface(Ci.nsITimedChannel).channelCreationTime,
      destination: DESTINATIONS.get(type) ?? String(type),
      page_url:
        type == Ci.nsIContentPolicy.TYPE_DOCUMENT
          ? channel.URI.spec
          : (tab?.currentURI?.spec ?? null),
      tab: tab?.browserId ?? null,
      container: loadInfo.originAttributes.userContextId,
      method: channel.requestMethod,
      url: channel.URI.spec,
      request_headers: "[]",
      request_body: null,
      responded: null,
      source: null,
      protocol: null,
      remote_address: null,
      remote_port: null,
      status: null,
      status_text: null,
      response_headers: null,
      revalidation_status: null,
      revalidation_headers: null,
      encoded_size: null,
      response_body: null,
      ended: null,
      result: null,
    };
  }

  #updateRequestHeaders({ channel, row }) {
    row.request_headers = headersToJSON(visitor =>
      channel.visitRequestHeaders(visitor)
    );
  }

  /** @param {nsIHttpChannel} channel */
  onRequest(channel) {
    let exchange = this.#getExchange(channel);
    let { row } = exchange;
    this.#updateRequestHeaders(exchange);
    if (row.request_body === null) {
      this.#recordUpload(exchange);
    }
    if (row.destination == "websocket") {
      this.#webSockets.set(row.id, exchange);
      this.#log.listenToWebSockets(channel.loadInfo.innerWindowID);
      this.#log.listenToWebSockets(0);
    }
    this.#putExchange(exchange);
  }

  #recordUpload(exchange) {
    let { channel, row } = exchange;
    let stream =
      channel instanceof Ci.nsIUploadChannel ? channel.uploadStream : null;
    if (stream instanceof Ci.nsIMIMEInputStream) {
      stream = stream.data;
    }
    if (!stream) {
      return;
    }
    // Streams that the page is still producing aren't seekable.
    let canClone =
      stream instanceof Ci.nsISeekableStream &&
      stream instanceof Ci.nsICloneableInputStream &&
      stream.cloneable;
    let clone = canClone ? stream.clone() : null;
    let encoding =
      orNull(() => channel.getRequestHeader("Content-Encoding")) ?? "";
    let body = this.#createBody(exchange, MAX_COPY_SEGMENTS);
    row.request_body = body.id;
    copy(clone, body.sink, isComplete =>
      this.#finishBody(body, isComplete ? encoding : null)
    );
  }

  /**
   * @param {nsIHttpChannel} channel
   * @param {"network"|"cache"|"revalidated"} source
   *   It is "revalidated" when a response from the network, which was reported
   *   before, has been merged with one from the cache.
   */
  onResponse(channel, source) {
    let exchange = this.#getExchange(channel);
    let { row } = exchange;
    this.#updateRequestHeaders(exchange);
    if (source == "revalidated") {
      row.revalidation_status = row.status;
      row.revalidation_headers = row.response_headers;
    }
    row.responded = now();
    row.source = source;
    row.protocol = orNull(() => channel.protocolVersion);
    channel.QueryInterface(Ci.nsIHttpChannelInternal);
    row.remote_address = orNull(() => channel.remoteAddress) || null;
    row.remote_port = row.remote_address && channel.remotePort;
    row.status = channel.responseStatus;
    row.status_text = channel.responseStatusText;
    row.response_headers = headersToJSON(visitor =>
      channel.visitOriginalResponseHeaders(visitor)
    );
    this.#recordResponseBody(exchange);
    this.#putExchange(exchange);
  }

  #recordResponseBody(exchange) {
    let { channel, row } = exchange;
    if (
      exchange.response ||
      row.destination == "websocket" ||
      // The tee would move on to the target of the redirect.
      (REDIRECTS.includes(row.status) &&
        getResponseHeader(channel, "Location")) ||
      // The merged response follows, with the body from the cache.
      (row.status == 304 && row.source == "network")
    ) {
      return;
    }

    if (row.source == "cache" || row.revalidation_status == 304) {
      let id = this.file.bodiesByCacheEntry.get(getCacheEntryId(channel));
      if (id) {
        row.response_body = id;
        return;
      }
    }

    let tee = Cc["@mozilla.org/network/stream-listener-tee;1"].createInstance(
      Ci.nsIStreamListenerTee
    );
    let listener = channel
      .QueryInterface(Ci.nsITraceableChannel)
      .setNewListener(tee);
    let body = this.#createBody(exchange);
    row.response_body = body.id;
    tee.init(listener, body.sink);
    exchange.response = body;
  }

  /** @param {nsIHttpChannel} channel */
  onStop(channel) {
    let exchange = this.#exchanges.get(channel.channelId);
    if (!exchange) {
      return;
    }
    this.#exchanges.delete(channel.channelId);
    this.#setSuspended(exchange, false);

    let { row } = exchange;
    row.ended = now();
    row.result = ChromeUtils.getXPCOMErrorName(channel.status);
    if (row.status === null) {
      this.#updateRequestHeaders(exchange);
    } else {
      row.encoded_size = channel.encodedBodySize;
    }
    if (exchange.response) {
      this.#finishResponse(exchange);
    }
    this.#putExchange(exchange);

    if (row.status != 101 && row.status != 200) {
      this.#webSockets.delete(row.id);
    }
    exchange.channel = null;
  }

  #finishResponse(exchange) {
    let { channel, response, row } = exchange;
    // If the parent process has already decoded the body, then the channel has
    // counted the decoded bytes.
    let encoding = channel.decodedBodySize
      ? ""
      : getResponseHeader(channel, "Content-Encoding");
    let cacheEntryId = row.result == "NS_OK" ? getCacheEntryId(channel) : null;

    let finish = (body, isComplete) => {
      this.#finishBody(body, isComplete ? encoding : null);
      if (isComplete && cacheEntryId !== null && body.isInOneFile) {
        this.file.bodiesByCacheEntry.set(cacheEntryId, body.id);
      }
    };

    if (
      !(channel instanceof Ci.nsICacheInfoChannel) ||
      !channel.alternativeDataType
    ) {
      finish(response, true);
      return;
    }

    // This was the bytecode of a script. Get the script.
    this.#bodies.delete(response);
    response.discard();
    let source = this.#createBody(exchange, MAX_COPY_SEGMENTS);
    row.response_body = source.id;
    channel.getOriginalInputStream({
      QueryInterface: ChromeUtils.generateQI(["nsIInputStreamReceiver"]),
      onInputStreamReady: stream =>
        copy(stream, source.sink, isComplete => finish(source, isComplete)),
    });
  }

  /**
   * @param {number} channelId
   *   Of any site's WebSocket.
   * @param {"sent"|"received"} direction
   * @param {nsIWebSocketFrame} frame
   */
  onFrame(channelId, direction, frame) {
    let exchange = this.#webSockets.get(channelId);
    let type = MESSAGE_TYPES[frame.opCode];
    if (!exchange || !type) {
      return;
    }
    this.ensureExchange(exchange);
    let data = byteStringToArray(frame.payload);
    this.file.put(
      "websocket_message",
      {
        id: this.nextId(),
        exchange: channelId,
        time: Math.round(frame.timeStamp),
        direction,
        type,
        data:
          type == "text"
            ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(data)
            : data,
      },
      data.length
    );
  }

  #setSuspended(exchange, isSuspended) {
    if (!!exchange.isSuspended == isSuspended) {
      return;
    }
    exchange.isSuspended = isSuspended;
    if (isSuspended) {
      exchange.channel.suspend();
    } else {
      exchange.channel.resume();
    }
  }

  get #isBehind() {
    return this.#file?.unwrittenSize > MAX_UNWRITTEN_SIZE;
  }

  /** Stops downloads that are faster than the disk from filling the memory. */
  #limitUnwritten() {
    for (let exchange of this.#exchanges.values()) {
      this.#setSuspended(exchange, this.#isBehind && !!exchange.response);
    }
  }

  /** Writes what has arrived since the last time. */
  async write() {
    if (!this.#isBehind) {
      for (let body of this.#bodies) {
        body.take();
      }
    }
    this.#limitUnwritten();
    let file = this.#file;
    if (!file) {
      return;
    }

    let endReason;
    if (file.day != TrafficLogFile.dayOf(new Date())) {
      endReason = "day over";
    } else if (file.directory != this.#log.directory) {
      endReason = "directory changed";
    }
    if (endReason) {
      this.#file = null;
      this.#log.finishFile(file, endReason);
      return;
    }

    await file.write();
    this.#limitUnwritten();
  }

  /** @param {string} reason */
  stop(reason) {
    for (let exchange of this.#exchanges.values()) {
      this.#setSuspended(exchange, false);
    }
    this.#exchanges.clear();
    this.#webSockets.clear();
    for (let body of this.#bodies) {
      body.close();
    }
    this.#bodies.clear();
    if (this.#file) {
      this.#log.finishFile(this.#file, reason);
    }
  }
}
