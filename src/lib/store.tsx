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
  /** True once the first auth/bootstrap load has settled. */
  hydrated: boolean;
  /** Set when the API could not be reached during load. */
  loadError: string | null;
  retryLoad: () => void;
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
        setState(EMPTY_STATE);
        return null;
      }
      if (res.status < 200 || res.status >= 300) return null;
      return applyBootstrap(res.body);
    } catch {
      return null;
    }
  }, [applyBootstrap]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const me = await api("/api/auth/me");
      if (me.status === 401) {
        userRef.current = null;
        setState(EMPTY_STATE);
        setHydrated(true);
        return;
      }
      if (me.status < 200 || me.status >= 300 || !me.body?.user) {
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
        setLoadError(NETWORK_ERROR);
      }
      setHydrated(true);
    } catch {
      setLoadError(NETWORK_ERROR);
      setHydrated(true);
    }
  }, [refetch]);

  useEffect(() => {
    void load();
  }, [load]);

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

      addEntry(input) {
        const s = get();
        const businessId =
          s.session.role === "owner"
            ? s.currentBusinessId
            : s.staff.find((m) => m.id === s.session.staffId)?.businessId ??
              s.currentBusinessId;
        return mutate<Entry>(
          "/api/entries",
          "POST",
          {
            businessId,
            type: input.type,
            partyId: input.partyId,
            lines: input.lines,
            ...(input.date ? { date: input.date } : {}),
            ...(input.note ? { note: input.note } : {}),
            ...(input.number?.trim() ? { number: input.number.trim() } : {}),
          },
          created("entries", "entry")
        );
      },

      updateEntry(id, patch) {
        return mutate<Entry>(`/api/entries/${id}`, "PATCH", patch, (_b, fresh) =>
          fresh?.entries.find((e) => e.id === id)
        );
      },

      deleteEntry(id) {
        return mutate(`/api/entries/${id}`, "DELETE");
      },
    };
  }, [refetch]);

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
    };
  }, [state, actions, hydrated, loadError, retryLoad, serverPermissions]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside <StoreProvider>");
  return ctx;
}
