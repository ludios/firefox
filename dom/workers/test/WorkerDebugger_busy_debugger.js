"use strict";

const debuggee = new Debugger().addDebuggee(global);

addEventListener("message", event => {
  postMessage(debuggee.executeInGlobal(event.data).return);
});

postMessage("ready");
