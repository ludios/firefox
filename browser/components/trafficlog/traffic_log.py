#!/usr/bin/env -S uv run --script
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# /// script
# requires-python = ">=3.14"
# dependencies = ["brotli"]
# ///

"""Reads the recordings of browser.trafficlog, as a module or a command.

ai-notes/Recording the traffic of chosen sites.md explains what the columns mean.

    for run in traffic_log.open_runs(["~/traffic-log/example.com"]):
        for exchange in run.exchanges():
            print(exchange["url"], b"".join(run.body(exchange["response_body"])))
"""

import argparse
import base64
import codecs
import gzip
import hashlib
import json
import sqlite3
import sys
import uuid
import zlib
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

SCHEMA_VERSION = 1

CREDENTIAL_HEADERS = {"authorization", "cookie", "proxy-authorization", "set-cookie"}


class Run:
    """What one run of Firefox recorded of one site, in one or more files."""

    def __init__(self, files):
        self._files = files

    def _rows(self, sql, params=()):
        for file in self._files:
            for row in file.execute(sql, params):
                yield dict(row)

    @property
    def recordings(self):
        return list(self._rows("SELECT * FROM recording"))

    def exchanges(self):
        """Yields each exchange once, in the order of their IDs in each file."""
        # If an exchange is in several files, then the last one knows the most.
        last = {}
        for i, file in enumerate(self._files):
            last.update((id, i) for (id,) in file.execute("SELECT id FROM exchange"))
        for i, file in enumerate(self._files):
            for row in file.execute("SELECT * FROM exchange ORDER BY id"):
                if last[row["id"]] == i:
                    exchange = dict(row)
                    for name in (
                        "request_headers",
                        "response_headers",
                        "revalidation_headers",
                    ):
                        exchange[name] = exchange[name] and json.loads(exchange[name])
                    yield exchange

    def messages(self, exchange_id=None):
        """Yields the messages of one WebSocket, or those of all."""
        yield from self._rows(
            "SELECT * FROM websocket_message"
            " WHERE ?1 IS NULL OR exchange = ?1 ORDER BY id",
            (exchange_id,),
        )

    def stored_body(self, body_id):
        """Yields the chunks of a body as they are stored, e.g. compressed."""
        for row in self._rows(
            "SELECT data FROM body_chunk WHERE body = ? ORDER BY id", (body_id,)
        ):
            yield row["data"]

    def stored_size(self, body_id):
        sql = "SELECT total(length(data)) AS size FROM body_chunk WHERE body = ?"
        return int(sum(row["size"] for row in self._rows(sql, (body_id,))))

    def encoding(self, body_id):
        """What is still to be undone, e.g. "gzip". None if the end is missing."""
        rows = self._rows("SELECT encoding FROM body WHERE id = ?", (body_id,))
        return next(
            (row["encoding"] for row in rows if row["encoding"] is not None), None
        )

    def body(self, body_id, headers=()):
        """Yields the chunks of a decoded body.

        The headers of the response say what its encoding is, if the recording
        doesn't know because it was interrupted."""
        encoding = self.encoding(body_id)
        if encoding is None:
            encoding = get_header(headers, "content-encoding") or ""
        return decode(self.stored_body(body_id), encoding)


@contextmanager
def _open_files(paths):
    files = []
    try:
        for path in paths:
            uri = f"{path.absolute().as_uri()}?mode=ro"
            files.append(sqlite3.connect(uri, uri=True))
            files[-1].row_factory = sqlite3.Row
        yield files
    finally:
        for file in files:
            file.close()


def _open_each(runs):
    for paths in runs:
        with _open_files(paths) as files:
            yield Run(files)


def open_runs(paths):
    """Opens files, or directories with files. Returns an iterator of Runs.

    It closes each Run before it opens the next, because there can be more files
    than a process may open."""
    runs = {}
    for path in map(lambda p: Path(p).expanduser(), paths):
        for file_path in sorted(path.rglob("*.sqlite")) if path.is_dir() else [path]:
            with _open_files([file_path]) as [file]:
                (version,) = file.execute("PRAGMA user_version").fetchone()
                if not version:
                    continue  # Firefox couldn't even create the tables.
                if version != SCHEMA_VERSION:
                    raise ValueError(f"{file_path} has the unknown version {version}")
                recording = file.execute("SELECT * FROM recording").fetchone()
            key = recording["site"], recording["run"]
            runs.setdefault(key, []).append((recording["started"], file_path))
    if not runs:
        raise FileNotFoundError("There are no recordings")
    return _open_each([path for _, path in sorted(run)] for run in runs.values())


def get_header(headers, name):
    return next((v for n, v in headers or () if n.lower() == name), None)


def decode(chunks, encoding):
    """Undoes the encodings in the value of a Content-Encoding header.

    Like Firefox, it ignores names that don't mean anything, such as "utf-8"."""
    for name in reversed([part.strip().lower() for part in encoding.split(",")]):
        if name in ("dcb", "dcz"):
            raise ValueError(f"{name} needs a dictionary from an earlier response")
        if name in DECODERS:
            chunks = DECODERS[name](chunks)
    return chunks


def _decode_deflate(chunks):
    # Some servers leave out the header that zlib expects.
    chunks = iter(chunks)
    start = b""
    while len(start) < 2 and (chunk := next(chunks, None)) is not None:
        start += chunk
    has_header = (
        len(start) >= 2
        and start[0] & 15 == 8
        and int.from_bytes(start[:2], "big") % 31 == 0
    )
    decoder = zlib.decompressobj(zlib.MAX_WBITS if has_header else -zlib.MAX_WBITS)
    yield decoder.decompress(start)
    for chunk in chunks:
        yield decoder.decompress(chunk)


def _decode_members(chunks, create_decoder, magic):
    """For formats where several compressed files can follow each other.

    Each starts with magic. Other data after the first is ignored."""
    decoder = create_decoder()
    for chunk in chunks:
        rest = chunk
        while rest:
            if decoder.eof:
                if not magic.startswith(rest[: len(magic)]):
                    return
                decoder = create_decoder()
            yield decoder.decompress(rest)
            rest = decoder.unused_data


def _decode_gzip(chunks):
    return _decode_members(
        chunks, lambda: zlib.decompressobj(zlib.MAX_WBITS | 16), b"\x1f\x8b"
    )


def _decode_zstd(chunks):
    from compression import zstd

    return _decode_members(chunks, zstd.ZstdDecompressor, b"\x28\xb5\x2f\xfd")


def _decode_brotli(chunks):
    import brotli

    decoder = brotli.Decompressor()
    for chunk in chunks:
        yield decoder.process(chunk)


DECODERS = {
    "br": _decode_brotli,
    "deflate": _decode_deflate,
    "gzip": _decode_gzip,
    "x-gzip": _decode_gzip,
    "zstd": _decode_zstd,
}


def write_json_lines(runs, out):
    """Writes each exchange and each message as a line of JSON."""

    def describe_body(run, body_id, headers):
        # Bodies that aren't text can be large: only their size.
        decoder = codecs.getincrementaldecoder("utf-8")()
        text, size = [], 0
        try:
            for chunk in run.body(body_id, headers):
                size += len(chunk)
                if text is not None:
                    try:
                        text.append(decoder.decode(chunk))
                    except UnicodeDecodeError:
                        text = None
        except Exception as e:  # Each decoder has its own errors.
            return {"error": f"Can't decode it: {e}"}
        if text is None:
            return {"size": size}
        if decoder.getstate()[0]:  # It was cut off in the middle of a character.
            text.append("\ufffd")
        return "".join(text)

    for run in runs:
        for exchange in run.exchanges():
            for kind in ("request", "response"):
                if (body_id := exchange[f"{kind}_body"]) is not None:
                    exchange[f"{kind}_body"] = describe_body(
                        run, body_id, exchange[f"{kind}_headers"]
                    )
            print(json.dumps({"exchange": exchange}), file=out)
        for message in run.messages():
            if isinstance(message["data"], bytes):
                message["data"] = {"base64": base64.b64encode(message["data"]).decode()}
            print(json.dumps({"message": message}), file=out)


class WarcWriter:
    def __init__(self, out):
        self._out = out

    def write(self, record_type, time, block, headers):
        """Writes a record and returns its ID.

        block is a function that returns an iterable of bytes, because it is
        needed twice: first for the length and the digest."""
        record_id = f"<urn:uuid:{uuid.uuid4()}>"
        digest, length = hashlib.sha256(), 0
        for chunk in block():
            digest.update(chunk)
            length += len(chunk)
        date = datetime.fromtimestamp(time / 1_000_000, UTC)
        lines = [
            "WARC/1.1",
            f"WARC-Type: {record_type}",
            f"WARC-Record-ID: {record_id}",
            f"WARC-Date: {date:%Y-%m-%dT%H:%M:%S.%fZ}",
            *(f"{name}: {value}" for name, value in headers if value is not None),
            f"WARC-Block-Digest: sha256:{base64.b32encode(digest.digest()).decode()}",
            f"Content-Length: {length}",
            "\r\n",
        ]
        with gzip.GzipFile(fileobj=self._out, mode="wb", mtime=0) as member:
            member.write("\r\n".join(lines).encode())
            for chunk in block():
                member.write(chunk)
            member.write(b"\r\n\r\n")
        return record_id


def write_warc(runs, out, with_credentials=False):
    """Writes HTTP exchanges as WARC 1.1.

    Returns how many WebSockets were left out, since WARC has no form for them."""
    writer = WarcWriter(out)
    websockets = 0
    for run in runs:
        version = run.recordings[0]["firefox_version"]
        info = (
            f"software: Firefox {version}, traffic_log.py\r\n"
            "format: WARC File Format 1.1\r\n"
        ).encode()
        writer.write(
            "warcinfo",
            datetime.now(UTC).timestamp() * 1_000_000,
            lambda info=info: [info],
            [("Content-Type", "application/warc-fields")],
        )
        seen_bodies = set()
        for exchange in run.exchanges():
            if exchange["destination"] == "websocket":
                websockets += 1
                continue
            body = exchange["response_body"]
            if body is not None:
                if exchange["source"] == "cache" and body in seen_bodies:
                    continue
                seen_bodies.add(body)
            _write_exchange(writer, run, exchange, with_credentials)
    return websockets


def _write_exchange(writer, run, exchange, with_credentials):
    url = exchange["url"].partition("#")[0]
    common = [
        ("WARC-Target-URI", url),
        ("WARC-IP-Address", exchange["remote_address"]),
        ("WARC-Protocol", exchange["protocol"]),
    ]

    def write(kind, time, start_line, has_body, is_complete, extra=()):
        headers, body_id = exchange[f"{kind}_headers"], exchange[f"{kind}_body"]
        size = run.stored_size(body_id)
        kept = []
        for name, value in headers:
            lower = name.lower()
            if (
                lower in ("transfer-encoding", "trailer")
                or lower.startswith("x-firefox-")
                or (lower == "content-length" and has_body)
                or (lower == "content-encoding" and run.encoding(body_id) == "")
                or (lower in CREDENTIAL_HEADERS and not with_credentials)
            ):
                continue
            kept.append(f"{name}: {value}")
        if has_body:
            kept.append(f"Content-Length: {size}")
        head = "\r\n".join([start_line, *kept, "", ""]).encode("latin-1")

        def block():
            yield head
            yield from run.stored_body(body_id)

        return writer.write(
            kind,
            time,
            block,
            [
                *common,
                *extra,
                ("WARC-Truncated", None if is_complete else "unspecified"),
                ("Content-Type", f"application/http;msgtype={kind}"),
            ],
        )

    concurrent_to = []
    if exchange["status"] is not None:
        length = get_header(exchange["response_headers"], "content-length")
        has_body = not (
            exchange["method"] == "HEAD"
            or exchange["status"] < 200
            or exchange["status"] in (204, 304)
        )
        response_id = write(
            "response",
            exchange["responded"],
            f"HTTP/1.1 {exchange['status']} {exchange['status_text']}",
            has_body,
            not has_body
            or length == "0"
            or (
                run.encoding(exchange["response_body"]) is not None
                and exchange["result"] == "NS_OK"
                and (
                    length is None
                    or exchange["source"] != "network"
                    or length == str(exchange["encoded_size"])
                )
            ),
        )
        concurrent_to = [("WARC-Concurrent-To", response_id)]

    parts = urlsplit(url)
    target = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
    length = get_header(exchange["request_headers"], "content-length")
    has_body = exchange["request_body"] is not None
    write(
        "request",
        exchange["responded"] or exchange["started"],
        f"{exchange['method']} {target} HTTP/1.1",
        has_body,
        run.encoding(exchange["request_body"]) is not None
        if has_body
        else length in (None, "0"),
        concurrent_to,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__.partition("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    jsonl = commands.add_parser(
        "jsonl", help="print exchanges and WebSocket messages as JSON Lines"
    )
    warc = commands.add_parser("warc", help="convert the exchanges to WARC")
    warc.add_argument("output", help="a new .warc.gz file")
    warc.add_argument(
        "--with-credentials",
        action="store_true",
        help="keep the headers with cookies and passwords",
    )
    for command in (jsonl, warc):
        command.add_argument("input", nargs="+", help="a .sqlite file or a directory")
    args = parser.parse_args()

    runs = open_runs(args.input)
    if args.command == "jsonl":
        write_json_lines(runs, sys.stdout)
        return
    with open(args.output, "xb") as out:
        websockets = write_warc(runs, out, args.with_credentials)
    if websockets:
        print(f"Left out {websockets} WebSockets.", file=sys.stderr)
    if not args.with_credentials:
        print(
            "Left out the usual headers with cookies and passwords."
            " URLs, bodies and other headers can still contain some.",
            file=sys.stderr,
        )


if __name__ == "__main__":
    main()
