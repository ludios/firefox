/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The connection of a WebTransport session is partitioned by the top-level site
// of the page that opens it.

"use strict";

const SESSION_URL = "https://example.net:4433/";

async function partitionKeyOfWebTransport(browser, task) {
  const observed = TestUtils.topicObserved(
    "http-on-opening-request",
    subject => subject.QueryInterface(Ci.nsIChannel).URI.spec == SESSION_URL
  );
  await SpecialPowers.spawn(browser, [SESSION_URL], task);
  const [channel] = await observed;
  return channel.loadInfo.cookieJarSettings.partitionKey;
}

add_task(async function test_webtransport_partition() {
  await BrowserTestUtils.withNewTab("https://example.com/", async browser => {
    Assert.equal(
      await partitionKeyOfWebTransport(browser, url => {
        const transport = new content.WebTransport(url);
        transport.ready.catch(() => {});
        transport.closed.catch(() => {});
      }),
      "(https,example.com)",
      "Session of a document"
    );

    Assert.equal(
      await partitionKeyOfWebTransport(browser, url => {
        const source = `
          const transport = new WebTransport("${url}");
          transport.ready.catch(() => {});
          transport.closed.catch(() => {});
        `;
        content.testWorker = new content.Worker(
          content.URL.createObjectURL(new content.Blob([source]))
        );
      }),
      "(https,example.com)",
      "Session of a worker"
    );
  });
});
