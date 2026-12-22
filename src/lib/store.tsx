"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AppState,
  Category,
  Entry,
  EntryLine,
  EntryType,
  Item,
  Party,
  StaffMember,
} from "./types";
import { entryDirection } from "./types";
import type { ImportRow, ImportSummary } from "./csv";
import {
  enqueueEntry,
  getMeta,
  listOutbox,
  loadBootstrapCache,
  newClientId,
  registerBackgroundSync,
  removeOutboxRecord,
  saveBootstrapCache,
  updateOutboxRecord,
  type OutboxRecord,
} from "./offline";

export type { OutboxRecord };

export type Result<T = undefined> =
  | ({ ok: true } & (T extends undefined ? object : { value: T }))
  | { ok: false; error: string };

function ok<T>(value: T): Result<T> {
  return { ok: true, value } as Result<T>;
}
function fail(error: string): Result<never> {
  return { ok: false, error };
}

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

export interface Permissions {
  isOwner: boolean;
  /** Staff cannot view inventory: no stock quantities, values, reports. */
  canViewInventory: boolean;
  canDeleteItems: boolean;
  canEditEntries: boolean;
  canDeleteEntries: boolean;
  canManageStaff: boolean;
  /** Add/edit items, categories, parties. */
  canManageCatalog: boolean;
  /** Entry types this session may create. Staff: stock in/out only. */
  allowedEntryTypes: EntryType[];
  /** For staff: the only warehouse/business they may work in. */
  assignedBusinessId: string | null;
}

export function permissionsFor(state: AppState): Permissions {
  if (state.session.role === "owner") {
    return {
      isOwner: true,
      canViewInventory: true,
      canDeleteItems: true,
      canEditEntries: true,
      canDeleteEntries: true,
      canManageStaff: true,
      canManageCatalog: true,
      allowedEntryTypes: ["purchase", "store_in", "sale", "store_out"],
      assignedBusinessId: null,
    };
  }
  const me = state.staff.find((s) => s.id === state.session.staffId);
  return {
    isOwner: false,
    canViewInventory: false,
    canDeleteItems: false,
    canEditEntries: false,
    canDeleteEntries: false,
    canManageStaff: false,
    canManageCatalog: false,
    // No role assigned yet = no entry access until the owner assigns one.
    allowedEntryTypes:
      me?.role === "operator" ? ["store_in", "store_out"] : [],
    assignedBusinessId: me?.businessId ?? null,
  };
}

/* ------------------------------------------------------------------ */
/* Selectors (pure — also used by tests)                               */
/* ------------------------------------------------------------------ */

export function availableStock(
  state: AppState,
  itemId: string,
  excludeEntryId?: string
): number {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return 0;
  // Server-computed stock (owner bootstrap) is authoritative when present.
  if (!excludeEntryId && typeof item.availableStock === "number")
    return item.availableStock;
  let stock = item.openingStock;
  for (const e of state.entries) {
    if (e.id === excludeEntryId) continue;
    const dir = entryDirection(e.type);
    for (const line of e.lines) {
      if (line.itemId === itemId) stock += dir * line.qty;
    }
  }
  return Math.round(stock * 100) / 100;
}

/** Out of stock: no available stock (threshold or not). */
export function isOutOfStock(available: number): boolean {
  return available <= 0;
}

/** Low: at/below the owner's alert level, but not yet out. */
export function isLowStock(
  item: Pick<Item, "lowStockThreshold">,
  available: number
): boolean {
  return (
    item.lowStockThreshold !== null &&
    item.lowStockThreshold !== undefined &&
    available > 0 &&
    available <= item.lowStockThreshold
  );
}

export interface ItemStockSummary {
  opening: number;
  totalIn: number;
  totalOut: number;
  available: number;
}

export function itemStockSummary(
  state: AppState,
  itemId: string
): ItemStockSummary {
  const item = state.items.find((i) => i.id === itemId);
  const opening = item?.openingStock ?? 0;
  if (
    item &&
    typeof item.totalIn === "number" &&
    typeof item.totalOut === "number" &&
    typeof item.availableStock === "number"
  ) {
    return {
      opening,
      totalIn: item.totalIn,
      totalOut: item.totalOut,
      available: item.availableStock,
    };
  }
  let totalIn = 0;
  let totalOut = 0;
  for (const e of state.entries) {
    for (const line of e.lines) {
      if (line.itemId !== itemId) continue;
      if (entryDirection(e.type) === 1) totalIn += line.qty;
      else totalOut += line.qty;
    }
  }
  return {
    opening,
    totalIn,
    totalOut,
    available: Math.round((opening + totalIn - totalOut) * 100) / 100,
  };
}

export function entryTotal(entry: Entry): number {
  return entry.lines.reduce((sum, l) => sum + l.qty * l.rate, 0);
}

export function categoryItemCount(state: AppState, categoryId: string): number {
  return state.items.filter((i) => i.categoryId === categoryId).length;
}

export interface RangeSummary {
  totalSales: number;
  totalPurchase: number;
  totalProfit: number;
}

export function summaryForRange(
  state: AppState,
  businessId: string,
  from: Date,
  to: Date
): RangeSummary {
  let totalSales = 0;
  let totalPurchase = 0;
  let totalProfit = 0;
  for (const e of state.entries) {
    if (e.businessId !== businessId) continue;
    const d = new Date(e.date);
    if (d < from || d > to) continue;
    if (e.type === "sale") {
      totalSales += entryTotal(e);
      for (const line of e.lines) {
        const item = state.items.find((i) => i.id === line.itemId);
        const cost = item?.purchasePrice ?? 0;
        totalProfit += (line.rate - cost) * line.qty;
      }
    } else if (e.type === "purchase") {
      totalPurchase += entryTotal(e);
    }
  }
  return { totalSales, totalPurchase, totalProfit };
}

const NUMBER_PREFIX: Record<EntryType, string> = {
  purchase: "P",
  store_in: "IN",
  sale: "S",
  store_out: "OUT",
};

export function nextEntryNumber(
  state: AppState,
  businessId: string,
  type: EntryType
): string {
  const n = state.counters[`${businessId}:${type}`] ?? 1;
  return `${NUMBER_PREFIX[type]}${n}`;
}

/* ------------------------------------------------------------------ */
/* API plumbing                                                        */
/* ------------------------------------------------------------------ */

const NETWORK_ERROR =
  "Could not reach the server. Check your connection and try again.";

interface ApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

async function api(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<ApiResponse> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: "same-origin",
    cache: "no-store",
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function errorMessage(res: ApiResponse): string {
  if (res.body && typeof res.body.error === "string" && res.body.error)
    return res.body.error;
  return "Something went wrong. Please try again.";
}

export interface AuthUser {
  id: string;
  role: "owner" | "staff";
  staffId: string | null;
  displayName: string;
}

const EMPTY_STATE: AppState = {
  businesses: [],
  categories: [],
  items: [],
  parties: [],
  staff: [],
  entries: [],
  currentBusinessId: "",
  session: { role: "owner", staffId: null, authId: null, displayName: null },
  counters: {},
};

/**
 * Normalize a bootstrap payload into AppState. Staff payloads omit
 * prices/stock/phone fields on purpose — fill safe defaults so the UI
 * shape stays identical (staff UI never renders those fields).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeBootstrap(body: any, user: AuthUser | null): AppState {
  const businesses = Array.isArray(body?.businesses) ? body.businesses : [];
  const session = body?.session ?? {};
  return {
    businesses,
    categories: (body?.categories ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (c: any): Category => ({
        id: c.id,
        businessId: c.businessId,
        name: c.name ?? "",
      })
    ),
    items: (body?.items ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (i: any): Item => ({
        id: i.id,
        businessId: i.businessId,
        categoryId: i.categoryId ?? null,
        name: i.name ?? "",
        barcode: i.barcode ?? "",
        unit: i.unit ?? "Piece",
        openingStock: i.openingStock ?? 0,
        purchasePrice: i.purchasePrice ?? 0,
        salePrice: i.salePrice ?? 0,
        // Owner payloads only; staff payloads omit it (-> null here,
        // and staff UI never renders threshold/stock).
        lowStockThreshold: i.lowStockThreshold ?? null,
        createdAt: i.createdAt ?? "",
        availableStock: i.availableStock,
        totalIn: i.totalIn,
        totalOut: i.totalOut,
      })
    ),
    parties: (body?.parties ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (p: any): Party => ({
        id: p.id,
        // Staff payloads carry id+name only; they belong to the one
        // assigned business, which is also currentBusinessId.
        businessId: p.businessId ?? body?.currentBusinessId ?? "",
        name: p.name ?? "",
        phone: p.phone ?? "",
        type: p.type ?? "both",
      })
    ),
    staff: (body?.staff ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (s: any): StaffMember => ({
        id: s.id,
        name: s.name ?? "",
        phone: s.phone ?? "",
        role: s.role ?? null,
        businessId: s.businessId ?? null,
        addedOn: s.addedOn ?? "",
      })
    ),
    entries: (body?.entries ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (e: any): Entry => ({
        id: e.id,
        businessId: e.businessId,
        type: e.type,
        number: e.number ?? "",
        date: e.date ?? "",
        partyId: e.partyId ?? null,
        lines: (e.lines ?? []).map(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (l: any): EntryLine => ({
            itemId: l.itemId,
            qty: l.qty ?? 0,
            rate: l.rate ?? 0,
          })
        ),
        addedBy: e.addedBy ?? "",
        note: e.note ?? "",
      })
    ),
    currentBusinessId:
      body?.currentBusinessId ?? businesses[0]?.id ?? "",
    session: {
      role: session.role ?? user?.role ?? "owner",
      staffId: session.staffId ?? user?.staffId ?? null,
      authId: session.authId ?? user?.id ?? null,
      displayName: user?.displayName ?? null,
    },
    counters: body?.counters ?? {},
  };
}

/* ------------------------------------------------------------------ */
/* Store                                                               */
/* ------------------------------------------------------------------ */

export interface NewEntryInput {
  type: EntryType;
  partyId: string | null;
  lines: EntryLine[];
  date?: string;
  note?: string;
  /** Optional manual number override (owner editing the auto number). */
  number?: string;
}

export interface Actions {
  setBusiness: (businessId: string) => Result;
  login: (id: string, password: string) => Promise<Result>;
  logout: () => Promise<void>;
  addCategory: (name: string) => Promise<Result<Category>>;
  renameCategory: (id: string, name: string) => Promise<Result>;
  deleteCategory: (id: string) => Promise<Result>;
  addItem: (
    input: Omit<Item, "id" | "businessId" | "createdAt">
  ) => Promise<Result<Item>>;
  updateItem: (id: string, patch: Partial<Item>) => Promise<Result>;
  deleteItem: (id: string) => Promise<Result>;
  importItems: (
    rows: ImportRow[],
    duplicateMode: "update" | "skip"
  ) => Promise<Result<ImportSummary>>;
  addParty: (input: Omit<Party, "id" | "businessId">) => Promise<Result<Party>>;
  updateParty: (id: string, patch: Partial<Party>) => Promise<Result>;
  deleteParty: (id: string) => Promise<Result>;
  addStaff: (input: { name: string; phone: string }) => Promise<Result<StaffMember>>;
  updateStaff: (id: string, patch: Partial<StaffMember>) => Promise<Result>;
  removeStaff: (id: string) => Promise<Result>;
  addEntry: (input: NewEntryInput) => Promise<Result<Entry>>;
  updateEntry: (
    id: string,
    patch: Partial<Pick<Entry, "partyId" | "lines" | "date" | "note" | "type">>
  ) => Promise<Result<Entry>>;
  deleteEntry: (id: string) => Promise<Result>;
  /** Remove a queued (unsynced) entry from this phone. */
  discardQueuedEntry: (clientId: string) => Promise<void>;
  /** Edit quantities of a needs-attention entry and retry syncing it. */
  updateQueuedEntryQty: (
    clientId: string,
    lines: EntryLine[]
  ) => Promise<void>;
}

interface StoreContextValue {
  state: AppState;
  actions: Actions;
  permissions: Permissions;
  currentBusiness: AppState["businesses"][number];
  currentStaff: StaffMember | null;
  /** True once the first auth/bootstrap load has settled. */
  hydrated: boolean;
  /** Set when the API could not be reached during load. */
  loadError: string | null;
  retryLoad: () => void;
  /* --- Offline write-queue (Phase 3 Option A) --- */
  online: boolean;
  /** True when showing the cached bootstrap (could not reach server). */
  usingCache: boolean;
  /** ISO time of last successful bootstrap sync, if known. */
  lastSyncAt: string | null;
  /** This login's queued entries on this phone (pending + failed). */
  outbox: OutboxRecord[];
  syncing: boolean;
  syncNow: () => void;
  toast: string | null;
  dismissToast: () => void;
}

const StoreContext = createContext<StoreContextValue | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [serverPermissions, setServerPermissions] =
    useState<Permissions | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const userRef = useRef<AuthUser | null>(null);
  const [online, setOnline] = useState(true);
  const [usingCache, setUsingCache] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<OutboxRecord[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const syncingRef = useRef(false);
  const syncAgainRef = useRef(false);
  const backoffRef = useRef(0);
  const backoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    // Survive an offline navigation reload so the save confirmation
    // ("Saved on this phone…") is not lost.
    try {
      sessionStorage.setItem(
        "st-toast",
        JSON.stringify({ message, at: Date.now() })
      );
    } catch {
      /* storage unavailable: in-memory toast only */
    }
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      try {
        sessionStorage.removeItem("st-toast");
      } catch {
        /* ignore */
      }
    }, 6000);
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("st-toast");
      if (!raw) return;
      sessionStorage.removeItem("st-toast");
      const { message, at } = JSON.parse(raw) as {
        message: string;
        at: number;
      };
      if (Date.now() - at < 15000) showToast(message);
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /** Owner's locally selected business, preserved across refetches. */
  const selectedBusinessRef = useRef<string | null>(null);

  const applyBootstrap = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (body: any): AppState => {
      const next = normalizeBootstrap(body, userRef.current);
      // Keep the owner's GD/Glow selection across refetches; staff are
      // locked server-side to their assigned warehouse.
      if (
        next.session.role === "owner" &&
        selectedBusinessRef.current &&
        next.businesses.some((b) => b.id === selectedBusinessRef.current)
      ) {
        next.currentBusinessId = selectedBusinessRef.current;
      }
      if (body?.permissions) setServerPermissions(body.permissions);
      setState(next);
      return next;
    },
    []
  );

  /** Fetch bootstrap. Returns the fresh state, or null on failure. */
  const refetch = useCallback(async (): Promise<AppState | null> => {
    try {
      const res = await api("/api/bootstrap");
      if (res.status === 401) {
        userRef.current = null;
        selectedBusinessRef.current = null;
        setServerPermissions(null);
        setOutbox([]);
        setUsingCache(false);
        setState(EMPTY_STATE);
        return null;
      }
      if (res.status < 200 || res.status >= 300) return null;
      const fresh = applyBootstrap(res.body);
      setUsingCache(false);
      const savedAt = new Date().toISOString();
      setLastSyncAt(savedAt);
      // Cache the permission-filtered payload for offline opening. Staff
      // payloads contain no inventory/money, so nothing extra can leak.
      if (userRef.current) {
        void saveBootstrapCache({
          userId: userRef.current.id,
          body: res.body,
          savedAt,
          user: userRef.current,
        });
      }
      return fresh;
    } catch {
      return null;
    }
  }, [applyBootstrap]);


  /* ---------------- Offline write-queue engine ---------------- */

  const refreshOutbox = useCallback(async (): Promise<OutboxRecord[]> => {
    const user = userRef.current;
    if (!user) {
      setOutbox([]);
      return [];
    }
    const rows = await listOutbox(user.id);
    setOutbox(rows);
    return rows;
  }, []);

  /**
   * Flush this login's pending queue FIFO. 409/403/400 -> needs-attention
   * (kept on device with plain reason), continue with the rest.
   * Network/5xx/401 -> stop, keep order, retry with backoff.
   */
  const flushQueue = useCallback(async (): Promise<void> => {
    if (syncingRef.current) {
      syncAgainRef.current = true;
      return;
    }
    const user = userRef.current;
    if (!user || (typeof navigator !== "undefined" && !navigator.onLine))
      return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      let rows = await refreshOutbox();
      let changed = false;
      for (const record of rows.filter((r) => r.status === "pending")) {
        if (userRef.current?.id !== user.id) break; // user switched mid-sync
        let res: ApiResponse;
        try {
          res = await api("/api/entries", {
            method: "POST",
            body: { ...record.payload, clientId: record.clientId },
          });
        } catch {
          scheduleBackoff();
          break;
        }
        // Re-read before writing: Background Sync (SW) or an edit may
        // have changed this record while the request was in flight.
        const current = (await listOutbox(user.id)).find(
          (r) => r.clientId === record.clientId
        );
        const unchanged =
          current &&
          JSON.stringify(current.payload) === JSON.stringify(record.payload);
        if (!unchanged) {
          changed = true;
          continue;
        }
        if (res.status >= 200 && res.status < 300) {
          await removeOutboxRecord(record.clientId);
          changed = true;
          backoffRef.current = 0;
        } else if (
          res.status === 409 ||
          res.status === 403 ||
          res.status === 400
        ) {
          await updateOutboxRecord({
            ...record,
            status: "failed",
            reason: errorMessage(res),
            code:
              typeof res.body?.code === "string" ? res.body.code : undefined,
            attempts: record.attempts + 1,
          });
          changed = true;
        } else {
          // 401 (session expired) or 5xx: keep queued, retry later.
          scheduleBackoff();
          break;
        }
      }
      rows = await refreshOutbox();
      if (changed) await refetch();
      if (rows.some((r) => r.status === "pending"))
        void registerBackgroundSync();
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      if (syncAgainRef.current) {
        syncAgainRef.current = false;
        void flushQueue();
      }
    }

    function scheduleBackoff() {
      backoffRef.current = Math.min(backoffRef.current + 1, 6);
      const delay = Math.min(60000, 2000 * 2 ** backoffRef.current);
      if (backoffTimerRef.current) clearTimeout(backoffTimerRef.current);
      backoffTimerRef.current = setTimeout(() => void flushQueue(), delay);
    }
  }, [refetch, refreshOutbox]);

  const syncNow = useCallback(() => {
    backoffRef.current = 0;
    void flushQueue();
  }, [flushQueue]);

  /** Restore cached bootstrap for a user when the server is unreachable. */
  const restoreFromCache = useCallback(
    async (userId: string | null): Promise<boolean> => {
      const id = userId ?? (await getMeta("lastUserId"));
      if (!id) return false;
      const cached = await loadBootstrapCache(id);
      if (!cached) return false;
      userRef.current = cached.user;
      applyBootstrap(cached.body);
      setUsingCache(true);
      setLastSyncAt(cached.savedAt);
      await refreshOutbox();
      return true;
    },
    [applyBootstrap, refreshOutbox]
  );

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const me = await api("/api/auth/me");
      if (me.status === 401) {
        userRef.current = null;
        setOutbox([]);
        setState(EMPTY_STATE);
        setHydrated(true);
        return;
      }
      if (me.status < 200 || me.status >= 300 || !me.body?.user) {
        if (await restoreFromCache(null)) {
          setHydrated(true);
          return;
        }
        setLoadError(NETWORK_ERROR);
        setHydrated(true);
        return;
      }
      userRef.current = me.body.user as AuthUser;
      const fresh = await refetch();
      if (!fresh) {
        // Session may have expired between calls -> login screen.
        if (!userRef.current) {
          setHydrated(true);
          return;
        }
        // Server unreachable: open with last-synced data if we have it.
        if (await restoreFromCache(userRef.current.id)) {
          setHydrated(true);
          return;
        }
        setLoadError(NETWORK_ERROR);
      } else {
        await refreshOutbox();
        void flushQueue(); // launch trigger
      }
      setHydrated(true);
    } catch {
      // Offline launch: cached identity + data, queue intact.
      if (await restoreFromCache(null)) {
        setHydrated(true);
        return;
      }
      setLoadError(NETWORK_ERROR);
      setHydrated(true);
    }
  }, [refetch, restoreFromCache, refreshOutbox, flushQueue]);

  useEffect(() => {
    void load();
  }, [load]);

  // Sync triggers: online, back-to-foreground, Background Sync wake-up.
  useEffect(() => {
    setOnline(navigator.onLine);
    const onOnline = () => {
      setOnline(true);
      void (async () => {
        // If we opened from cache, pull fresh data before flushing.
        if (userRef.current) await refetch();
        await flushQueue();
      })();
    };
    const onOffline = () => setOnline(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void flushQueue();
    };
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === "OUTBOX_SYNCED") {
        void (async () => {
          await refreshOutbox();
          await refetch();
        })();
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    navigator.serviceWorker?.addEventListener("message", onSwMessage);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      navigator.serviceWorker?.removeEventListener("message", onSwMessage);
    };
  }, [flushQueue, refetch, refreshOutbox]);

  const retryLoad = useCallback(() => {
    setHydrated(false);
    void load();
  }, [load]);

  const actions = useMemo<Actions>(() => {
    const get = () => stateRef.current;

    /**
     * Run a mutation, then refetch bootstrap (correctness over optimism).
     * `pick` extracts the created/updated entity for callers that need it,
     * preferring the response body and falling back to the fresh state.
     */
    async function mutate<T>(
      path: string,
      method: string,
      body?: unknown,
      pick?: (
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        responseBody: any,
        fresh: AppState | null,
        before: AppState
      ) => T | undefined
    ): Promise<Result<T>> {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        return fail("Needs internet. Connect and try again.");
      }
      const before = get();
      let res: ApiResponse;
      try {
        res = await api(path, { method, body });
      } catch {
        return fail(NETWORK_ERROR);
      }
      if (res.status < 200 || res.status >= 300) {
        if (res.status === 401) await refetch(); // clears to login screen
        return fail(errorMessage(res));
      }
      const fresh = await refetch();
      if (pick) {
        const value = pick(res.body, fresh, before);
        if (value !== undefined) return ok(value);
      }
      return ok(undefined as T);
    }

    /** Find a newly created entity: response body first, then state diff. */
    function created<K extends "categories" | "items" | "parties" | "staff" | "entries">(
      key: K,
      singular: string
    ) {
      return (
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        responseBody: any,
        fresh: AppState | null,
        before: AppState
      ): AppState[K][number] | undefined => {
        const fromBody = responseBody?.[singular] ?? responseBody?.value;
        const fromBodyId =
          fromBody?.id ?? responseBody?.id ?? responseBody?.[`${singular}Id`];
        const list = fresh?.[key] ?? [];
        if (fromBodyId) {
          const found = list.find((e) => e.id === fromBodyId);
          if (found) return found;
          if (fromBody?.id) return fromBody;
        }
        const beforeIds = new Set(before[key].map((e) => e.id));
        return list.find((e) => !beforeIds.has(e.id));
      };
    }

    return {
      setBusiness(businessId) {
        const s = get();
        if (s.session.role !== "owner") {
          const me = s.staff.find((m) => m.id === s.session.staffId);
          if (me?.businessId !== businessId)
            return fail("Staff can only work in their assigned warehouse.");
          return ok(undefined);
        }
        selectedBusinessRef.current = businessId;
        setState((prev) => ({ ...prev, currentBusinessId: businessId }));
        return ok(undefined);
      },

      async login(id, password) {
        let res: ApiResponse;
        try {
          res = await api("/api/auth/login", {
            method: "POST",
            body: { id: id.trim(), password },
          });
        } catch {
          return fail(NETWORK_ERROR);
        }
        if (res.status < 200 || res.status >= 300)
          return fail(errorMessage(res));
        // Cookie is set; load identity + data.
        try {
          const me = await api("/api/auth/me");
          if (me.body?.user) userRef.current = me.body.user as AuthUser;
        } catch {
          /* bootstrap below will surface any real problem */
        }
        selectedBusinessRef.current = null;
        const fresh = await refetch();
        if (fresh) {
          await refreshOutbox();
          void flushQueue();
        }
        if (!fresh) {
          setLoadError(NETWORK_ERROR);
          setHydrated(true);
        } else {
          setLoadError(null);
          setHydrated(true);
        }
        return ok(undefined);
      },

      async logout() {
        try {
          await api("/api/auth/logout", { method: "POST" });
        } catch {
          /* clear locally regardless */
        }
        userRef.current = null;
        selectedBusinessRef.current = null;
        setServerPermissions(null);
        setOutbox([]);
        setUsingCache(false);
        setLoadError(null);
        setState(EMPTY_STATE);
        setHydrated(true);
      },

      addCategory(name) {
        const trimmed = name.trim();
        if (!trimmed) return Promise.resolve(fail("Enter a category name."));
        return mutate<Category>(
          "/api/categories",
          "POST",
          { businessId: get().currentBusinessId, name: trimmed },
          created("categories", "category")
        );
      },

      renameCategory(id, name) {
        const trimmed = name.trim();
        if (!trimmed) return Promise.resolve(fail("Enter a category name."));
        return mutate(`/api/categories/${id}`, "PATCH", { name: trimmed });
      },

      deleteCategory(id) {
        return mutate(`/api/categories/${id}`, "DELETE");
      },

      addItem(input) {
        if (!input.name.trim())
          return Promise.resolve(fail("Enter an item name."));
        const { availableStock: _a, totalIn: _i, totalOut: _o, ...rest } = input;
        return mutate<Item>(
          "/api/items",
          "POST",
          { ...rest, name: input.name.trim(), businessId: get().currentBusinessId },
          created("items", "item")
        );
      },

      updateItem(id, patch) {
        const {
          id: _id,
          businessId: _b,
          createdAt: _c,
          availableStock: _a,
          totalIn: _i,
          totalOut: _o,
          ...rest
        } = patch;
        return mutate(`/api/items/${id}`, "PATCH", rest);
      },

      deleteItem(id) {
        return mutate(`/api/items/${id}`, "DELETE");
      },

      importItems(rows, duplicateMode) {
        return mutate<ImportSummary>(
          "/api/items/import",
          "POST",
          { businessId: get().currentBusinessId, duplicateMode, rows },
          (responseBody) => responseBody as ImportSummary
        );
      },

      addParty(input) {
        if (!input.name.trim())
          return Promise.resolve(fail("Enter a party name."));
        return mutate<Party>(
          "/api/parties",
          "POST",
          { ...input, name: input.name.trim(), businessId: get().currentBusinessId },
          created("parties", "party")
        );
      },

      updateParty(id, patch) {
        const { id: _id, businessId: _b, ...rest } = patch;
        return mutate(`/api/parties/${id}`, "PATCH", rest);
      },

      deleteParty(id) {
        return mutate(`/api/parties/${id}`, "DELETE");
      },

      addStaff(input) {
        if (!input.name.trim())
          return Promise.resolve(fail("Enter the staff member's name."));
        return mutate<StaffMember>(
          "/api/staff",
          "POST",
          { name: input.name.trim(), phone: input.phone.trim() },
          created("staff", "staff")
        );
      },

      updateStaff(id, patch) {
        const { id: _id, addedOn: _a, ...rest } = patch;
        return mutate(`/api/staff/${id}`, "PATCH", rest);
      },

      removeStaff(id) {
        return mutate(`/api/staff/${id}`, "DELETE");
      },

      async addEntry(input) {
        const s = get();
        const businessId =
          s.session.role === "owner"
            ? s.currentBusinessId
            : s.staff.find((m) => m.id === s.session.staffId)?.businessId ??
              s.currentBusinessId;
        const clientId = newClientId();
        const payload = {
          businessId,
          type: input.type,
          partyId: input.partyId,
          lines: input.lines,
          date: input.date ?? new Date().toISOString(),
          ...(input.note ? { note: input.note } : {}),
        };
        // Only stock in/out queue offline (pure-inventory direction).
        // Entry creation is generic via POST /api/entries, so removing
        // other entry types later does not affect the queue.
        const queueable =
          input.type === "store_in" || input.type === "store_out";

        const queueOffline = async (): Promise<Result<Entry>> => {
          const user = userRef.current;
          if (!user) return fail(NETWORK_ERROR);
          const record: OutboxRecord = {
            clientId,
            userId: user.id,
            payload,
            recordedAt: new Date().toISOString(),
            status: "pending",
            attempts: 0,
          };
          await enqueueEntry(record);
          await refreshOutbox();
          void registerBackgroundSync();
          showToast("Saved on this phone — will sync when online");
          // No guessed number: server assigns it at sync.
          return ok({
            id: `pending:${clientId}`,
            businessId,
            type: input.type,
            number: "Pending",
            date: payload.date,
            partyId: input.partyId,
            lines: input.lines,
            addedBy:
              s.session.role === "owner"
                ? "Owner"
                : (s.staff.find((m) => m.id === s.session.staffId)?.name ??
                  user.displayName),
            note: input.note ?? "",
          });
        };

        if (typeof navigator !== "undefined" && !navigator.onLine) {
          if (!queueable)
            return fail("Needs internet. Connect and try again.");
          return queueOffline();
        }

        let res: ApiResponse;
        try {
          res = await api("/api/entries", {
            method: "POST",
            body: {
              ...payload,
              clientId,
              ...(input.number?.trim()
                ? { number: input.number.trim() }
                : {}),
            },
          });
        } catch {
          // Connection dropped mid-save: queue instead of losing the entry.
          // Same clientId, so if the server did receive it, sync dedupes.
          if (queueable) return queueOffline();
          return fail(NETWORK_ERROR);
        }
        if (res.status < 200 || res.status >= 300) {
          if (res.status === 401) await refetch();
          return fail(errorMessage(res));
        }
        const fresh = await refetch();
        const entry =
          fresh?.entries.find((e) => e.id === res.body?.entry?.id) ??
          (res.body?.entry as Entry | undefined);
        return ok(entry as Entry);
      },

      updateEntry(id, patch) {
        return mutate<Entry>(`/api/entries/${id}`, "PATCH", patch, (_b, fresh) =>
          fresh?.entries.find((e) => e.id === id)
        );
      },

      deleteEntry(id) {
        return mutate(`/api/entries/${id}`, "DELETE");
      },

      async discardQueuedEntry(clientId) {
        await removeOutboxRecord(clientId);
        await refreshOutbox();
      },

      async updateQueuedEntryQty(clientId, lines) {
        const rows = await refreshOutbox();
        const record = rows.find((r) => r.clientId === clientId);
        if (!record) return;
        await updateOutboxRecord({
          ...record,
          payload: { ...record.payload, lines },
          status: "pending",
          reason: undefined,
          code: undefined,
        });
        await refreshOutbox();
        void flushQueue();
      },
    };
  }, [refetch, refreshOutbox, flushQueue, showToast]);

  const value = useMemo<StoreContextValue>(() => {
    const currentBusiness =
      state.businesses.find((b) => b.id === state.currentBusinessId) ??
      state.businesses[0] ?? { id: "", name: "" };
    const currentStaff =
      state.session.role === "staff"
        ? state.staff.find((s) => s.id === state.session.staffId) ?? null
        : null;
    return {
      state,
      actions,
      permissions: serverPermissions ?? permissionsFor(state),
      currentBusiness,
      currentStaff,
      hydrated,
      loadError,
      retryLoad,
      online,
      usingCache,
      lastSyncAt,
      outbox,
      syncing,
      syncNow,
      toast,
      dismissToast,
    };
  }, [
    state,
    actions,
    hydrated,
    loadError,
    retryLoad,
    serverPermissions,
    online,
    usingCache,
    lastSyncAt,
    outbox,
    syncing,
    syncNow,
    toast,
    dismissToast,
  ]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
