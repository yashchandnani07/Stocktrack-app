export type ID = string;

export interface Business {
  id: ID;
  name: string;
}

export interface Category {
  id: ID;
  businessId: ID;
  name: string;
}

export interface Item {
  id: ID;
  businessId: ID;
  categoryId: ID | null;
  name: string;
  barcode: string;
  unit: string; // e.g. "Piece"
  openingStock: number;
  /**
   * Low-stock alert level (owner only; absent in staff payloads).
   * Null = no alert. Item is low when 0 < availableStock <= threshold.
   */
  lowStockThreshold?: number | null;
  createdAt: string;
  /** Server-computed stock (owner bootstrap only; absent for staff). */
  availableStock?: number;
  totalIn?: number;
  totalOut?: number;
}

/**
 * A party is only an optional plain reference on an entry (who the stock
 * came from / went to) — name and phone, nothing else.
 */
export interface Party {
  id: ID;
  businessId: ID;
  name: string;
  phone: string;
}

export type StaffRole = "owner" | "operator" | null;

export interface StaffMember {
  id: ID;
  name: string;
  phone: string;
  role: StaffRole;
  /** Warehouse/business the owner assigned this staff member to. Null = unassigned. */
  businessId: ID | null;
  addedOn: string; // ISO date
}

/** The only two entry types: Stock In adds stock, Stock Out removes it. */
export type EntryType = "store_in" | "store_out";

export interface EntryLine {
  itemId: ID;
  qty: number;
}

export interface Entry {
  id: ID;
  businessId: ID;
  type: EntryType;
  /** Human number like IN45, OUT3296 (legacy converted entries keep theirs) */
  number: string;
  date: string; // ISO datetime
  partyId: ID | null;
  lines: EntryLine[];
  addedBy: string; // staff/owner name
  note: string;
}

export type SessionRole = "owner" | "staff";

export interface Session {
  role: SessionRole;
  /** When role === 'staff', which staff member is acting. */
  staffId: ID | null;
  /** Login id that authenticated via the API. Null = logged out. */
  authId: string | null;
  /** Display name from GET /api/auth/me. */
  displayName?: string | null;
}

export interface AppState {
  businesses: Business[];
  categories: Category[];
  items: Item[];
  parties: Party[];
  staff: StaffMember[];
  entries: Entry[];
  currentBusinessId: ID;
  session: Session;
  /** Next entry number counters, key `${businessId}:${type}` */
  counters: Record<string, number>;
}

export const ENTRY_TYPE_LABEL: Record<EntryType, string> = {
  store_in: "Stock In",
  store_out: "Stock Out",
};

/** +1 for entries that add stock, -1 for entries that remove stock. */
export function entryDirection(type: EntryType): 1 | -1 {
  return type === "store_in" ? 1 : -1;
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
