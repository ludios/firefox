"use strict";

const server = createHttpServer({ hosts: ["example.com"] });
server.registerDirectory("/data/", do_get_file("data"));

const PAGE_URL = "http://example.com/data/file_sample.html";

add_task(async function test_contentscript_fetch_keepalive() {
  const extension = ExtensionTestUtils.loadExtension({
    manifest: {
      content_scripts: [{ matches: [PAGE_URL], js: ["content_script.js"] }],
    },
    files: {
      async "content_script.js"() {
        const init = { keepalive: true };
        for (const args of [
          [location.href, init],
          [new Request(location.href, init)],
        ]) {
          try {
            const response = await fetch(...args);
            browser.test.assertEq(200, response.status, "Response status");
          } catch (e) {
            browser.test.fail(`fetch() rejected: ${e}`);
          }
        }
        browser.test.sendMessage("done");
      },
    },
  });
  await extension.startup();
  const page = await ExtensionTestUtils.loadContentPage(PAGE_URL);
  await extension.awaitMessage("done");
  await page.close();
  await extension.unload();
});

add_task(async function test_system_global_fetch_keepalive() {
  const response = await fetch(PAGE_URL, { keepalive: true });
  equal(response.status, 200, "Response status");
});
