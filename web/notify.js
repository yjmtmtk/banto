/* Shows notices in browsers that need a script for it. Safari shows them by itself. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("push", (e) => {
  const { notification: n } = e.data.json();
  e.waitUntil(self.registration.showNotification(n.title, { body: n.body, tag: n.tag, data: n.navigate }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  if (e.notification.data) e.waitUntil(self.clients.openWindow(e.notification.data));
});
