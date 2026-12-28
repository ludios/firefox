"use strict";

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

// No file can be created below the path of another file. Set this before
// anything asks for the temporary directory, because Linux remembers it.
const notADirectory = Services.dirsvc.get("XREExeF", Ci.nsIFile).path;
Services.env.set("TMPDIR", notADirectory);
Services.env.set("TMP", notADirectory); // Windows

const DATA = "1234567890ABCDEF".repeat(32);

const server = new HttpServer();
let url;
let sendRest;

async function checkBlob(blob) {
  Assert.equal(blob.blobImplType, "MemoryBlobImpl", "The blob is in memory");
  Assert.equal(await blob.text(), DATA, "The blob has all of the data");
}

add_setup(() => {
  Services.prefs.setIntPref("dom.blob.memoryToTemporaryFile", 1);

  server.registerPathHandler("/at-once", (request, response) => {
    response.write(DATA);
  });
  server.registerPathHandler("/in-parts", (request, response) => {
    response.processAsync();
    response.write(DATA.slice(0, 100));
    sendRest = () => {
      response.write(DATA.slice(100));
      response.finish();
      sendRest = null;
    };
  });
  server.start(-1);
  registerCleanupFunction(() => server.stop());
  url = `http://localhost:${server.identity.primaryPort}`;
});

add_task(async function test_fetch() {
  const response = await fetch(url + "/at-once");
  await checkBlob(await response.blob());
});

add_task(async function test_xhr_with_more_data_after_the_failure() {
  const xhr = new XMLHttpRequest();
  xhr.open("GET", url + "/in-parts");
  xhr.responseType = "blob";
  xhr.onprogress = () => sendRest?.();
  await new Promise(resolve => {
    xhr.onloadend = resolve;
    xhr.send();
  });
  await checkBlob(xhr.response);
});
