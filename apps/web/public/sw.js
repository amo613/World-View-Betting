// The service worker for web push (spec 0019 AC-23): shows an alert the engine
// sent and opens its page when clicked.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : "God's Eye View" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "God's Eye View", {
      body: data.body || "",
      data: { url: data.url || "/" },
      tag: data.id || undefined,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) if ("focus" in c) return c.navigate(url).then(() => c.focus());
      return self.clients.openWindow(url);
    }),
  );
});
