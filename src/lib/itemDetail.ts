import type { AppState, EntryType, Item } from "./types";
import { entryDirection } from "./types";

/**
 * Item-detail computation (owner only — the UI and the API both refuse
 * staff before any of this runs).
 *
 * Data-model note: an item row belongs to ONE warehouse/business. The
 * same product in GD and Glow is two item rows with the same name. The
 * detail screen's warehouse selector therefore means:
 *   - a specific warehouse: that warehouse's same-name item row only;
 *   - "all": every same-name item row across warehouses, combined.
 * Matching is by exact name, case-insensitive, trimmed.
 *
 * Period semantics (stated in the UI caption too):
 *   - Opening Stock  = balance just before the period starts
 *                      (openingStock + all entries before the period;
 *                      for "all" it is simply the opening stock).
 *   - Total Stock In / Out = quantities inside the period only.
 *   - Remaining Stock = Opening + In - Out = balance at period end
 *                      (for "all"/"today" that is the current balance,
 *                      ignoring any future-dated entries).
 *   - Each entry card's "Available Stock" is the running balance right
 *     after that entry, computed from the true opening stock through
 *     every entry up to and including it — independent of the period
 *     filter, so a card never changes value when the filter changes.
 */

export type DetailPeriod = "all" | "today" | "week" | "month";

export const DETAIL_PERIODS: { id: DetailPeriod; label: string }[] = [
  { id: "all", label: "All" },
  { id: "today", label: "Today" },
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
];

export interface DetailEntry {
  entryId: string;
  businessId: string;
  businessName: string;
  type: EntryType;
  /** Human number, e.g. IN564 / OUT3821 (legacy numbers kept as-is). */
  number: string;
  date: string; // ISO datetime
  addedBy: string;
  /** Quantity of this item in the entry (always positive). */
  qty: number;
  /** Running balance of the included warehouses after this entry. */
  availableAfter: number;
}

export interface ItemDetailData {
  /** The item row the screen was opened for. */
  baseItemId: string;
  name: string;
  unit: string;
  /** Item rows included by the warehouse selection (0, 1 or more). */
  itemIds: string[];
  opening: number;
  totalIn: number;
  totalOut: number;
  remaining: number;
  /** Entries inside the period, newest first. */
  entries: DetailEntry[];
  /** API only: entries list was capped (summary still covers all). */
  truncated?: boolean;
}

/** Inclusive [from, to] for a period, in the caller's local timezone. */
export function detailPeriodRange(
  period: DetailPeriod,
  now = new Date()
): { from: Date | null; to: Date | null } {
  if (period === "all") return { from: null, to: null };
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  if (period === "today") return { from: start, to: end };
  if (period === "week") {
    // Monday-start week containing today, through end of today.
    const monday = new Date(start);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    return { from: monday, to: end };
  }
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  return { from: first, to: end };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function sameNameItems(state: AppState, base: Item): Item[] {
  const key = base.name.trim().toLowerCase();
  return state.items.filter((i) => i.name.trim().toLowerCase() === key);
}

/**
 * Compute the detail view from the client store (owner bootstrap holds
 * every item + entry, so this is instant and works offline; the
 * owner-only API endpoint returns the same shape from SQL and the page
 * reconciles with it when online).
 *
 * `warehouseId` null = all warehouses.
 */
export function computeItemDetail(
  state: AppState,
  baseItemId: string,
  warehouseId: string | null,
  period: DetailPeriod,
  now = new Date()
): ItemDetailData | null {
  const base = state.items.find((i) => i.id === baseItemId);
  if (!base) return null;

  const included = sameNameItems(state, base).filter(
    (i) => warehouseId === null || i.businessId === warehouseId
  );
  const itemIds = new Set(included.map((i) => i.id));
  const businessName = new Map(state.businesses.map((b) => [b.id, b.name]));
  const openingStock = included.reduce((s, i) => s + i.openingStock, 0);

  // Every entry touching an included item, oldest first, with the
  // running balance after it. Ties on timestamp break by entry id so
  // client and server order identically.
  const chronological = state.entries
    .map((e) => {
      const qty = e.lines
        .filter((l) => itemIds.has(l.itemId))
        .reduce((s, l) => s + l.qty, 0);
      return qty > 0 ? { entry: e, qty } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) =>
      a.entry.date === b.entry.date
        ? a.entry.id.localeCompare(b.entry.id)
        : a.entry.date.localeCompare(b.entry.date)
    );

  const { from, to } = detailPeriodRange(period, now);
  const fromMs = from?.getTime() ?? null;
  const toMs = to?.getTime() ?? null;

  let balance = openingStock;
  let opening = openingStock;
  let totalIn = 0;
  let totalOut = 0;
  const entries: DetailEntry[] = [];

  for (const { entry, qty } of chronological) {
    const signed = entryDirection(entry.type) * qty;
    balance = round2(balance + signed);
    const at = new Date(entry.date).getTime();
    if (fromMs !== null && at < fromMs) {
      opening = balance; // balance just before the period
      continue;
    }
    if (toMs !== null && at > toMs) continue; // future-dated: not in period
    if (entry.type === "store_in") totalIn = round2(totalIn + qty);
    else totalOut = round2(totalOut + qty);
    entries.push({
      entryId: entry.id,
      businessId: entry.businessId,
      businessName: businessName.get(entry.businessId) ?? "",
      type: entry.type,
      number: entry.number,
      date: entry.date,
      addedBy: entry.addedBy,
      qty,
      availableAfter: balance,
    });
  }

  entries.reverse(); // newest first for display
  return {
    baseItemId,
    name: base.name,
    unit: base.unit,
    itemIds: [...itemIds],
    opening: round2(opening),
    totalIn,
    totalOut,
    remaining: round2(opening + totalIn - totalOut),
    entries,
  };
}
