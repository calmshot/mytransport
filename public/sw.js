/* MY Transport Live — lightweight offline service worker.
 *
 * Strategy:
 *  - Precache a minimal offline fallback page on install.
 *  - Navigations: network-first, falling back to the cached offline page when
 *    the device is offline (live transit data is useless when offline anyway,
 *    so we show a friendly "you're offline" page rather than a stale map).
 *  - Same-origin static assets (JS/CSS/fonts/icons): stale-while-revalidate so
 *    repeat visits load instantly and survive flaky connections.
 *  - API and cross-origin (map tiles) requests are never cached — they must be
 *    live, and stale realtime data would be misleading.
 */
const CACHE = "mytransit-v1";
const OFFLINE_URL = "/offline";
const PRECACHE = [OFFLINE_URL, "/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Navigations: network-first with an offline fallback.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches.match(OFFLINE_URL).then((r) => r || Response.error()),
      ),
    );
    return;
  }

  // Never cache API responses or cross-origin requests (e.g. map tiles).
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // Static assets: stale-while-revalidate.
  if (/\.(?:js|css|woff2?|png|svg|ico|json|webmanifest)$/.test(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((res) => {
            if (res && res.status === 200) cache.put(request, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || network;
      }),
    );
  }
});
