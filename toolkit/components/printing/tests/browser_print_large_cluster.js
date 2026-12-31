/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * Check that we can print a character that the font replaces with more glyphs
 * than DrawTargetSkia passes to Skia at once.
 */

const pdfjsLib = ChromeUtils.importESModule("resource://pdf.js/build/pdf.mjs");
pdfjsLib.GlobalWorkerOptions.workerSrc =
  "resource://pdf.js/build/pdf.worker.mjs";

add_task(async function testLargeCluster() {
  await PrintHelper.withTestPage(async helper => {
    let data = await PrintHelper.printToPDF(helper.sourceBrowser);
    let pdf = await pdfjsLib.getDocument({ data }).promise;
    is(pdf.numPages, 1, "Should have printed one page");
    let { items } = await (await pdf.getPage(1)).getTextContent();
    let text = items.map(item => item.str).join("");
    ok(
      text.includes("bab"),
      `Should have kept the text of the glyphs: ${text}`
    );
  }, "file_print_large_cluster.html");
});
