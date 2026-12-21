// Offline cache for the SquachBruce phone page (GitHub Pages hosting).
const CACHE = "bruce-detector-v17";
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(["./", "./index.html", "./commands.html", "./flash.html", "./esptool-js.bundle.js", "./manifest.webmanifest"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
