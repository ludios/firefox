"use strict";

self.addEventListener("notificationclick", event => {
  event.waitUntil(self.clients.openWindow(event.notification.data));
});
