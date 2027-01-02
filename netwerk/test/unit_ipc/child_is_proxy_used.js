"use strict";

/* global NetUtil, ChannelListener, CL_ALLOW_UNKNOWN_CL */

add_task(async function check_proxy() {
  do_send_remote_message("start-test");
  let URL = await do_await_remote_message("start-test-done");
  const { PROXY_TYPE_HTTP, PROXY_TYPE_UNKNOWN } = Ci.nsIHttpChannelInternal;

  await check(URL, 0, false, PROXY_TYPE_HTTP);
  await check(URL, 0, true, PROXY_TYPE_HTTP);
  await check(
    URL,
    Ci.nsICachingChannel.LOAD_ONLY_FROM_CACHE,
    true,
    PROXY_TYPE_UNKNOWN
  );
});

async function check(uri, loadFlags, expectCached, proxyType) {
  let chan = NetUtil.newChannel({
    uri,
    loadUsingSystemPrincipal: true,
  }).QueryInterface(Ci.nsIHttpChannel);
  chan.loadFlags |= loadFlags;

  let { req, buff, fromCache } = await channelOpenPromise(
    chan,
    CL_ALLOW_UNKNOWN_CL
  );
  equal(buff, "content");
  equal(fromCache, expectCached);
  let { isProxyUsed, proxyType: actualType } = req.QueryInterface(
    Ci.nsIHttpChannelInternal
  );
  equal(isProxyUsed, true);
  equal(actualType, proxyType);
}

function channelOpenPromise(chan, flags) {
  return new Promise(resolve => {
    chan.asyncOpen(
      new ChannelListener(
        (req, buff, _context, fromCache) => resolve({ req, buff, fromCache }),
        null,
        flags
      )
    );
  });
}
