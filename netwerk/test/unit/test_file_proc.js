/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { Subprocess } = ChromeUtils.importESModule(
  "resource://gre/modules/Subprocess.sys.mjs"
);

const PREF = "network.file.block_proc.enabled";

registerCleanupFunction(() => {
  Services.prefs.clearUserPref(PREF);
});

function assertBlocked(spec, error) {
  Assert.throws(
    () =>
      NetUtil.newChannel({
        uri: spec,
        loadUsingSystemPrincipal: true,
      }).asyncOpen(new ChannelListener(() => {}, null, CL_EXPECT_FAILURE)),
    error,
    `${spec} is blocked`
  );
}

function load(spec) {
  return new Promise((resolve, reject) => {
    NetUtil.asyncFetch(
      { uri: spec, loadUsingSystemPrincipal: true },
      (stream, status) => {
        if (!Components.isSuccessCode(status)) {
          reject(new Error(`Loading ${spec} failed: ${status}`));
          return;
        }
        resolve(NetUtil.readInputStreamToString(stream, stream.available()));
      }
    );
  });
}

function makeZip(file) {
  let writer = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
  writer.open(file, 0x04 | 0x08 | 0x20);
  let stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
    Ci.nsIStringInputStream
  );
  stream.setByteStringData("hello");
  writer.addEntryStream(
    "hello.txt",
    Date.now() * 1000,
    Ci.nsIZipWriter.COMPRESSION_NONE,
    stream,
    false
  );
  writer.close();
}

let tmpDir;
let zipFile;

add_setup(function () {
  tmpDir = do_get_tempdir();
  tmpDir.append("file_proc_test");
  tmpDir.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
  registerCleanupFunction(() => tmpDir.remove(true));

  zipFile = tmpDir.clone();
  zipFile.append("test.zip");
  makeZip(zipFile);
});

add_task(function test_file_proc_blocked() {
  for (let spec of [
    "file:///proc/self/status",
    "file:///proc/",
    "file:///proc",
    "file:////proc/self/status",
    "file:///tmp/../proc/self/status",
    "file:///.%2fproc/self/status",
    "file:///%2fproc/self/status",
    "file:///tmp%2f..%2fproc/self/status",
    "file:///tmp%2f..%2f..%2f.%2f%2fproc/self/status",
    // Symlinks to something that isn't in /proc
    "file:///proc/self/exe",
    "file:///proc/self/root",
    "file:///tmp%2f..%2fproc/self/cwd",
    "file:///dev/fd",
    "file:///dev/fd/0",
    "file:///dev/.%2ffd/0",
    "file:///dev/stdin",
    "file:///dev/stdout",
    "file:///dev/stderr",
  ]) {
    assertBlocked(spec, /NS_ERROR_FILE_ACCESS_DENIED/);
  }
});

add_task(async function test_symlink_followed_by_parent() {
  const dir = `${tmpDir.path}/dir`;
  await IOUtils.makeDirectory(`${dir}/dir`);
  await IOUtils.writeUTF8(`${dir}/file.txt`, "hello");
  const ln = async (target, name) => {
    const { exitCode } = await Subprocess.call({
      command: await Subprocess.pathSearch("ln"),
      arguments: ["-s", target, `${tmpDir.path}/${name}`],
    }).then(process => process.wait());
    Assert.equal(exitCode, 0);
  };
  await ln("/tmp", "to-tmp");
  await ln("/proc/self", "to-proc");
  await ln(`${dir}/dir`, "to-dir");

  const base = `file://${tmpDir.path}`;
  for (const spec of [
    `${base}/to-tmp%2f..%2fproc/self/status`,
    `${base}/to-proc%2f..%2fself/status`,
  ]) {
    assertBlocked(spec, /NS_ERROR_FILE_ACCESS_DENIED/);
  }

  // The path of the target is longer than PATH_MAX.
  const half = "/" + Array(12).fill("d".repeat(200)).join("/");
  await IOUtils.makeDirectory(tmpDir.path + half);
  await ln(tmpDir.path + half, "to-half");
  await IOUtils.makeDirectory(`${tmpDir.path}/to-half${half}`);
  await ln(`${tmpDir.path}/to-half${half}`, "to-long");
  try {
    assertBlocked(
      `${base}/to-long${"%2f..".repeat(50)}%2fproc/self/status`,
      /NS_ERROR_FILE_ACCESS_DENIED/
    );
  } finally {
    await IOUtils.remove(`${tmpDir.path}/to-half/${"d".repeat(200)}`, {
      recursive: true,
    });
  }

  Assert.equal(await load(`${base}/to-dir%2f..%2ffile.txt`), "hello");
  Assert.equal(await load(`${base}/dir%2f..%2fdir/file.txt`), "hello");
});

add_task(function test_jar_proc_blocked() {
  for (const root of ["/proc/self/root", "/tmp%2f..%2fproc/self/root"]) {
    assertBlocked(
      `jar:file://${root}${zipFile.path}!/hello.txt`,
      /NS_ERROR_UNSAFE_CONTENT_TYPE/
    );
  }
});

add_task(async function test_non_proc_allowed() {
  let buffer = await load(
    `jar:${Services.io.newFileURI(zipFile).spec}!/hello.txt`
  );
  Assert.equal(buffer, "hello");
});

add_task(async function test_pref_disabled() {
  Services.prefs.setBoolPref(PREF, false);

  let buffer = await load("file:///proc/self/status");
  Assert.ok(buffer.includes("Pid:"));

  buffer = await load(`jar:file:///proc/self/root${zipFile.path}!/hello.txt`);
  Assert.equal(buffer, "hello");

  Services.prefs.clearUserPref(PREF);
});
