/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * Check that the text which -webkit-text-security hides isn't in the PDF.
 */

const pdfjsLib = ChromeUtils.importESModule("resource://pdf.js/build/pdf.mjs");
pdfjsLib.GlobalWorkerOptions.workerSrc =
  "resource://pdf.js/build/pdf.worker.mjs";

add_task(async function testTextSecurity() {
  await PrintHelper.withTestPage(async helper => {
    let data = await PrintHelper.printToPDF(helper.sourceBrowser);
    let pdf = await pdfjsLib.getDocument({ data }).promise;
    let { items } = await (await pdf.getPage(1)).getTextContent();
    let text = items.map(item => item.str).join("");
    ok(text.includes("visible"), `Should have the visible text: ${text}`);
    ok(!/secret/i.test(text), `Shouldn't have any hidden text: ${text}`);
  }, "file_print_text_security.html");
});
