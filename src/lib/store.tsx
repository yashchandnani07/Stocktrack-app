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
  EntryCheckSummary,
  EntryLine,
  EntryType,
  Item,
  Party,
  StaffMember,
} from "./types";
import { entryDirection } from "./types";
import { clearFilterSort } from "./itemFilter";
import { clearAllEntryDrafts } from "./entryDraft";
import { clearAllCheckDrafts } from "./checkDraft";
import { applyFontSizeForUser } from "./fontSize";
import { applyThemeForUser } from "./theme";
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
  /** Staff cannot view inventory: no stock quantities or reports. */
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
  /**
   * Transfer checker: any logged-in user may verify any Stock Out
   * entry — the receiver can be anyone on the app.
   */
  canCheckEntries: boolean;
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
      allowedEntryTypes: ["store_in", "store_out"],
      assignedBusinessId: null,
      canCheckEntries: true,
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
    canCheckEntries: true,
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

/* isLowStock lives in types.ts (leaf module) so itemFilter.ts can use
   it without a store <-> itemFilter import cycle; re-exported here
   for existing importers. */
export { isLowStock } from "./types";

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

/** Total quantity across an entry's lines. */
export function entryQtyTotal(entry: Entry): number {
  return entry.lines.reduce((sum, l) => sum + l.qty, 0);
}

export function categoryItemCount(state: AppState, categoryId: string): number {
  return state.items.filter((i) => i.categoryId === categoryId).length;
}

export interface RangeSummary {
  /** Total quantity that came in (Stock In) in the range. */
  qtyIn: number;
  /** Total quantity that went out (Stock Out) in the range. */
  qtyOut: number;
  /** qtyIn - qtyOut. */
  netQty: number;
  inEntries: number;
  outEntries: number;
}

/** Quantity movement for a business over a date range. */
export function summaryForRange(
  state: AppState,
  businessId: string,
  from: Date,
  to: Date
): RangeSummary {
  let qtyIn = 0;
  let qtyOut = 0;
  let inEntries = 0;
  let outEntries = 0;
  for (const e of state.entries) {
    if (e.businessId !== businessId) continue;
    const d = new Date(e.date);
    if (d < from || d > to) continue;
    if (e.type === "store_in") {
      qtyIn += entryQtyTotal(e);
      inEntries += 1;
    } else {
      qtyOut += entryQtyTotal(e);
      outEntries += 1;
    }
  }
  return { qtyIn, qtyOut, netQty: qtyIn - qtyOut, inEntries, outEntries };
}

const NUMBER_PREFIX: Record<EntryType, string> = {
  store_in: "IN",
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

/* ------------------------------------------------------------------ */
/* Entity normalizers (bootstrap + single-entity mutation responses)   */
/* ------------------------------------------------------------------ */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normCategory(c: any): Category {
  return { id: c.id, businessId: c.businessId, name: c.name ?? "" };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normItem(i: any): Item {
  return {
    id: i.id,
    businessId: i.businessId,
    categoryId: i.categoryId ?? null,
    name: i.name ?? "",
    barcode: i.barcode ?? "",
    unit: i.unit ?? "Piece",
    openingStock: i.openingStock ?? 0,
    // Owner payloads only; staff payloads omit it entirely.
    lowStockThreshold: i.lowStockThreshold,
    createdAt: i.createdAt ?? "",
    availableStock: i.availableStock,
    totalIn: i.totalIn,
    totalOut: i.totalOut,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normParty(p: any, fallbackBusinessId = ""): Party {
  return {
    id: p.id,
    // Staff payloads carry id+name only; they belong to the one
    // assigned business, which is also currentBusinessId.
    businessId: p.businessId ?? fallbackBusinessId,
    name: p.name ?? "",
    phone: p.phone ?? "",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normStaff(s: any): StaffMember {
  return {
    id: s.id,
    name: s.name ?? "",
    phone: s.phone ?? "",
    role: s.role ?? null,
    businessId: s.businessId ?? null,
    addedOn: s.addedOn ?? "",
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normCheckSummary(c: any): EntryCheckSummary | null {
  if (!c || (c.status !== "matched" && c.status !== "mismatch")) return null;
  return {
    status: c.status,
    checkedBy: c.checkedBy ?? "",
    checkedAt: c.checkedAt ?? "",
    shortQty: c.shortQty ?? 0,
    extraQty: c.extraQty ?? 0,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    differences: (c.differences ?? []).map((d: any) => ({
      itemId: d.itemId,
      name: d.name ?? "Item",
      unit: d.unit ?? "Piece",
      sentQty: d.sentQty ?? 0,
      receivedQty: d.receivedQty ?? 0,
      diff: d.diff ?? 0,
    })),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normEntry(e: any): Entry {
  return {
    id: e.id,
    businessId: e.businessId,
    type: e.type,
    number: e.number ?? "",
    date: e.date ?? "",
    partyId: e.partyId ?? null,
    lines: (e.lines ?? []).map(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (l: any): EntryLine => ({ itemId: l.itemId, qty: l.qty ?? 0 })
    ),
    addedBy: e.addedBy ?? "",
    note: e.note ?? "",
    // Present (possibly null) only when the payload carries check
    // data; absent on create/edit responses and old caches.
    ...("check" in e ? { check: normCheckSummary(e.check) } : {}),
  };
}

/**
 * Normalize a bootstrap payload into AppState. Staff payloads omit
 * stock/phone fields on purpose — fill safe defaults so the UI shape
 * stays identical (staff UI never renders those fields).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeBootstrap(body: any, user: AuthUser | null): AppState {
  const businesses = Array.isArray(body?.businesses) ? body.businesses : [];
  const session = body?.session ?? {};
  const identity: AuthUser | null = body?.user ?? user;
  return {
    businesses,
    categories: (body?.categories ?? []).map(normCategory),
    items: (body?.items ?? []).map(normItem),
    parties: (body?.parties ?? []).map((p: unknown) =>
      normParty(p, body?.currentBusinessId ?? "")
    ),
    staff: (body?.staff ?? []).map(normStaff),
    entries: (body?.entries ?? []).map(normEntry),
    currentBusinessId: body?.currentBusinessId ?? businesses[0]?.id ?? "",
    session: {
      role: session.role ?? identity?.role ?? "owner",
      staffId: session.staffId ?? identity?.staffId ?? null,
      authId: session.authId ?? identity?.id ?? null,
      displayName: identity?.displayName ?? null,
    },
    counters: body?.counters ?? {},
  };
}

/* ------------------------------------------------------------------ */
/* Snapshot cache (stale-while-revalidate)                             */
/*                                                                     */
/* The last bootstrap state is persisted per user in localStorage and  */
/* painted instantly on load, then revalidated against the server in   */
/* the background and swapped for fresh data. Rules:                   */
/*   - namespaced by login id; a last-user pointer picks the snapshot  */
/*     to paint before the server confirms who is logged in;           */
/*   - snapshots older than 24h are discarded, never painted;          */
/*   - logout and any 401 clear ALL snapshots on the device; logging   */
/*     in as a different user clears the previous user's snapshot;     */
/*   - a snapshot is only written from server-confirmed state          */
/*     (bootstrap or a reconciled mutation), never from optimistic     */
/*     or merely-painted state, so staleness cannot refresh itself.    */
/*                                                                     */
/* Trade-off (product call): on a shared device, the previous user's   */
/* data is visible for the moment between paint and revalidation if    */
/* they closed the app without logging out. Logout/401/24h bounds      */
/* limit this; staff snapshots contain only what staff bootstrap        */
/* already returns (no stock quantities).                              */
/* ------------------------------------------------------------------ */

const SNAPSHOT_PREFIX = "stocktrack:snapshot:v1:";
const SNAPSHOT_LAST_USER = "stocktrack:snapshot:last-user";
const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface Snapshot {
  savedAt: number;
  user: AuthUser;
  state: AppState;
}

function readSnapshot(): Snapshot | null {
  try {
    const lastUser = window.localStorage.getItem(SNAPSHOT_LAST_USER);
    if (!lastUser) return null;
    const raw = window.localStorage.getItem(SNAPSHOT_PREFIX + lastUser);
    if (!raw) return null;
    const snap = JSON.parse(raw) as Snapshot;
    if (
      !snap ||
      typeof snap.savedAt !== "number" ||
      !snap.user?.id ||
      snap.user.id !== lastUser ||
      !snap.state ||
      snap.state.session?.authId !== lastUser ||
      !Array.isArray(snap.state.businesses)
    ) {
      clearSnapshots();
      return null;
    }
    if (Date.now() - snap.savedAt > SNAPSHOT_MAX_AGE_MS) {
      clearSnapshots();
      return null;
    }
    return snap;
  } catch {
    return null;
  }
}

function writeSnapshot(user: AuthUser, state: AppState): void {
  try {
    const lastUser = window.localStorage.getItem(SNAPSHOT_LAST_USER);
    if (lastUser && lastUser !== user.id) {
      // Different user on this device: the previous snapshot goes away.
      clearSnapshots();
    }
    const snap: Snapshot = { savedAt: Date.now(), user, state };
    window.localStorage.setItem(SNAPSHOT_PREFIX + user.id, JSON.stringify(snap));
    window.localStorage.setItem(SNAPSHOT_LAST_USER, user.id);
  } catch {
    /* storage full/unavailable: cache is best-effort */
  }
}

function clearSnapshots(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith("stocktrack:snapshot:")) keys.push(key);
    }
    for (const key of keys) window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* Local state patching (mutations reconcile without a refetch)        */
/* ------------------------------------------------------------------ */

const round2 = (n: number) => Math.round(n * 100) / 100;

function upsertById<T extends { id: string }>(list: T[], entity: T): T[] {
  const idx = list.findIndex((e) => e.id === entity.id);
  if (idx === -1) return [...list, entity];
  const next = [...list];
  next[idx] = entity;
  return next;
}

function sortByName<T extends { name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

/** Entries are kept newest-first, matching bootstrap order. */
function insertEntrySorted(entries: Entry[], entry: Entry): Entry[] {
  const rest = entries.filter((e) => e.id !== entry.id);
  const idx = rest.findIndex((e) => e.date < entry.date);
  if (idx === -1) return [...rest, entry];
  return [...rest.slice(0, idx), entry, ...rest.slice(idx)];
}

/**
 * Apply (sign=+1) or reverse (sign=-1) an entry's effect on the
 * server-computed item stock fields. Staff items carry no stock fields,
 * so this is a no-op for them.
 */
function adjustItemStock(
  items: Item[],
  entry: Pick<Entry, "type" | "lines">,
  sign: 1 | -1
): Item[] {
  const qtyByItem = new Map<string, number>();
  for (const l of entry.lines)
    qtyByItem.set(l.itemId, (qtyByItem.get(l.itemId) ?? 0) + l.qty);
  if (!qtyByItem.size) return items;
  const dir = entryDirection(entry.type);
  return items.map((item) => {
    const qty = qtyByItem.get(item.id);
    if (!qty || typeof item.availableStock !== "number") return item;
    return {
      ...item,
      totalIn:
        typeof item.totalIn === "number"
          ? round2(item.totalIn + (entry.type === "store_in" ? sign * qty : 0))
          : item.totalIn,
      totalOut:
        typeof item.totalOut === "number"
          ? round2(item.totalOut + (entry.type === "store_out" ? sign * qty : 0))
          : item.totalOut,
      availableStock: round2(item.availableStock + sign * dir * qty),
    };
  });
}

let tmpSeq = 0;
function tmpId(prefix: string): string {
  tmpSeq += 1;
  return `tmp-${prefix}-${Date.now()}-${tmpSeq}`;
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
  /**
   * Patch an entry's latest-check summary after a transfer check is
   * saved, so badges update without a bootstrap refetch.
   */
  applyEntryCheck: (entryId: string, summary: EntryCheckSummary) => void;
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
  /** True once cached or fresh state has painted (or login is needed). */
  hydrated: boolean;
  /** Set when the API could not be reached and no cache could paint. */
  loadError: string | null;
  retryLoad: () => void;
  /* --- Offline write-queue (Phase 3) --- */
  online: boolean;
  /** True when showing cached data (could not reach server). */
  usingCache: boolean;
  /**
   * True while the first fresh bootstrap after a snapshot paint is
   * still in flight. The snapshot is not "offline" yet — the status
   * bar stays hidden until that fetch succeeds (fresh) or fails
   * (genuinely stale).
   */
  revalidating: boolean;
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
  const stateRef = useRef(state);
  const userRef = useRef<AuthUser | null>(null);
  /**
   * Session generation: bumped on logout/401-clear. A bootstrap fetch
   * that started before the bump must not resurrect the session when
   * its (slow) response lands after logout.
   */
  const sessionGenRef = useRef(0);
  /** Owner's locally selected business, preserved across refetches. */
  const selectedBusinessRef = useRef<string | null>(null);
  /** Mutations run one at a time so optimistic rollback is exact. */
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  /* Offline write-queue state (Phase 3). */
  const [online, setOnline] = useState(true);
  const [usingCache, setUsingCache] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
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

  // Appearance: apply this login's saved font size + theme whenever
  // the session identity changes (login, user switch, snapshot
  // paint). Stored per-user values survive logout; on the login
  // screen the last applied appearance stays (no flash), and the
  // next login's own preference applies as soon as they sign in.
  const sessionAuthId = state.session.authId;
  useEffect(() => {
    applyFontSizeForUser(sessionAuthId);
    applyThemeForUser(sessionAuthId);
  }, [sessionAuthId]);

  const commitState = useCallback((next: AppState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const persist = useCallback((next: AppState) => {
    if (userRef.current && next.session.authId === userRef.current.id) {
      writeSnapshot(userRef.current, next);
    }
  }, []);

  const clearSession = useCallback(() => {
    sessionGenRef.current += 1;
    userRef.current = null;
    selectedBusinessRef.current = null;
    clearSnapshots();
    // sessionStorage survives logout in the same tab: the next user
    // must not inherit this user's Filter & Sort choice.
    clearFilterSort();
    // Entry drafts are keyed per user, but clear them on logout/401
    // anyway so nothing typed leaks to the next login on this phone.
    // (Font size is the exception: it is kept per user on purpose.)
    clearAllEntryDrafts();
    clearAllCheckDrafts();
    // Queued entries stay in IndexedDB under their owner's login; they
    // are only hidden from this (now logged-out) session.
    setOutbox([]);
    setUsingCache(false);
    setRevalidating(false);
    commitState(EMPTY_STATE);
  }, [commitState]);

  const applyBootstrap = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (body: any): AppState => {
      // User switch without an explicit logout (e.g. cookie swapped in
      // another tab, then a refetch): drop the previous user's
      // persisted Filter & Sort before the new user's pages load it.
      if (
        body?.user &&
        userRef.current &&
        (body.user as AuthUser).id !== userRef.current.id
      ) {
        clearFilterSort();
        clearAllEntryDrafts();
        clearAllCheckDrafts();
      }
      if (body?.user) userRef.current = body.user as AuthUser;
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
      commitState(next);
      persist(next);
      return next;
    },
    [commitState, persist]
  );

  /**
   * Fetch bootstrap and swap it in. Returns fresh state, or null on
   * failure (401 also clears the session + cache to the login screen).
   */
  const refetch = useCallback(async (): Promise<AppState | null> => {
    const gen = sessionGenRef.current;
    try {
      const res = await api("/api/bootstrap");
      if (gen !== sessionGenRef.current) return null; // logged out mid-flight
      if (res.status === 401) {
        clearSession();
        return null;
      }
      if (res.status < 200 || res.status >= 300) return null;
      const fresh = applyBootstrap(res.body);
      setUsingCache(false);
      const savedAt = new Date().toISOString();
      setLastSyncAt(savedAt);
      // Cache the permission-filtered payload for offline opening. Staff
      // payloads contain no stock quantities, so nothing extra can leak.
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
  }, [applyBootstrap, clearSession]);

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
    void (async () => {
      // Tapping the status bar retries everything: fresh data first
      // (clears a stale-cache banner), then the offline queue.
      if (userRef.current) await refetch();
      await flushQueue();
    })();
  }, [flushQueue, refetch]);

  /** Restore the IndexedDB bootstrap cache when the server is unreachable. */
  const restoreFromCache = useCallback(
    async (userId: string | null): Promise<boolean> => {
      const gen = sessionGenRef.current;
      const id = userId ?? (await getMeta("lastUserId"));
      if (!id) return false;
      const cached = await loadBootstrapCache(id);
      if (!cached || gen !== sessionGenRef.current) return false;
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
    // Paint the cached snapshot instantly, then revalidate. One server
    // round trip total (bootstrap carries identity; no /me call).
    const snap = readSnapshot();
    if (snap) {
      userRef.current = snap.user;
      if (snap.state.session.role === "owner") {
        selectedBusinessRef.current = snap.state.currentBusinessId;
      }
      commitState(snap.state);
      setUsingCache(true);
      // Not offline yet: a fresh fetch is about to run. The status
      // bar must not claim "Offline" during this window (it did on
      // every reload while online); it appears only if the fetch
      // fails or the device is really offline.
      setRevalidating(true);
      setLastSyncAt(new Date(snap.savedAt).toISOString());
      setHydrated(true);
      void refreshOutbox();
    }
    const fresh = await refetch();
    setRevalidating(false);
    if (fresh) {
      await refreshOutbox();
      void flushQueue(); // launch trigger
    } else if (!userRef.current) {
      // 401: logged out (cache already cleared by refetch).
      setHydrated(true);
      return;
    } else if (!snap) {
      // No snapshot painted: fall back to the IndexedDB bootstrap cache
      // (offline opening), else block with an error.
      if (!(await restoreFromCache(userRef.current.id))) {
        setLoadError(NETWORK_ERROR);
      }
    }
    // With a snapshot and no fresh data we keep showing the snapshot
    // (usingCache) — the offline status bar says so.
    setHydrated(true);
  }, [commitState, refetch, refreshOutbox, flushQueue, restoreFromCache]);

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
    if (!stateRef.current.session.authId) setHydrated(false);
    void load();
  }, [load]);

  const actions = useMemo<Actions>(() => {
    const get = () => stateRef.current;

    interface MutateSpec<T> {
      path: string;
      method: string;
      body?: unknown;
      /** Instant local patch, applied before the request. */
      optimistic?: (s: AppState) => AppState;
      /** Reconcile with the server's returned entity. No refetch. */
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      apply: (s: AppState, body: any) => AppState;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pick?: (body: any, s: AppState) => T | undefined;
      /** Refetch bootstrap after success (bulk changes, e.g. CSV import). */
      refetchAfter?: boolean;
      /**
       * Connection dropped mid-save: roll back, then hand over (entry
       * creation queues offline instead of losing the entry).
       */
      networkFallback?: () => Promise<Result<T>>;
    }

    /**
     * Run a mutation: optimistic patch -> request -> reconcile with the
     * returned entity. On any failure the exact pre-mutation state is
     * restored (rollback); on 409 (oversell/duplicate — local state may
     * be stale) a background bootstrap resync follows. Mutations are
     * serialized so rollback can never clobber a concurrent mutation.
     */
    function mutate<T>(spec: MutateSpec<T>): Promise<Result<T>> {
      const run = async (): Promise<Result<T>> => {
        if (
          typeof navigator !== "undefined" &&
          !navigator.onLine &&
          !spec.networkFallback
        ) {
          return fail("Needs internet. Connect and try again.");
        }
        const before = get();
        if (spec.optimistic) commitState(spec.optimistic(before));
        let res: ApiResponse;
        try {
          res = await api(spec.path, { method: spec.method, body: spec.body });
        } catch {
          commitState(before);
          if (spec.networkFallback) return spec.networkFallback();
          return fail(NETWORK_ERROR);
        }
        if (res.status < 200 || res.status >= 300) {
          commitState(before);
          if (res.status === 401) clearSession();
          else if (res.status === 409) void refetch();
          return fail(errorMessage(res));
        }
        const next = spec.apply(get(), res.body);
        commitState(next);
        persist(next);
        const value = spec.pick?.(res.body, next);
        if (spec.refetchAfter) await refetch();
        return ok(value as T);
      };
      const result = mutationQueueRef.current.then(run, run);
      mutationQueueRef.current = result.catch(() => {});
      return result;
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
        const next = { ...s, currentBusinessId: businessId };
        commitState(next);
        persist(next);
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
        // Fresh login in this tab: never inherit a previous user's
        // persisted Filter & Sort (sessionStorage survives logout).
        clearFilterSort();
        // Logging in as someone else without logging out first: their
        // entry drafts go too (logout already cleared its own).
        if (
          userRef.current &&
          res.body?.user &&
          (res.body.user as AuthUser).id !== userRef.current.id
        ) {
          clearAllEntryDrafts();
          clearAllCheckDrafts();
        }
        // Login returns user + bootstrap in one response: paint now,
        // no /me or bootstrap round trip. Fall back to a refetch only
        // if the payload is missing.
        selectedBusinessRef.current = null;
        if (res.body?.user) userRef.current = res.body.user as AuthUser;
        if (res.body?.bootstrap) {
          applyBootstrap(res.body.bootstrap);
          setUsingCache(false);
          const savedAt = new Date().toISOString();
          setLastSyncAt(savedAt);
          if (userRef.current) {
            void saveBootstrapCache({
              userId: userRef.current.id,
              body: res.body.bootstrap,
              savedAt,
              user: userRef.current,
            });
          }
          await refreshOutbox();
          void flushQueue();
          setLoadError(null);
          setHydrated(true);
          return ok(undefined);
        }
        const fresh = await refetch();
        if (!fresh) setLoadError(NETWORK_ERROR);
        else {
          setLoadError(null);
          await refreshOutbox();
          void flushQueue();
        }
        setHydrated(true);
        return ok(undefined);
      },

      async logout() {
        try {
          await api("/api/auth/logout", { method: "POST" });
        } catch {
          /* clear locally regardless */
        }
        clearSession();
        setLoadError(null);
        setHydrated(true);
      },

      addCategory(name) {
        const trimmed = name.trim();
        if (!trimmed) return Promise.resolve(fail("Enter a category name."));
        const businessId = get().currentBusinessId;
        const tmp: Category = { id: tmpId("cat"), businessId, name: trimmed };
        return mutate<Category>({
          path: "/api/categories",
          method: "POST",
          body: { businessId, name: trimmed },
          optimistic: (s) => ({ ...s, categories: sortByName([...s.categories, tmp]) }),
          apply: (s, body) => {
            const category = normCategory(body.category);
            return {
              ...s,
              categories: sortByName(
                upsertById(s.categories.filter((c) => c.id !== tmp.id), category)
              ),
              // Items created against the optimistic category (edit-entry
              // add-item flow) follow it to the real id.
              items: s.items.map((i) =>
                i.categoryId === tmp.id ? { ...i, categoryId: category.id } : i
              ),
            };
          },
          pick: (body) => normCategory(body.category),
        });
      },

      renameCategory(id, name) {
        const trimmed = name.trim();
        if (!trimmed) return Promise.resolve(fail("Enter a category name."));
        return mutate({
          path: `/api/categories/${id}`,
          method: "PATCH",
          body: { name: trimmed },
          optimistic: (s) => ({
            ...s,
            categories: sortByName(
              s.categories.map((c) => (c.id === id ? { ...c, name: trimmed } : c))
            ),
          }),
          apply: (s, body) => ({
            ...s,
            categories: sortByName(upsertById(s.categories, normCategory(body.category))),
          }),
        });
      },

      deleteCategory(id) {
        const applyDelete = (s: AppState): AppState => ({
          ...s,
          categories: s.categories.filter((c) => c.id !== id),
          // Server FK sets category_id null on its items.
          items: s.items.map((i) =>
            i.categoryId === id ? { ...i, categoryId: null } : i
          ),
        });
        return mutate({
          path: `/api/categories/${id}`,
          method: "DELETE",
          optimistic: applyDelete,
          apply: applyDelete,
        });
      },

      addItem(input) {
        if (!input.name.trim())
          return Promise.resolve(fail("Enter an item name."));
        const { availableStock: _a, totalIn: _i, totalOut: _o, ...rest } = input;
        const businessId = get().currentBusinessId;
        const tmp: Item = {
          ...rest,
          name: input.name.trim(),
          id: tmpId("item"),
          businessId,
          createdAt: new Date().toISOString(),
          totalIn: 0,
          totalOut: 0,
          availableStock: rest.openingStock ?? 0,
        };
        return mutate<Item>({
          path: "/api/items",
          method: "POST",
          body: { ...rest, name: input.name.trim(), businessId },
          optimistic: (s) => ({ ...s, items: sortByName([...s.items, tmp]) }),
          apply: (s, body) => {
            const item = normItem(body.item);
            return {
              ...s,
              items: sortByName(
                upsertById(s.items.filter((i) => i.id !== tmp.id), item)
              ),
              // Entries referencing the optimistic item follow the real id.
              entries: s.entries.map((e) => ({
                ...e,
                lines: e.lines.map((l) =>
                  l.itemId === tmp.id ? { ...l, itemId: item.id } : l
                ),
              })),
            };
          },
          pick: (body) => normItem(body.item),
        });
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
        return mutate({
          path: `/api/items/${id}`,
          method: "PATCH",
          body: rest,
          optimistic: (s) => ({
            ...s,
            items: sortByName(
              s.items.map((i) => {
                if (i.id !== id) return i;
                const next = { ...i, ...rest };
                if (
                  typeof rest.openingStock === "number" &&
                  typeof i.availableStock === "number"
                ) {
                  next.availableStock = round2(
                    i.availableStock + (rest.openingStock - i.openingStock)
                  );
                }
                return next;
              })
            ),
          }),
          apply: (s, body) => {
            const server = normItem(body.item);
            return {
              ...s,
              items: sortByName(
                s.items.map((i) => {
                  if (i.id !== id) return i;
                  // PATCH response has no stock aggregates; keep the
                  // local ones, adjusted if opening stock moved.
                  return {
                    ...server,
                    createdAt: server.createdAt || i.createdAt,
                    totalIn: i.totalIn,
                    totalOut: i.totalOut,
                    availableStock:
                      typeof i.availableStock === "number"
                        ? round2(
                            i.availableStock +
                              (server.openingStock - i.openingStock)
                          )
                        : i.availableStock,
                  };
                })
              ),
            };
          },
        });
      },

      deleteItem(id) {
        const applyDelete = (s: AppState): AppState => ({
          ...s,
          items: s.items.filter((i) => i.id !== id),
        });
        return mutate({
          path: `/api/items/${id}`,
          method: "DELETE",
          optimistic: applyDelete,
          apply: applyDelete,
        });
      },

      importItems(rows, duplicateMode) {
        return mutate<ImportSummary>({
          path: "/api/items/import",
          method: "POST",
          body: {
            businessId: get().currentBusinessId,
            duplicateMode,
            rows,
          },
          apply: (s) => s,
          pick: (body) => body as ImportSummary,
          refetchAfter: true,
        });
      },

      addParty(input) {
        if (!input.name.trim())
          return Promise.resolve(fail("Enter a party name."));
        const businessId = get().currentBusinessId;
        const tmp: Party = {
          ...input,
          name: input.name.trim(),
          id: tmpId("party"),
          businessId,
        };
        return mutate<Party>({
          path: "/api/parties",
          method: "POST",
          body: { ...input, name: input.name.trim(), businessId },
          optimistic: (s) => ({ ...s, parties: sortByName([...s.parties, tmp]) }),
          apply: (s, body) => {
            const party = normParty(body.party);
            return {
              ...s,
              parties: sortByName(
                upsertById(s.parties.filter((p) => p.id !== tmp.id), party)
              ),
              entries: s.entries.map((e) =>
                e.partyId === tmp.id ? { ...e, partyId: party.id } : e
              ),
            };
          },
          pick: (body) => normParty(body.party),
        });
      },

      updateParty(id, patch) {
        const { id: _id, businessId: _b, ...rest } = patch;
        return mutate({
          path: `/api/parties/${id}`,
          method: "PATCH",
          body: rest,
          optimistic: (s) => ({
            ...s,
            parties: sortByName(
              s.parties.map((p) => (p.id === id ? { ...p, ...rest } : p))
            ),
          }),
          apply: (s, body) => ({
            ...s,
            parties: sortByName(upsertById(s.parties, normParty(body.party))),
          }),
        });
      },

      deleteParty(id) {
        const applyDelete = (s: AppState): AppState => ({
          ...s,
          parties: s.parties.filter((p) => p.id !== id),
          // Server FK sets party_id null on its entries.
          entries: s.entries.map((e) =>
            e.partyId === id ? { ...e, partyId: null } : e
          ),
        });
        return mutate({
          path: `/api/parties/${id}`,
          method: "DELETE",
          optimistic: applyDelete,
          apply: applyDelete,
        });
      },

      addStaff(input) {
        if (!input.name.trim())
          return Promise.resolve(fail("Enter the staff member's name."));
        const tmp: StaffMember = {
          id: tmpId("staff"),
          name: input.name.trim(),
          phone: input.phone.trim(),
          role: null,
          businessId: null,
          addedOn: new Date().toISOString(),
        };
        return mutate<StaffMember>({
          path: "/api/staff",
          method: "POST",
          body: { name: input.name.trim(), phone: input.phone.trim() },
          optimistic: (s) => ({ ...s, staff: [...s.staff, tmp] }),
          apply: (s, body) => ({
            ...s,
            staff: upsertById(
              s.staff.filter((m) => m.id !== tmp.id),
              normStaff(body.staff)
            ),
          }),
          pick: (body) => normStaff(body.staff),
        });
      },

      updateStaff(id, patch) {
        const { id: _id, addedOn: _a, ...rest } = patch;
        return mutate({
          path: `/api/staff/${id}`,
          method: "PATCH",
          body: rest,
          optimistic: (s) => ({
            ...s,
            staff: s.staff.map((m) => (m.id === id ? { ...m, ...rest } : m)),
          }),
          apply: (s, body) => ({
            ...s,
            staff: upsertById(s.staff, normStaff(body.staff)),
          }),
        });
      },

      removeStaff(id) {
        const applyDelete = (s: AppState): AppState => ({
          ...s,
          staff: s.staff.filter((m) => m.id !== id),
        });
        return mutate({
          path: `/api/staff/${id}`,
          method: "DELETE",
          optimistic: applyDelete,
          apply: applyDelete,
        });
      },

      addEntry(input) {
        const s0 = get();
        const clientId = newClientId();
        const businessId =
          s0.session.role === "owner"
            ? s0.currentBusinessId
            : s0.staff.find((m) => m.id === s0.session.staffId)?.businessId ??
              s0.currentBusinessId;
        const counterKey = `${businessId}:${input.type}`;
        const tmp: Entry = {
          id: tmpId("entry"),
          businessId,
          type: input.type,
          number: input.number?.trim() || nextEntryNumber(s0, businessId, input.type),
          date: input.date ?? new Date().toISOString(),
          partyId: input.partyId,
          lines: input.lines,
          addedBy:
            s0.session.role === "owner"
              ? "Owner"
              : s0.staff.find((m) => m.id === s0.session.staffId)?.name ??
                s0.session.displayName ??
                "",
          note: input.note ?? "",
        };
        const queueOffline = async (): Promise<Result<Entry>> => {
          const user = userRef.current;
          if (!user) return fail(NETWORK_ERROR);
          const record: OutboxRecord = {
            clientId,
            userId: user.id,
            payload: {
              businessId,
              type: input.type,
              partyId: input.partyId,
              lines: input.lines.map((l) => ({
                itemId: l.itemId,
                qty: l.qty,
              })),
              date: tmp.date,
              ...(input.note ? { note: input.note } : {}),
            },
            recordedAt: new Date().toISOString(),
            status: "pending",
            attempts: 0,
          };
          await enqueueEntry(record);
          await refreshOutbox();
          void registerBackgroundSync();
          showToast("Saved on this phone — will sync when online");
          // No guessed number: server assigns it at sync.
          return ok({ ...tmp, id: `pending:${clientId}`, number: "Pending" });
        };
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          return queueOffline();
        }
        return mutate<Entry>({
          path: "/api/entries",
          method: "POST",
          body: {
            businessId,
            type: input.type,
            partyId: input.partyId,
            lines: input.lines,
            clientId,
            date: tmp.date,
            ...(input.note ? { note: input.note } : {}),
            ...(input.number?.trim() ? { number: input.number.trim() } : {}),
          },
          // Connection dropped mid-save: queue instead of losing the
          // entry. Same clientId, so if the server did receive it, the
          // sync dedupes instead of double-counting stock.
          networkFallback: queueOffline,
          optimistic: (s) => ({
            ...s,
            entries: insertEntrySorted(s.entries, tmp),
            items: adjustItemStock(s.items, tmp, 1),
            counters: {
              ...s.counters,
              [counterKey]: (s.counters[counterKey] ?? 1) + 1,
            },
          }),
          apply: (s, body) => {
            const entry = normEntry(body.entry);
            // Reverse the optimistic stock effect, apply the server's
            // (identical unless the server adjusted something).
            const items = adjustItemStock(
              adjustItemStock(s.items, tmp, -1),
              entry,
              1
            );
            return {
              ...s,
              entries: insertEntrySorted(
                s.entries.filter((e) => e.id !== tmp.id),
                entry
              ),
              items,
              counters: body.counters
                ? { ...s.counters, ...body.counters }
                : s.counters,
            };
          },
          pick: (body, s) =>
            s.entries.find((e) => e.id === body.entry?.id) ??
            normEntry(body.entry),
        });
      },

      updateEntry(id, patch) {
        const existing = get().entries.find((e) => e.id === id);
        const optimisticEntry: Entry | null = existing
          ? { ...existing, ...patch, lines: patch.lines ?? existing.lines }
          : null;
        return mutate<Entry>({
          path: `/api/entries/${id}`,
          method: "PATCH",
          body: patch,
          optimistic: existing
            ? (s) => ({
                ...s,
                entries: insertEntrySorted(
                  s.entries.filter((e) => e.id !== id),
                  optimisticEntry as Entry
                ),
                items: adjustItemStock(
                  adjustItemStock(s.items, existing, -1),
                  optimisticEntry as Entry,
                  1
                ),
              })
            : undefined,
          apply: (s, body) => {
            const current = s.entries.find((e) => e.id === id);
            // Edit responses carry no check data; keep the known
            // latest-check summary (the snapshot is unaffected).
            const entry = {
              ...normEntry(body.entry),
              ...(current && "check" in current
                ? { check: current.check }
                : {}),
            };
            const items = current
              ? adjustItemStock(adjustItemStock(s.items, current, -1), entry, 1)
              : s.items;
            return {
              ...s,
              entries: insertEntrySorted(
                s.entries.filter((e) => e.id !== id),
                entry
              ),
              items,
            };
          },
          pick: (body, s) =>
            s.entries.find((e) => e.id === id) ?? normEntry(body.entry),
        });
      },

      deleteEntry(id) {
        const applyDelete = (s: AppState): AppState => {
          const current = s.entries.find((e) => e.id === id);
          return {
            ...s,
            entries: s.entries.filter((e) => e.id !== id),
            items: current ? adjustItemStock(s.items, current, -1) : s.items,
          };
        };
        return mutate({
          path: `/api/entries/${id}`,
          method: "DELETE",
          optimistic: applyDelete,
          // Already removed optimistically; applyDelete is idempotent.
          apply: applyDelete,
        });
      },
      applyEntryCheck(entryId, summary) {
        const s = get();
        if (!s.entries.some((e) => e.id === entryId)) return;
        const next = {
          ...s,
          entries: s.entries.map((e) =>
            e.id === entryId ? { ...e, check: summary } : e
          ),
        };
        commitState(next);
        persist(next);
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
          payload: {
            ...record.payload,
            lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty })),
          },
          status: "pending",
          reason: undefined,
          code: undefined,
        });
        await refreshOutbox();
        void flushQueue();
      },
    };
  }, [
    applyBootstrap,
    clearSession,
    commitState,
    persist,
    refetch,
    refreshOutbox,
    flushQueue,
    showToast,
  ]);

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
      // Derived locally from session + staff row (bootstrap no longer
      // ships a permissions object; server enforcement is unchanged).
      permissions: permissionsFor(state),
      currentBusiness,
      currentStaff,
      hydrated,
      loadError,
      retryLoad,
      online,
      usingCache,
      revalidating,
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
    online,
    usingCache,
    revalidating,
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
