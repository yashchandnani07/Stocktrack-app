/*
 * StockTrack app-shell service worker (Phase 4 speed).
 *
 * Owns ONLY the static shell: HTML, /_next/static assets, manifest,
 * icon. It NEVER caches /api/* responses — authenticated data caching
 * is the client store's snapshot cache (src/lib/store.tsx), with its
 * per-user namespacing and logout/401 clearing. Keeping data out of
 * the SW means logout can never leave API data behind in Cache Storage.
 *
 * Phase 3 (offline) integration point: extend this worker for any
 * offline behaviour; do not register a second one.
 */
const CACHE = "stocktrack-shell-v1";
const PRECACHE = ["/", "/manifest.json", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Authenticated API: network only, never cached.
  if (url.pathname.startsWith("/api/")) return;

  // Hashed build assets are immutable: cache-first.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return res;
          })
      )
    );
    return;
  }

  // Navigations: network-first (fresh shell after deploys), falling
  // back to the cached shell when offline/slow network fails. The
  // HTML is a data-free shell; data comes from the store snapshot.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          return (await cache.match(request)) || cache.match("/");
        })
    );
    return;
  }

  // Other same-origin GETs (icon, manifest): stale-while-revalidate.
  event.respondWith(
    caches.match(request).then((hit) => {
      const network = fetch(request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || network;
    })
  );
});
