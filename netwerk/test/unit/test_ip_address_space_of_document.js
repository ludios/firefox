/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The address space of a document has to be that of the server that it came
// from, or unknown.

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);

let baseURL;

add_setup(function () {
  const server = new HttpServer();
  server.registerPathHandler("/partial", (request, response) => {
    if (request.hasHeader("Range")) {
      response.setStatusLine(request.httpVersion, 206, "Partial Content");
      response.setHeader("Content-Range", "bytes 2-3/4");
      response.setHeader("ETag", '"page"');
      response.write("ge");
    } else {
      response.seizePower();
      response.write(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 4\r\n" +
          'Accept-Ranges: bytes\r\nETag: "page"\r\n\r\npa'
      );
      response.finish();
    }
  });
  server.registerPathHandler("/fresh", (request, response) => {
    response.setHeader("Cache-Control", "max-age=3600");
    response.write("page");
  });
  server.registerPathHandler("/redirect", (request, response) => {
    response.setStatusLine(request.httpVersion, 302, "Found");
    response.setHeader("Location", "/fresh");
  });
  server.start(-1);
  registerCleanupFunction(() => server.stop());
  baseURL = `http://localhost:${server.identity.primaryPort}`;
});

async function load(path, flags) {
  const chan = NetUtil.newChannel({
    uri: baseURL + path,
    loadUsingSystemPrincipal: true,
    contentPolicyType: Ci.nsIContentPolicy.TYPE_DOCUMENT,
  });
  const [request, data] = await new Promise(resolve => {
    chan.asyncOpen(
      new ChannelListener((...args) => resolve(args), null, flags)
    );
  });
  return {
    data,
    addressSpace: request.QueryInterface(Ci.nsIChannel).loadInfo.ipAddressSpace,
  };
}

async function setCachedAddress(path, address) {
  const entry = await new Promise(resolve => {
    asyncOpenCacheEntry(
      baseURL + path,
      "disk",
      Ci.nsICacheStorage.OPEN_READONLY,
      Services.loadContextInfo.custom(false, {
        partitionKey: "(http,localhost)",
      }),
      (status, cacheEntry) => {
        Assert.equal(status, Cr.NS_OK);
        resolve(cacheEntry);
      }
    );
  });
  Assert.equal(entry.getMetaDataElement("peer-ip-address"), "127.0.0.1");
  entry.setMetaDataElement("peer-ip-address", address);
}

add_task(async function test_partially_cached_page() {
  Assert.deepEqual(await load("/partial", CL_EXPECT_LATE_FAILURE), {
    data: "pa",
    addressSpace: Ci.nsILoadInfo.Local,
  });
  await setCachedAddress("/partial", "8.8.8.8");
  Assert.deepEqual(
    await load("/partial"),
    { data: "page", addressSpace: Ci.nsILoadInfo.Public },
    "It has the address space of the server that sent its first part"
  );
});

add_task(async function test_redirect_to_page_without_address() {
  await load("/fresh");
  await setCachedAddress("/fresh", null);
  Assert.deepEqual(
    await load("/redirect"),
    { data: "page", addressSpace: Ci.nsILoadInfo.Unknown },
    "It doesn't have the address space of the server that redirected"
  );
});
