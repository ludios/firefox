/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The device-pixel-content-box of a ResizeObserver has to go with the spoofed
// devicePixelRatio.
add_task(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [["privacy.resistFingerprinting", true]],
  });

  const url =
    getRootDirectory(gTestPath).replace(
      "chrome://mochitests/content",
      "https://example.com"
    ) + "empty.html";
  await BrowserTestUtils.withNewTab(url, async browser => {
    for (const [zoom, expected] of [
      [1, 200],
      [1.5, 300],
    ]) {
      await SpecialPowers.spawn(
        browser,
        [zoom, expected],
        async (zoomLevel, expectedSize) => {
          SpecialPowers.setFullZoom(content, zoomLevel);
          // Workaround: content.devicePixelRatio has the unspoofed value.
          Assert.equal(
            content.wrappedJSObject.devicePixelRatio * 100,
            expectedSize,
            `devicePixelRatio at zoom ${zoomLevel}`
          );

          const { document } = content;
          const div = document.createElement("div");
          div.style = "position: absolute; width: 100px; height: 100px";
          const svgNS = "http://www.w3.org/2000/svg";
          const svg = document.createElementNS(svgNS, "svg");
          const rect = document.createElementNS(svgNS, "rect");
          rect.setAttribute("width", 100);
          rect.setAttribute("height", 100);
          svg.append(rect);
          document.body.append(div, svg);

          for (const target of [div, rect]) {
            const [entry] = await new Promise(resolve => {
              new content.ResizeObserver(resolve).observe(target, {
                box: "device-pixel-content-box",
              });
            });
            const [{ inlineSize, blockSize }] = entry.devicePixelContentBoxSize;
            Assert.deepEqual(
              [inlineSize, blockSize],
              [expectedSize, expectedSize],
              `Size of the <${target.localName}> at zoom ${zoomLevel}`
            );
          }
          div.remove();
          svg.remove();
        }
      );
    }
  });
});
