// Offline cache for the SquachBruce phone page (GitHub Pages hosting).
// HTML is network-first so a new deploy is never masked by a stale
// cached page; cache is only the offline fallback. Static assets are
// cache-first. Old cache versions are deleted on activate.
const CACHE = "bruce-detector-v41";
const PRECACHE = ["./", "./index.html", "./app.js", "./commands.html", "./flash.html", "./flash.js", "./esptool-js.bundle.js", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/icon-maskable-512.png", "./icons/apple-touch-icon.png", "./icons/favicon-32.png"];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));
function isHtml(req, url) {
  return req.mode === "navigate" || req.destination === "document" ||
    url.pathname.endsWith("/") || url.pathname.endsWith(".html");
}
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Firmware is network-only, never cached: the 4 MB bin, and the
  // manifest too — a cached manifest keeps naming an old bin filename
  // that no longer exists on the server (firmware download 404).
  if (url.pathname.endsWith(".bin") || url.pathname.includes("/firmware/")) return;
  if (isHtml(req, url)) {
    e.respondWith(fetch(req).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true })));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(req, copy));
    return res;
  })));
});
