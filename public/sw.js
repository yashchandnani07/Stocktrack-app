/* StockTrack service worker — offline write-queue (Phase 3, Option A).
 *
 * Hand-rolled, versioned caches:
 *   shell  precached app routes + manifest/icon
 *   static runtime cache for /_next/static/* (hashed, cache-first)
 * Navigations are network-first with cache fallback, so the app opens
 * offline after a first visit. API requests are NEVER cached (bootstrap
 * data lives in IndexedDB, permission-filtered per user; POSTs always go
 * to the network). Bump CACHE_VERSION on deploy changes that must drop
 * old shells; the page shows "Update available — tap to reload" and only
 * then posts SKIP_WAITING, so a swap never happens mid-entry. The outbox
 * lives in IndexedDB and is untouched by cache updates.
 */
const CACHE_VERSION = "v2";
const SHELL_CACHE = `stocktrack-shell-${CACHE_VERSION}`;
const STATIC_CACHE = `stocktrack-static-${CACHE_VERSION}`;
const SHELL_URLS = [
  "/",
  "/entry",
  "/entry/new",
  "/items",
  "/party",
  "/settings",
  "/reports",
  "/activities",
  "/manifest.json",
  "/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => {
        /* A route failing to precache must not block install; runtime
           caching will fill the shell on first online visits. */
      })
  );
  // No skipWaiting here: updates wait for the user's tap (see message
  // handler). First install activates immediately (no prior controller).
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (k) =>
              k.startsWith("stocktrack-") &&
              k !== SHELL_CACHE &&
              k !== STATIC_CACHE
          )
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // API: network only, never cached. Offline failures surface to the app,
  // which queues stock in/out entries in IndexedDB instead.
  if (url.pathname.startsWith("/api/")) return;
  if (req.method !== "GET") return;

  // Hashed build assets: cache-first.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  // Next.js RSC payloads (client-side navigation): network-first, cache
  // fallback so in-app navigation keeps working offline instead of
  // falling back to full-page reloads.
  if (url.searchParams.has("_rsc")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        try {
          const res = await fetch(req);
          if (res.ok) cache.put(req, res.clone());
          return res;
        } catch {
          const hit =
            (await cache.match(req)) ||
            (await cache.match(url.pathname + "?_rsc", {
              ignoreSearch: true,
            }));
          if (hit) return hit;
          throw new Error("offline");
        }
      })()
    );
    return;
  }

  // Navigations: network-first, fall back to the cached shell offline.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          // Network-first, but do not hang on a dead connection when a
          // cached shell exists.
          const res = await Promise.race([
            fetch(req),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error("slow network")), 3000)
            ),
          ]);
          if (res.ok) {
            const cache = await caches.open(SHELL_CACHE);
            cache.put(req, res.clone());
          }
          return res;
        } catch {
          const cache = await caches.open(SHELL_CACHE);
          return (
            (await cache.match(req)) ||
            (await cache.match(url.pathname)) ||
            (await cache.match("/")) ||
            Response.error()
          );
        }
      })()
    );
    return;
  }

  // Other same-origin GETs (manifest, icon): stale-while-revalidate.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => hit);
      return hit || network;
    })
  );
});

/* ------------------------------------------------------------------ */
/* Background Sync (Chromium enhancement): flush the outbox even if    */
/* the app was closed. Only the currently signed-in user's records are */
/* submitted (identity checked via /api/auth/me, cookie included);     */
/* other users' queued entries on this phone are left untouched.      */
/* Foreground triggers in the app cover browsers without this API.     */
/* ------------------------------------------------------------------ */

function idbAll(db, storeName, indexName, key) {
  return new Promise((resolve) => {
    try {
      const store = db
        .transaction(storeName, "readonly")
        .objectStore(storeName);
      const req = indexName
        ? store.index(indexName).getAll(key)
        : store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function idbWrite(db, storeName, op, value) {
  return new Promise((resolve) => {
    try {
      const store = db
        .transaction(storeName, "readwrite")
        .objectStore(storeName);
      const req = op === "delete" ? store.delete(value) : store.put(value);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function flushOutbox() {
  const meRes = await fetch("/api/auth/me", { credentials: "same-origin" });
  if (!meRes.ok) return; // signed out: queue stays for its owner
  const me = await meRes.json().catch(() => null);
  const userId = me && me.user && me.user.id;
  if (!userId) return;

  const db = await new Promise((resolve) => {
    const req = indexedDB.open("stocktrack-offline", 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  if (!db) return;

  const rows = (await idbAll(db, "outbox", "userId", userId))
    .filter((r) => r.status === "pending")
    .sort((a, b) =>
      String(a.recordedAt).localeCompare(String(b.recordedAt))
    );

  for (const record of rows) {
    let res;
    try {
      res = await fetch("/api/entries", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        // Pure inventory: Stock In/Out only, lines are itemId + qty
        // (strip any legacy rate/price fields from older app versions).
        body: JSON.stringify({
          businessId: record.payload.businessId,
          type:
            record.payload.type === "purchase" ||
            record.payload.type === "store_in"
              ? "store_in"
              : "store_out",
          partyId: record.payload.partyId ?? null,
          lines: (record.payload.lines || []).map((l) => ({
            itemId: l.itemId,
            qty: l.qty,
          })),
          date: record.payload.date,
          ...(record.payload.note ? { note: record.payload.note } : {}),
          clientId: record.clientId,
        }),
      });
    } catch {
      return; // still offline: Background Sync will retry
    }
    // Re-read before writing: the page may have edited/discarded/synced
    // this record while the request was in flight. Never resurrect or
    // delete a changed record.
    const current = (await idbAll(db, "outbox", "userId", userId)).find(
      (r) => r.clientId === record.clientId
    );
    const unchanged =
      current &&
      JSON.stringify(current.payload) === JSON.stringify(record.payload);
    if (!unchanged) continue;
    if (res.ok) {
      await idbWrite(db, "outbox", "delete", record.clientId);
    } else if (
      res.status === 409 ||
      res.status === 403 ||
      res.status === 400
    ) {
      const body = await res.json().catch(() => null);
      record.status = "failed";
      record.reason =
        (body && body.error) || "This entry could not be synced.";
      record.code = body && body.code;
      await idbWrite(db, "outbox", "put", record);
      // Continue with the rest of the queue.
    } else {
      return; // 5xx/401: retry later, keep order
    }
  }

  const clients = await self.clients.matchAll({ type: "window" });
  clients.forEach((c) => c.postMessage({ type: "OUTBOX_SYNCED" }));
}

self.addEventListener("sync", (event) => {
  if (event.tag === "stocktrack-sync") {
    event.waitUntil(flushOutbox());
  }
});
