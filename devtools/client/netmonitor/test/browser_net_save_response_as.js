/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs"
);

var MockFilePicker = SpecialPowers.MockFilePicker;
MockFilePicker.init();

/**
 * Tests if saving a response to a file works..
 */

add_task(async function () {
  const { tab, monitor } = await initNetMonitor(
    CONTENT_TYPE_WITHOUT_CACHE_URL,
    { requestCount: 1 }
  );
  info("Starting test... ");

  const { document } = monitor.panelWin;

  // Execute requests.
  await performRequests(monitor, tab, CONTENT_TYPE_WITHOUT_CACHE_REQUESTS);

  // Create the folder the gzip file will be saved into
  const destDir = createTemporarySaveDirectory();
  let destFile;

  MockFilePicker.displayDirectory = destDir;
  const saveDialogClosedPromise = new Promise(resolve => {
    MockFilePicker.showCallback = function (fp) {
      info("MockFilePicker showCallback");
      const fileName = fp.defaultString;
      destFile = destDir.clone();
      destFile.append(fileName);
      MockFilePicker.setFiles([destFile]);

      resolve(destFile.path);
    };
  });

  const originWritten = Promise.withResolvers();
  const downloadPlatformCid = MockRegistrar.register(
    "@mozilla.org/toolkit/download-platform;1",
    {
      QueryInterface: ChromeUtils.generateQI(["mozIDownloadPlatform"]),
      async maybeWriteDownloadOriginInformation(...args) {
        originWritten.resolve(args);
        return true;
      },
    }
  );

  registerCleanupFunction(function () {
    MockFilePicker.cleanup();
    MockRegistrar.unregister(downloadPlatformCid);
  });

  // Select gzip request.

  await triggerSaveResponseAs(
    monitor,
    document.querySelectorAll(".request-list-item")[6]
  );

  info("Wait for the save dialog to close");
  const savedPath = await saveDialogClosedPromise;

  const expectedFile = destDir.clone();
  expectedFile.append("sjs_content-type-test-server.sjs");

  is(savedPath, expectedFile.path, "Response was saved to correct path");

  await waitForFileSavedToDisk(savedPath);

  const buffer = await IOUtils.read(savedPath);
  const savedFileContent = new TextDecoder().decode(buffer);

  // The content is set by https://searchfox.org/firefox-main/source/devtools/client/netmonitor/test/sjs_content-type-test-server.sjs#360
  // (the "gzip" case)
  is(
    savedFileContent,
    new Array(1000).join("Hello gzip!"),
    "Saved response has the correct text"
  );

  info("Wait for the origin of the file to be written");
  const [file, sourceUri, referrerInfo, isPrivate] =
    await originWritten.promise;
  is(file.path, savedPath, "Origin was written for the saved file");
  is(
    sourceUri.spec,
    CONTENT_TYPE_SJS + "?fmt=gzip",
    "Origin is the URL of the response"
  );
  is(referrerInfo, null, "No referrer was given");
  is(isPrivate, true, "The URL itself isn't stored");

  await teardown(monitor);
});
