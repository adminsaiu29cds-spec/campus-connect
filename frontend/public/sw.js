// Campus Connect on a phone. No pages, marks or attendance are kept here: they always come from the server.
const KEEP = "campus-1";
self.addEventListener("install", (e) => e.waitUntil(caches.open(KEEP).then((c) => c.addAll(["/offline.html", "/icons/icon-192.png"])).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== KEEP).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  if (e.request.mode === "navigate") e.respondWith(fetch(e.request).catch(() => caches.match("/offline.html")));
  else if (new URL(e.request.url).pathname === "/icons/icon-192.png") e.respondWith(fetch(e.request).catch(() => caches.match("/icons/icon-192.png")));
});
self.addEventListener("push", (e) => {
  let n = {}; try { n = e.data.json(); } catch {}
  e.waitUntil(Promise.all([
    self.registration.showNotification(n.title || "Campus Connect", { body: n.body || "", icon: "/icons/icon-192.png", badge: "/icons/badge-96.png", tag: n.tag, data: { link: n.link || "/" } }),
    self.clients.matchAll({ type: "window" }).then((all) => all.forEach((c) => c.postMessage("refresh"))),
  ]));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close(); const to = new URL(e.notification.data?.link || "/", self.location.origin); if (to.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (all) => { const c = all[0]; if (c) { await c.focus(); try { return await c.navigate(to.href); } catch {} } return self.clients.openWindow(to.href); }));
});
