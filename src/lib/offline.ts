"use client";

/**
 * Offline write-queue storage (Phase 3, Option A).
 *
 * IndexedDB database `stocktrack-offline`:
 *   bootstrap  key = user id -> { userId, body, savedAt, user }
 *              Last server bootstrap payload for that login. The payload is
 *              already permission-filtered server-side, so a staff cache can
 *              never contain inventory/money the staff session never saw.
 *   outbox     key = clientId -> OutboxRecord (index: userId)
 *              Queued stock in/out entries, namespaced per login: another
 *              user on the same phone cannot see or submit them. Records
 *              survive reload, logout/login and service-worker updates.
 *   meta       key = string -> { key, value }  (lastUserId, lastSyncAt)
 *
 * Tiny hand-rolled wrapper — no ORM. All functions no-op safely when
 * IndexedDB is unavailable (private mode etc.).
 */
import type { EntryLine, EntryType } from "./types";

export interface QueuedEntryPayload {
  businessId: string;
  type: EntryType;
  partyId: string | null;
  lines: EntryLine[];
  date: string; // device-recorded ISO time
  note?: string;
}

export interface OutboxRecord {
  clientId: string;
  userId: string;
  payload: QueuedEntryPayload;
  recordedAt: string; // ISO, when queued on this device (FIFO order)
  status: "pending" | "failed";
  /** Plain-words reason when status is "failed" (needs attention). */
  reason?: string;
  /** Machine-readable server code, e.g. "oversell" | "forbidden". */
  code?: string;
  attempts: number;
}

/**
 * Pure-inventory transform for queued payloads: only Stock In / Stock
 * Out survive (legacy queued purchase/sale map to their stock
 * direction), and lines carry itemId + qty only — any legacy rate/price
 * fields from an older app version are stripped before storage/sync.
 */
export function sanitizeQueuedPayload(
  payload: QueuedEntryPayload
): QueuedEntryPayload {
  const rawType = payload.type as string;
  const type: EntryType =
    rawType === "purchase" || rawType === "store_in"
      ? "store_in"
      : "store_out";
  return {
    businessId: payload.businessId,
    type,
    partyId: payload.partyId ?? null,
    lines: (payload.lines ?? []).map((l) => ({
      itemId: l.itemId,
      qty: l.qty,
    })),
    date: payload.date,
    ...(payload.note ? { note: payload.note } : {}),
  };
}

export interface CachedBootstrap {
  userId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  savedAt: string; // ISO
  user: {
    id: string;
    role: "owner" | "staff";
    staffId: string | null;
    displayName: string;
  };
}

const DB_NAME = "stocktrack-offline";
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("bootstrap"))
            db.createObjectStore("bootstrap", { keyPath: "userId" });
          if (!db.objectStoreNames.contains("outbox")) {
            const store = db.createObjectStore("outbox", {
              keyPath: "clientId",
            });
            store.createIndex("userId", "userId", { unique: false });
          }
          if (!db.objectStoreNames.contains("meta"))
            db.createObjectStore("meta", { keyPath: "key" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const request = run(
            db.transaction(storeName, mode).objectStore(storeName)
          );
          request.onsuccess = () => resolve(request.result ?? null);
          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      })
  );
}

/* ---------------- bootstrap cache ---------------- */

export async function saveBootstrapCache(
  cache: CachedBootstrap
): Promise<void> {
  await tx("bootstrap", "readwrite", (s) => s.put(cache));
  await setMeta("lastUserId", cache.userId);
  await setMeta("lastSyncAt", cache.savedAt);
}

export async function loadBootstrapCache(
  userId: string
): Promise<CachedBootstrap | null> {
  return tx<CachedBootstrap>("bootstrap", "readonly", (s) => s.get(userId));
}

/* ---------------- outbox ---------------- */

export async function enqueueEntry(record: OutboxRecord): Promise<void> {
  await tx("outbox", "readwrite", (s) =>
    s.put({ ...record, payload: sanitizeQueuedPayload(record.payload) })
  );
}

export async function updateOutboxRecord(
  record: OutboxRecord
): Promise<void> {
  await tx("outbox", "readwrite", (s) =>
    s.put({ ...record, payload: sanitizeQueuedPayload(record.payload) })
  );
}

export async function removeOutboxRecord(clientId: string): Promise<void> {
  await tx("outbox", "readwrite", (s) => s.delete(clientId));
}

/** This user's queued entries, oldest first (FIFO sync order). */
export async function listOutbox(userId: string): Promise<OutboxRecord[]> {
  const db = await openDb();
  if (!db) return [];
  const rows = await new Promise<OutboxRecord[]>((resolve) => {
    try {
      const req = db
        .transaction("outbox", "readonly")
        .objectStore("outbox")
        .index("userId")
        .getAll(userId);
      req.onsuccess = () => resolve((req.result as OutboxRecord[]) ?? []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
  return rows
    .map((r) => ({ ...r, payload: sanitizeQueuedPayload(r.payload) }))
    .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}

/* ---------------- meta ---------------- */

export async function setMeta(key: string, value: string): Promise<void> {
  await tx("meta", "readwrite", (s) => s.put({ key, value }));
}

export async function getMeta(key: string): Promise<string | null> {
  const row = await tx<{ key: string; value: string }>(
    "meta",
    "readonly",
    (s) => s.get(key)
  );
  return row?.value ?? null;
}

/* ---------------- background sync registration ---------------- */

/** Ask Chromium to wake the service worker when connectivity returns. */
export async function registerBackgroundSync(): Promise<void> {
  try {
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.ready;
    const sync = (
      reg as unknown as {
        sync?: { register: (tag: string) => Promise<void> };
      }
    ).sync;
    await sync?.register("stocktrack-sync");
  } catch {
    /* Background Sync is an enhancement only (Chromium); foreground
       triggers (launch / online / visibility) cover other browsers. */
  }
}

export function newClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto)
    return crypto.randomUUID();
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}
