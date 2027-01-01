#!/usr/bin/env -S uv run --script
# Any copyright is dedicated to the Public Domain.
# http://creativecommons.org/publicdomain/zero/1.0/

# /// script
# requires-python = ">=3.14"
# dependencies = ["brotli", "warcio"]
# ///

"""Tests traffic_log.py with files that have the recorder's schema."""

import gzip
import io
import json
import re
import sqlite3
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

import brotli
from compression import zstd
from warcio.archiveiterator import ArchiveIterator

COMPONENT = Path(__file__).parent.parent
sys.path.insert(0, str(COMPONENT))

import traffic_log  # noqa: E402

SCHEMA = re.findall(
    r"`(CREATE [^`]*)`", (COMPONENT / "TrafficLogFile.sys.mjs").read_text()
)


def insert(file, table, **row):
    file.execute(
        f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join('?' * len(row))})",
        list(row.values()),
    )


def add_exchange(file, id, request_headers=(), response_headers=(), **row):
    defaults = {
        "started": 1_800_000_000_000_000,
        "destination": "fetch",
        "container": 0,
        "method": "GET",
        "url": f"https://example.com/{id}",
        "request_headers": json.dumps(request_headers),
        "responded": 1_800_000_000_100_000,
        "source": "network",
        "status": 200,
        "status_text": "OK",
        "response_headers": json.dumps(response_headers),
        "result": "NS_OK",
    }
    insert(file, "exchange", id=id, **(defaults | row))


def add_body(file, id, encoding, *chunks):
    insert(file, "body", id=id, encoding=encoding)
    for chunk in chunks:
        insert(file, "body_chunk", body=id, time=0, data=chunk)


class TrafficLogTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)

    def create_file(self, started=0, run="run"):
        file = sqlite3.connect(
            self.directory / f"{run}-{started}.sqlite", autocommit=True
        )
        self.addCleanup(file.close)
        for statement in SCHEMA:
            file.execute(statement)
        file.execute(f"PRAGMA user_version = {traffic_log.SCHEMA_VERSION}")
        insert(
            file,
            "recording",
            run=run,
            site="example.com",
            host="host",
            profile="profile",
            firefox_version="1",
            build_id="1",
            started=started,
        )
        return file

    def open_runs(self):
        return traffic_log.open_runs([self.directory])

    def get_json_lines(self):
        out = io.StringIO()
        traffic_log.write_json_lines(self.open_runs(), out)
        return [json.loads(line) for line in out.getvalue().splitlines()]

    def get_warc(self, **options):
        out = io.BytesIO()
        traffic_log.write_warc(self.open_runs(), out, **options)
        out.seek(0)
        records = {}
        iterator = ArchiveIterator(out, check_digests="raise")
        for record in iterator:
            content = record.content_stream().read()
            if record.rec_type != "warcinfo":
                path = record.rec_headers["WARC-Target-URI"].rpartition("/")[2]
                records[record.rec_type, path] = record, content
        return records

    def test_decode(self):
        text = b"text " * 1000
        raw = zlib.compressobj(wbits=-zlib.MAX_WBITS)
        for encoding, data in {
            "": text,
            "identity": text,
            "utf-8": text,
            "br": brotli.compress(text),
            "gzip": gzip.compress(text[:50]) + gzip.compress(text[50:]),
            "GZIP, br": brotli.compress(gzip.compress(text)),
            "x-gzip": gzip.compress(text) + bytes(20),
            "deflate": zlib.compress(text),
            " deflate": raw.compress(text) + raw.flush(),
            "zstd": zstd.compress(text[:50]) + zstd.compress(text[50:]),
        }.items():
            for size in (1, 7, len(data)):
                chunks = [data[i : i + size] for i in range(0, len(data), size)]
                with self.subTest(encoding=encoding, size=size):
                    self.assertEqual(
                        b"".join(traffic_log.decode(chunks, encoding)), text
                    )
        with self.assertRaises(ValueError):
            traffic_log.decode([b""], "dcz")

    def test_run_with_several_files(self):
        data = zstd.compress(b"text " * 1000)
        second = self.create_file(started=2)
        first = self.create_file(started=1)
        add_exchange(first, 1, response_body=2, result=None)
        add_body(first, 2, None, data[:9])
        add_exchange(second, 1, response_body=2)
        add_body(second, 2, "zstd", data[9:])
        self.create_file(run="other run")

        runs = {}
        for run in self.open_runs():
            [name] = {recording["run"] for recording in run.recordings}
            results = [exchange["result"] for exchange in run.exchanges()]
            runs[name] = results, b"".join(run.body(2))
        self.assertEqual(
            runs, {"run": (["NS_OK"], b"text " * 1000), "other run": ([], b"")}
        )

    def test_json_lines(self):
        file = self.create_file()
        bodies = {
            1: ("text", ["", b"te", b"xt"]),
            2: ({"size": 3}, ["", b"\xff\0\0"]),
            3: ("text\ufffd", ["", "text€".encode()[:-1]]),
            4: ("interrupted", [None, zlib.compress(b"interrupted")]),
        }
        for id, (_, body) in bodies.items():
            add_exchange(
                file,
                id,
                response_body=id,
                response_headers=[["Content-Encoding", "deflate"]],
            )
            add_body(file, id, *body)
        message = {"exchange": 5, "time": 6, "direction": "sent"}
        insert(file, "websocket_message", type="text", data="hi", **message)
        insert(file, "websocket_message", type="binary", data=b"\0\xff", **message)

        lines = self.get_json_lines()
        self.assertEqual(
            {
                line["exchange"]["id"]: line["exchange"]["response_body"]
                for line in lines[:4]
            },
            {id: expected for id, (expected, _) in bodies.items()},
        )
        self.assertEqual(
            [line["message"]["data"] for line in lines[4:]],
            ["hi", {"base64": "AP8="}],
        )

    def test_warc(self):
        file = self.create_file()
        data = gzip.compress(b"text")
        add_exchange(
            file,
            1,
            method="POST",
            url="https://example.com/a/post?b#c",
            request_headers=[["Cookie", "secret"], ["Content-Length", "4"]],
            request_body=10,
            response_body=11,
            response_headers=[
                ["Content-Encoding", "gzip"],
                ["Content-Length", "1"],
                ["Set-Cookie", "secret"],
                ["X-Latin", "\xe9"],
            ],
            encoded_size=1,
        )
        add_body(file, 10, "", b"a=1&")
        add_body(file, 11, "gzip", data)
        add_exchange(file, 2, url="https://example.com/again", response_body=11)
        file.execute("UPDATE exchange SET source = 'cache' WHERE id = 2")
        location = [["Location", "/"]]
        add_exchange(file, 3, status=302, response_headers=location)
        add_exchange(file, 4, status=301, response_headers=location, source="cache")
        add_exchange(file, 5, destination="websocket", status=101)
        add_exchange(file, 6, status=None, request_body=12, result="NS_ERROR_ABORT")
        add_body(file, 12, None, b"begin")
        add_exchange(file, 7, response_body=13, response_headers=[])
        add_body(file, 13, None)

        records = self.get_warc()
        self.assertEqual(
            {path: [] for _, path in records}.keys(), {"post?b", "3", "4", "6", "7"}
        )
        self.assertNotIn(("response", "6"), records)

        request, content = records["request", "post?b"]
        self.assertEqual(request.http_headers.statusline, "/a/post?b HTTP/1.1")
        self.assertEqual(request.http_headers.headers, [("Content-Length", "4")])
        self.assertEqual(content, b"a=1&")
        response, content = records["response", "post?b"]
        self.assertEqual(content, b"text")
        headers = response.http_headers
        self.assertEqual(headers["Content-Encoding"], "gzip")
        self.assertEqual(headers["Content-Length"], str(len(data)))
        self.assertIsNone(headers["Set-Cookie"])

        self.assertEqual(
            {key for key, (r, _) in records.items() if r.rec_headers["WARC-Truncated"]},
            {("response", "3"), ("response", "4"), ("request", "6"), ("response", "7")},
        )
        request, _ = self.get_warc(with_credentials=True)["request", "post?b"]
        self.assertEqual(request.http_headers["Cookie"], "secret")


if __name__ == "__main__":
    unittest.main()
