"use strict";

const server = createHttpServer({ hosts: ["example.com", "example.org"] });

// Requests for the stylesheets wait for the image, which is requested after the
// links, so that the second link joins the load that the first one started.
// Links in the markup could be preloaded, maybe with the image.
let imageRequested = Promise.withResolvers();
let sheetRequests = 0;

server.registerPathHandler("/page", (request, response) => {
  response.setHeader("Content-Type", "text/html", false);
  response.write(`<!DOCTYPE html><script>
    for (let i = 0; i < 2; i++) {
      let link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "http://example.org/sheet.css";
      document.head.append(link);
    }
    new Image().src = "/image";
  </script>`);
});
server.registerPathHandler("/image", () => imageRequested.resolve());
server.registerPathHandler("/sheet.css", async (request, response) => {
  sheetRequests++;
  response.processAsync();
  response.setHeader("Content-Type", "text/css", false);
  response.write("body { color: green; }");
  await imageRequested.promise;
  response.finish();
});

add_task(async function test_cross_origin_stylesheet_without_permission() {
  let extension = ExtensionTestUtils.loadExtension({
    manifest: {
      content_scripts: [
        { js: ["contentscript.js"], matches: ["http://example.com/page"] },
      ],
    },
    files: {
      "contentscript.js": async () => {
        if (document.readyState != "complete") {
          await new Promise(resolve => window.addEventListener("load", resolve));
        }
        let sheets = Array.from(document.styleSheets);
        browser.test.assertEq(2, sheets.length, "Both stylesheets are there");
        for (let sheet of sheets) {
          browser.test.assertThrows(
            () => sheet.cssRules,
            /Not allowed to access cross-origin stylesheet/,
            "The content script can't read the rules"
          );
        }
        browser.test.sendMessage("done");
      },
    },
  });
  await extension.startup();
  let contentPage = await ExtensionTestUtils.loadContentPage(
    "http://example.com/page"
  );
  await extension.awaitMessage("done");
  Assert.equal(sheetRequests, 1, "The stylesheet was loaded once");
  await contentPage.close();
  await extension.unload();
});
