// Offline cache for the Trading Tax Calculator. Version changes whenever any file changes, so updates arrive
// the next time the app is opened online.
const CACHE = "ttc-0a25a5d7923e";
const FILES = ["./", "index.html", "manifest.webmanifest", "app/tax_data.js", "app/ca_data.js", "app/ca.js", "app/states_data.js", "app/states.js", "app/ledger.js", "app/engine.js", "app/ui.js", "icons/icon-144.png", "icons/icon-16.png", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-256.png", "icons/icon-32.png", "icons/icon-48.png", "icons/icon-512.png", "icons/icon-72.png", "icons/icon-96.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  // "no-cache": always check with the server (a tiny not-modified reply when nothing changed), never reuse a stale copy
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("index.html"))));
});
