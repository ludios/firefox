/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const PAGE = "https://example.org/browser/dom/ipc/tests/file_dummy.html";
const BAD_CERT_URL = "https://expired.example.com/";
const SEC_ERROR_EXPIRED_CERTIFICATE = 0x805a1ff5;

function isErrorPage(bc) {
  const global = bc.currentWindowGlobal;
  return global?.documentURI.spec.startsWith("about:certerror?");
}

add_task(async function test_channel_of_failed_frame() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    await SpecialPowers.spawn(browser, [BAD_CERT_URL], url => {
      const frame = content.document.createElement("iframe");
      frame.src = url;
      content.document.body.append(frame);
    });
    const [frameBC] = browser.browsingContext.children;
    await TestUtils.waitForCondition(() => isErrorPage(frameBC), "error page");
    is(
      frameBC.currentWindowGlobal.failedChannel?.URI.spec,
      BAD_CERT_URL,
      "The parent knows the failed channel of an error page"
    );
  });
});

add_task(async function test_channel_of_failed_object() {
  await BrowserTestUtils.withNewTab(PAGE, async browser => {
    await SpecialPowers.spawn(
      browser,
      [BAD_CERT_URL, SEC_ERROR_EXPIRED_CERTIFICATE],
      async (url, error) => {
        const frame = content.document.createElement("iframe");
        content.document.body.append(frame);

        const webProgress = docShell
          .QueryInterface(Ci.nsIInterfaceRequestor)
          .getInterface(Ci.nsIWebProgress);
        let listener;
        const channel = await new Promise(resolve => {
          listener = {
            QueryInterface: ChromeUtils.generateQI([
              "nsIWebProgressListener",
              "nsISupportsWeakReference",
            ]),
            onStateChange(_webProgress, request, flags, status) {
              if (
                flags & Ci.nsIWebProgressListener.STATE_STOP &&
                !Components.isSuccessCode(status) &&
                status != Cr.NS_BINDING_REDIRECTED &&
                request instanceof Ci.nsIChannel &&
                request.URI.spec == url
              ) {
                resolve(request);
              }
            },
          };
          webProgress.addProgressListener(
            listener,
            Ci.nsIWebProgress.NOTIFY_STATE_ALL
          );
          const object = content.document.createElement("object");
          object.data = url;
          content.document.body.append(object);
        });
        webProgress.removeProgressListener(listener);

        // A compromised process could do this.
        frame.contentWindow.docShell.displayLoadError(
          error,
          channel.URI,
          null,
          channel
        );
      }
    );

    const [frameBC] = browser.browsingContext.children;
    await TestUtils.waitForCondition(() => isErrorPage(frameBC), "error page");
    await SpecialPowers.spawn(frameBC, [BAD_CERT_URL], url => {
      is(docShell.failedChannel?.URI.spec, url, "The child has the channel");
    });
    is(
      frameBC.currentWindowGlobal.failedChannel,
      null,
      "The parent doesn't take the channel of a failed object for a frame's"
    );
  });
});
