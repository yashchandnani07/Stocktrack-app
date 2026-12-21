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
}

const StoreContext = createContext<StoreContextValue | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const stateRef = useRef(state);
  const userRef = useRef<AuthUser | null>(null);
  /** Owner's locally selected business, preserved across refetches. */
  const selectedBusinessRef = useRef<string | null>(null);
  /** Mutations run one at a time so optimistic rollback is exact. */
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve());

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
    userRef.current = null;
    selectedBusinessRef.current = null;
    clearSnapshots();
    commitState(EMPTY_STATE);
  }, [commitState]);

  const applyBootstrap = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (body: any): AppState => {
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
    try {
      const res = await api("/api/bootstrap");
      if (res.status === 401) {
        clearSession();
        return null;
      }
      if (res.status < 200 || res.status >= 300) return null;
      return applyBootstrap(res.body);
    } catch {
      return null;
    }
  }, [applyBootstrap, clearSession]);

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
      setHydrated(true);
    }
    const fresh = await refetch();
    if (!fresh) {
      if (!userRef.current) {
        // 401: logged out (cache already cleared by refetch).
        setHydrated(true);
        return;
      }
      // Network/server failure: keep showing the snapshot if we have
      // one; only block with an error when there is nothing to show.
      if (!snap) setLoadError(NETWORK_ERROR);
    }
    setHydrated(true);
  }, [commitState, refetch]);

  useEffect(() => {
    void load();
  }, [load]);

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
        const before = get();
        if (spec.optimistic) commitState(spec.optimistic(before));
        let res: ApiResponse;
        try {
          res = await api(spec.path, { method: spec.method, body: spec.body });
        } catch {
          commitState(before);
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
        // Login returns user + bootstrap in one response: paint now,
        // no /me or bootstrap round trip. Fall back to a refetch only
        // if the payload is missing.
        selectedBusinessRef.current = null;
        if (res.body?.user) userRef.current = res.body.user as AuthUser;
        if (res.body?.bootstrap) {
          applyBootstrap(res.body.bootstrap);
          setLoadError(null);
          setHydrated(true);
          return ok(undefined);
        }
        const fresh = await refetch();
        if (!fresh) setLoadError(NETWORK_ERROR);
        else setLoadError(null);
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
        return mutate<Entry>({
          path: "/api/entries",
          method: "POST",
          body: {
            businessId,
            type: input.type,
            partyId: input.partyId,
            lines: input.lines,
            ...(input.date ? { date: input.date } : {}),
            ...(input.note ? { note: input.note } : {}),
            ...(input.number?.trim() ? { number: input.number.trim() } : {}),
          },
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
            const entry = normEntry(body.entry);
            const current = s.entries.find((e) => e.id === id);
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
    };
  }, [applyBootstrap, clearSession, commitState, persist, refetch]);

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
    };
  }, [state, actions, hydrated, loadError, retryLoad]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
