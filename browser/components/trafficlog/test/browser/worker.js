/* Any copyright is dedicated to the Public Domain.
   http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

onmessage = async ({ data: { url, socketUrl } }) => {
  await (await fetch(url)).text();
  let socket = new WebSocket(socketUrl);
  socket.onopen = () => socket.send("from a worker");
  socket.onmessage = () => socket.close();
  socket.onclose = () => postMessage("done");
};
