/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

/* global importScripts, onconnect:writable */

function request({ data: { type, url } }) {
  switch (type) {
    case "XMLHttpRequest": {
      let xhr = new XMLHttpRequest();
      xhr.open("GET", url);
      xhr.send();
      break;
    }
    case "WebSocket":
      new WebSocket(url);
      break;
    case "importScripts":
      try {
        importScripts(url);
      } catch {}
      break;
  }
}

onmessage = request;
onconnect = event => {
  event.ports[0].onmessage = request;
};
