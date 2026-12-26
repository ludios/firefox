/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { HttpServer } = ChromeUtils.importESModule(
  "resource://testing-common/httpd.sys.mjs"
);
const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);

// The viewer's own requests need the credentials with which the user opened the
// file.
add_task(async function test_range_requests() {
  await SpecialPowers.pushPrefEnv({ set: [["pdfjs.disableStream", true]] });
  makePDFJSHandler();

  const pdf = await IOUtils.read(getTestFilePath("file_pdfjs_test.pdf"));
  const authorization = `Basic ${btoa("user:pass")}`;
  let rangeRequests = 0;
  let pendingResponse;

  const server = new HttpServer();
  server.registerPathHandler("/test.pdf", (request, response) => {
    if (
      !request.hasHeader("Authorization") ||
      request.getHeader("Authorization") != authorization
    ) {
      response.setStatusLine(request.httpVersion, 401, "Unauthorized");
      response.setHeader("WWW-Authenticate", `Basic realm="test"`);
      return;
    }
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/pdf");
    let data;
    if (request.hasHeader("Range")) {
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(
        request.getHeader("Range")
      );
      data = pdf.subarray(first, Number(last) + 1);
      response.setStatusLine(request.httpVersion, 206, "Partial Content");
      response.setHeader(
        "Content-Range",
        `bytes ${first}-${last}/${pdf.length}`
      );
      rangeRequests++;
      pendingResponse?.finish();
      pendingResponse = null;
    } else {
      // The viewer doesn't wait for the rest.
      data = pdf.subarray(0, 1000);
      response.setHeader("Content-Length", `${pdf.length}`);
      response.processAsync();
      pendingResponse = response;
    }
    const stream = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
      Ci.nsIBinaryOutputStream
    );
    stream.setOutputStream(response.bodyOutputStream);
    stream.writeByteArray(data);
  });
  server.start(-1);
  registerCleanupFunction(() => server.stop());

  const port = server.identity.primaryPort;
  const url = `http://localhost:${port}/test.pdf`;
  server.registerPathHandler("/frame", (request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.write(`<iframe src="${url}" width="900" height="600"></iframe>`);
  });

  for (const page of [url, `http://127.0.0.1:${port}/frame`]) {
    info(`Loading ${page}`);
    rangeRequests = 0;
    await BrowserTestUtils.withNewTab("about:blank", async browser => {
      BrowserTestUtils.startLoadingURIString(browser, page);
      await PromptTestUtils.handleNextPrompt(
        browser,
        {
          modalType: Ci.nsIPrompt.MODAL_TYPE_TAB,
          promptType: "promptUserAndPass",
        },
        { buttonNumClick: 0, loginInput: "user", passwordInput: "pass" }
      );
      await TestUtils.waitForCondition(
        () => rangeRequests,
        "The viewer requests parts of the file"
      );
      const context =
        page == url
          ? browser.browsingContext
          : browser.browsingContext.children[0];
      await waitForSelector(
        context,
        ".textLayer .endOfContent",
        "The viewer shows the file"
      );
      await waitForPdfJSClose(context);
    });
    Services.obs.notifyObservers(null, "net:clear-active-logins");
  }
});
