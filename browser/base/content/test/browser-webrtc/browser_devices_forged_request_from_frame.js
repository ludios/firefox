/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */
"use strict";

// The process of a frame can send any request, so the parent process has to
// find out by itself what the pages around the frame let it do.

const FRAME_PATH =
  "/browser/browser/base/content/test/browser-webrtc/get_user_media.html";

async function forgeRequest(bc, { sharingScreen = false } = {}) {
  await SpecialPowers.spawn(bc, [sharingScreen], sharing => {
    let { innerWindowId } = content.windowGlobalChild;
    content.windowGlobalChild
      .getActor("WebRTC")
      .sendAsyncMessage("webrtc:Request", {
        callID: "forged",
        windowID: innerWindowId,
        secondOrigin: undefined,
        documentURI: content.document.documentURI,
        secure: true,
        isHandlingUserInput: true,
        sharingScreen: sharing,
        sharingAudio: false,
        audioInputDevices: [],
        videoInputDevices: [
          {
            name: "Forged",
            deviceIndex: 0,
            rawId: "forged",
            id: "forged",
            mediaSource: sharing ? "screen" : "camera",
          },
        ],
        audioOutputDevices: [],
      });
  });
}

function promiseAnswer(bc) {
  let actor = bc.currentWindowGlobal.getActor("WebRTC");
  return new Promise(resolve => {
    actor.sendAsyncMessage = name => {
      delete actor.sendAsyncMessage;
      resolve(name);
    };
  });
}

add_task(async function test_forged_requests() {
  await SpecialPowers.pushPrefEnv({
    set: [
      [PREF_PERMISSION_FAKE, true],
      [PREF_FAKE_STREAMS, true],
      ["media.getdisplaymedia.previews.enabled", false],
    ],
  });

  let browser = await openNewTestTab("get_user_media_in_xorigin_frame.html");
  let principal = browser.contentPrincipal;
  clearDevicePermissionsAtEnd(principal);
  PermissionTestUtils.add(principal, "camera", Services.perms.ALLOW_ACTION);
  let hasOneShotPermission = (type = "MediaManagerVideo") =>
    PermissionTestUtils.testExactPermission(principal, type) ==
    Services.perms.ALLOW_ACTION;

  info("A frame without an allow attribute");
  let bc = await getBrowsingContextForFrame(browser, "frame3");
  for (let options of [{}, { sharingScreen: true }]) {
    let answer = promiseAnswer(bc);
    await forgeRequest(bc, options);
    is(await answer, "webrtc:Deny", "The request is denied");
    ok(!hasOneShotPermission(), "The camera can't be opened");
  }

  info("A frame that may use the camera");
  bc = await getBrowsingContextForFrame(browser, "frame2");
  let answer = promiseAnswer(bc);
  await forgeRequest(bc);
  is(await answer, "webrtc:Allow", "The stored permission is used");
  ok(hasOneShotPermission(), "The camera can be opened");

  info('A page that the user has to be told of, because of allow="camera *"');
  await promiseChangeLocationFrame(
    "frame4",
    "https://test2.example.com" + FRAME_PATH
  );
  bc = await getBrowsingContextForFrame(browser, "frame4");
  let shown = promisePopupNotificationShown("webRTC-shareDevices");
  await forgeRequest(bc);
  await shown;
  ok(!hasOneShotPermission(), "The camera can't be opened yet");
  let notification = PopupNotifications.getNotification("webRTC-shareDevices");
  is(notification.options.name, "example.com", "The page is named");
  is(notification.options.secondName, "test2.example.com", "So is the frame");
  answer = promiseAnswer(bc);
  await activateSecondaryAction(kActionDeny);
  is(await answer, "webrtc:Deny", "The user can deny the request");

  info("Sharing the screen");
  shown = promisePopupNotificationShown("webRTC-shareDevices");
  bc = browser.browsingContext;
  await forgeRequest(bc, { sharingScreen: true });
  await shown;
  let menulist = document.getElementById("webRTC-selectWindow-menulist");
  menulist.getItemAtIndex(menulist.itemCount - 1).doCommand();
  answer = promiseAnswer(bc);
  let { button } = PopupNotifications.panel.firstElementChild;
  await button.updateComplete;
  EventUtils.synthesizeMouseAtCenter(button, {});
  is(await answer, "webrtc:Allow", "The user can allow the request");
  ok(hasOneShotPermission("MediaManagerScreen"), "The screen can be captured");
  ok(!hasOneShotPermission(), "The camera can't be opened");

  let { expireTime } = PermissionTestUtils.getPermissionObject(
    principal,
    "MediaManagerScreen"
  );
  isfuzzy(expireTime, Date.now() + 60000, 60000, "Only for a short time");

  info("A request for the camera before the screen is captured");
  answer = promiseAnswer(bc);
  await forgeRequest(bc);
  is(await answer, "webrtc:Allow", "The stored permission is used");
  ok(
    hasOneShotPermission("MediaManagerScreen"),
    "The screen can still be captured"
  );

  BrowserTestUtils.removeTab(gBrowser.getTabForBrowser(browser));
});

add_task(async function test_explicit_allow_list_above_wildcard() {
  let makeUrl = (host, html) =>
    `https://${host}/document-builder.sjs?html=${encodeURIComponent(html)}`;
  let target = makeUrl("test2.example.com", "target");
  let first = makeUrl("example.org", `<script>location = "${target}"</script>`);
  let middle = makeUrl(
    "test1.example.com",
    `<iframe allow="camera *" src="${first}"></iframe>`
  );

  for (let [allow, isUnsafe] of [
    ["camera https://test1.example.com https://test2.example.com", false],
    ["camera *", true],
  ]) {
    let html = `<iframe allow="${allow}" src="${middle}"></iframe>`;
    await BrowserTestUtils.withNewTab(
      makeUrl("example.com", html),
      async ({ browsingContext }) => {
        let getFrame = () =>
          browsingContext.children[0]?.children[0]?.currentWindowGlobal;
        await TestUtils.waitForCondition(
          () => getFrame()?.documentURI?.spec == target,
          "Waiting for the inner frame"
        );
        ok(getFrame().isFeatureAllowed("camera"), "It may use the camera");
        is(
          getFrame().isFeatureUnsafeAllowedAll("camera"),
          isUnsafe,
          `The user has to be told of it: ${isUnsafe}`
        );
      }
    );
  }
});
