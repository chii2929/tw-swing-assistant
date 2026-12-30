// Offline shell. Network first, so a new release shows at once; the cache only answers when offline.
// The older app at the site root shares this origin's caches: only ever delete our own ("nexus-app-").
const CACHE = "nexus-app-v10";
const SHELL = ["./", "index.html", "style.css", "app.js", "network.js", "charts.js", "net3d.js", "orbit.js", "three.js", "manifest.webmanifest", "icon.svg", "icon-180.png",
  "fonts/latin-400.woff2", "fonts/latin-600.woff2", "fonts/tc-400.woff2", "fonts/tc-600.woff2"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => e.waitUntil(caches.keys()
  .then((ks) => Promise.all(ks.filter((k) => k.startsWith("nexus-app-") && k !== CACHE && k !== "nexus-app-data").map((k) => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.includes("/data/")) return;
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});
