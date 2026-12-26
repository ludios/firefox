/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

// The parent process must take the principals of a permission request from the
// window that asks, and not believe the ones that the content process sends.

const { PermissionTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PermissionTestUtils.sys.mjs"
);

const PAGE = "https://example.com/";
const OTHER_ORIGIN = "https://example.org";

function askFor(type, browsingContext) {
  const args = [type, OTHER_ORIGIN];
  return SpecialPowers.spawn(browsingContext, args, async (name, origin) => {
    let types = Cc["@mozilla.org/array;1"].createInstance(Ci.nsIMutableArray);
    types.appendElement({
      type: name,
      options: Cc["@mozilla.org/array;1"].createInstance(Ci.nsIArray),
      QueryInterface: ChromeUtils.generateQI(["nsIContentPermissionType"]),
    });
    let principal =
      Services.scriptSecurityManager.createContentPrincipalFromOrigin(origin);
    return new Promise(resolve => {
      content.windowUtils.askPermission({
        QueryInterface: ChromeUtils.generateQI(["nsIContentPermissionRequest"]),
        types,
        principal,
        topLevelPrincipal: principal,
        window: content,
        allow: () => resolve("allowed"),
        cancel: () => resolve("canceled"),
      });
    });
  });
}

add_task(async function test_forged_principals() {
  PermissionTestUtils.add(OTHER_ORIGIN, "geo", Services.perms.ALLOW_ACTION);
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    let shown = BrowserTestUtils.waitForEvent(
      PopupNotifications.panel,
      "popupshown"
    );
    let answer = askFor("geolocation", browser);
    is(
      await Promise.race([shown.then(() => "prompted"), answer]),
      "prompted",
      "The other site's permission doesn't count"
    );
    let notification = PopupNotifications.getNotification(
      "geolocation",
      browser
    );
    is(
      notification.options.name,
      "example.com",
      "The prompt names the site that asks"
    );
    await clickSecondaryAction();
    is(await answer, "canceled", "The user's answer counts");
  });
  PermissionTestUtils.remove(OTHER_ORIGIN, "geo");
});

add_task(async function test_frame_without_delegation() {
  const { ALLOW_ACTION } = Services.perms;
  PermissionTestUtils.add(PAGE, "geo", ALLOW_ACTION);
  PermissionTestUtils.add(OTHER_ORIGIN, "desktop-notification", ALLOW_ACTION);
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    for (let [allow, expected] of [
      ["", "canceled"],
      ["geolocation", "allowed"],
    ]) {
      let frame = await SpecialPowers.spawn(
        browser,
        [allow, OTHER_ORIGIN],
        async (allowAttribute, origin) => {
          let iframe = content.document.createElement("iframe");
          iframe.allow = allowAttribute;
          iframe.src = origin;
          let loaded = ContentTaskUtils.waitForEvent(iframe, "load");
          content.document.body.append(iframe);
          await loaded;
          return iframe.browsingContext;
        }
      );
      if (!SpecialPowers.useRemoteSubframes) {
        continue;
      }
      is(
        await askFor("geolocation", frame),
        expected,
        `A request of a frame with allow="${allow}" is ${expected}`
      );
      is(
        await askFor("desktop-notification", frame),
        "canceled",
        "Frames of other sites can't ask for notifications"
      );
    }
  });
  PermissionTestUtils.remove(PAGE, "geo");
  PermissionTestUtils.remove(OTHER_ORIGIN, "desktop-notification");
});
