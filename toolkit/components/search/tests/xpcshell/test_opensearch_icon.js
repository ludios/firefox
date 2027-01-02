/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// Whatever the type of an icon, a content process decodes it, and the engine
// keeps a PNG of at most 64x64 pixels.
const PNG_PREFIX = "data:image/png;base64,";
const ICON_TESTS = [
  {
    name: "Big Icon",
    image: "bigIcon.ico",
    expectedWidth: 64,
  },
  {
    name: "Remote Icon",
    image: "remoteIcon.ico",
    expectedWidth: 16,
  },
  {
    name: "SVG Icon",
    image: "svgIcon.svg",
    expectedWidth: 64,
  },
];

let ENGINE_NO_ICONS;

function getPNGWidth(dataURL) {
  let png = Uint8Array.fromBase64(dataURL.slice(PNG_PREFIX.length));
  return new DataView(png.buffer).getUint32(16);
}

add_setup(async function () {
  let server = useHttpServer("");
  server.registerContentType("sjs", "sjs");
  ENGINE_NO_ICONS = `${gHttpURL}/opensearch/fr-domain-iso8859-1.xml`;
  await SearchService.init();
});

add_task(async function test_icon_types() {
  for (let test of ICON_TESTS) {
    info(`Testing ${test.name}`);

    let promiseEngineAdded = SearchTestUtils.promiseSearchNotification(
      SearchUtils.MODIFIED_TYPE.ADDED,
      SearchUtils.TOPIC_ENGINE_MODIFIED
    );
    let promiseIconChanged = SearchTestUtils.promiseSearchNotification(
      SearchUtils.MODIFIED_TYPE.ICON_CHANGED,
      SearchUtils.TOPIC_ENGINE_MODIFIED
    );
    const engineData = {
      baseURL: `${gHttpURL}/data/`,
      imageURL: `${gHttpURL}/icons/${test.image}`,
      name: test.name,
      method: "GET",
    };
    // The easiest way to test adding the icon is via a generated xml, otherwise
    // we have to somehow insert the address of the server into it.
    SearchTestUtils.installOpenSearchEngine({
      url: `${gHttpURL}/sjs/engineMaker.sjs?${JSON.stringify(engineData)}`,
    });
    let engine = await promiseEngineAdded;
    await promiseIconChanged;

    let iconURL = await engine.getIconURL();
    Assert.ok(iconURL, `${test.name} engine has an icon`);
    Assert.ok(iconURL.startsWith(PNG_PREFIX), `${test.name} is a PNG`);
    Assert.equal(
      getPNGWidth(iconURL),
      test.expectedWidth,
      `${test.name} has the expected width`
    );
  }
});

add_task(async function test_multiple_icons_in_file() {
  let engine = await SearchTestUtils.installOpenSearchEngine({
    url: `${gHttpURL}/opensearch/images.xml`,
  });

  await TestUtils.waitForCondition(
    () => Object.keys(engine._iconMapObj ?? {}).length == 3,
    "Should have added all the items to the map"
  );
  const { 16: ico16, 32: ico32, 256: ico256 } = engine._iconMapObj;
  Assert.equal(new Set([ico16, ico32, ico256]).size, 3, "The icons differ.");

  Assert.equal(await engine.getIconURL(), ico16, "Default should be 16.");
  info("Available dimensions should return the exact icon.");
  Assert.equal(await engine.getIconURL(16), ico16);
  Assert.equal(await engine.getIconURL(32), ico32);
  Assert.equal(await engine.getIconURL(256), ico256);

  info("Other dimensions should return the closest icon.");
  Assert.equal(await engine.getIconURL(257), ico256);
  Assert.equal(await engine.getIconURL(255), ico256);
  Assert.equal(await engine.getIconURL(33), ico32);
  Assert.equal(await engine.getIconURL(31), ico32);
  Assert.equal(await engine.getIconURL(17), ico16);
  Assert.equal(await engine.getIconURL(15), ico16);

  Assert.equal(await engine.getIconURL(77), ico256);
  Assert.equal(await engine.getIconURL(76), ico32);
});

add_task(async function test_icon_not_in_opensearch_file_invalid() {
  consoleAllowList.push("Error while setting icon for search engine");
  for (let invalidURL of [
    "data:image/svg+xml;base64,invalid+svg",
    "data:image/x-icon;base64,invalid+ico",
  ]) {
    let promiseError = TestUtils.consoleMessageObserved(msg =>
      msg.wrappedJSObject.arguments[0].includes?.(
        "Error while setting icon for search engine"
      )
    );
    let engine = await SearchService.addOpenSearchEngine(
      ENGINE_NO_ICONS,
      invalidURL
    );

    await promiseError;
    Assert.equal(
      await engine.getIconURL(),
      undefined,
      `An icon that can't be decoded isn't added: ${invalidURL}`
    );

    await SearchService.removeEngine(engine);
  }
});

add_task(async function test_icon_not_in_opensearch_file_svg() {
  let promiseIconChanged = SearchTestUtils.promiseSearchNotification(
    SearchUtils.MODIFIED_TYPE.ICON_CHANGED,
    SearchUtils.TOPIC_ENGINE_MODIFIED
  );
  let icoIconDataUrl = await SearchTestUtils.fetchAsDataUrl(
    `${gHttpURL}/icons/svgIcon.svg`
  );

  let engine = await SearchService.addOpenSearchEngine(
    ENGINE_NO_ICONS,
    icoIconDataUrl
  );

  await promiseIconChanged;
  let sizes = Object.keys(engine._iconMapObj);
  Assert.deepEqual(sizes, ["64"], "Icon has the size of the PNG.");
  Assert.equal(getPNGWidth(await engine.getIconURL(64)), 64, "Correct icon");
  await SearchService.removeEngine(engine);
});

add_task(async function test_icon_not_in_opensearch_file_ico() {
  let promiseIconChanged = SearchTestUtils.promiseSearchNotification(
    SearchUtils.MODIFIED_TYPE.ICON_CHANGED,
    SearchUtils.TOPIC_ENGINE_MODIFIED
  );
  let icoIconDataUrl = await SearchTestUtils.fetchAsDataUrl(
    `${gHttpURL}/icons/multipleSizes.ico`
  );

  let engine = await SearchService.addOpenSearchEngine(
    ENGINE_NO_ICONS,
    icoIconDataUrl
  );

  await promiseIconChanged;
  let sizes = Object.keys(engine._iconMapObj);
  Assert.deepEqual(sizes, ["32"], "Icon size was correctly detected.");
  Assert.equal(getPNGWidth(await engine.getIconURL(32)), 32, "Correct icon");
  await SearchService.removeEngine(engine);
});
