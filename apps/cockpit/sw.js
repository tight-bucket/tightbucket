// Minimal service worker: app-shell cache for instant open on mobile. API calls always go to network.
const CACHE = "tb-cockpit-v3";
const SHELL = ["/admin/", "/admin/app.js", "/admin/styles.css", "/admin/manifest.webmanifest"];
// Install must not fail if one shell file is behind an Access redirect: cache what we can, individually.
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE)
  .then((c) => Promise.all(SHELL.map((u) => fetch(u, { redirect: "manual" }).then((r) => (r.ok && r.type === "basic" ? c.put(u, r) : null)).catch(() => null))))
  .then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.pathname.startsWith("/admin/api/") || e.request.method !== "GET") return;
  if (u.origin !== self.location.origin || !u.pathname.startsWith("/admin/")) return;
  e.respondWith(fetch(e.request).then((r) => {
    // Only cache real same-origin 200s: never an Access login redirect, an error page or an opaque response.
    if (r.ok && r.type === "basic") { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {})); }
    return r;
  }).catch(async () => (await caches.match(e.request)) || (e.request.mode === "navigate" ? caches.match("/admin/") : undefined) || Response.error()));
});
