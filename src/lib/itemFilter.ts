import type { Item } from "./types";
import { isLowStock } from "./types";

/**
 * Filter & Sort for the Stock and Items lists (owner only — staff never
 * see these lists or this UI).
 *
 * This is a separate dimension from the category chips: the chips pick
 * a category (or the Low/Out quick views on Stock home), this sheet
 * picks a quantity filter + sort order, and everything combines with
 * AND together with search and the GD/Glow switcher.
 *
 * Persistence: sessionStorage, so the choice survives navigation
 * between Stock and Items within the session (same tab), and resets
 * when the tab/session ends. It is shared by both pages. The store
 * clears it on logout, login, and user switch (clearFilterSort), so
 * it never leaks to the next user of the same tab.
 */

export type ItemQuantityFilter = "all" | "low" | "hideZero" | "onlyZero";
export type ItemSort = "name" | "least" | "highest";

export interface ItemFilterSort {
  filter: ItemQuantityFilter;
  sort: ItemSort;
}

export const DEFAULT_FILTER_SORT: ItemFilterSort = {
  filter: "all",
  sort: "name",
};

export const FILTER_OPTIONS: { id: ItemQuantityFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "low", label: "Low Stock items" },
  { id: "hideZero", label: "Hide zero quantity items" },
  { id: "onlyZero", label: "Display only zero quantity" },
];

export const SORT_OPTIONS: { id: ItemSort; label: string }[] = [
  { id: "name", label: "By Name (A-Z)" },
  { id: "least", label: "Least Quantity" },
  { id: "highest", label: "Highest Quantity" },
];

export function isDefaultFilterSort(v: ItemFilterSort): boolean {
  return v.filter === "all" && v.sort === "name";
}

/** Short label for the active state, e.g. "Low Stock items · Least Quantity". */
export function filterSortLabel(v: ItemFilterSort): string {
  const parts: string[] = [];
  if (v.filter !== "all")
    parts.push(FILTER_OPTIONS.find((o) => o.id === v.filter)?.label ?? "");
  if (v.sort !== "name")
    parts.push(SORT_OPTIONS.find((o) => o.id === v.sort)?.label ?? "");
  return parts.filter(Boolean).join(" · ");
}

/**
 * Apply the quantity filter + sort. `availableOf` supplies each item's
 * available stock (owner data only). Zero means available <= 0, matching
 * the existing Out-of-stock definition; Low uses the owner's threshold
 * definition (0 < available <= threshold), same as the Low stock chip.
 */
export function applyFilterSort<T extends Item>(
  items: T[],
  value: ItemFilterSort,
  availableOf: (item: T) => number
): T[] {
  const filtered = items.filter((item) => {
    const available = availableOf(item);
    switch (value.filter) {
      case "low":
        return isLowStock(item, available);
      case "hideZero":
        return available > 0;
      case "onlyZero":
        return available <= 0;
      default:
        return true;
    }
  });
  const byName = (a: T, b: T) => a.name.localeCompare(b.name);
  return filtered.sort((a, b) => {
    if (value.sort === "least")
      return availableOf(a) - availableOf(b) || byName(a, b);
    if (value.sort === "highest")
      return availableOf(b) - availableOf(a) || byName(a, b);
    return byName(a, b);
  });
}

/* Session persistence (shared by Stock + Items) ---------------------- */

const STORAGE_KEY = "stocktrack:item-filter-sort:v1";

export function loadFilterSort(): ItemFilterSort {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_FILTER_SORT;
    const parsed = JSON.parse(raw) as Partial<ItemFilterSort>;
    const filter = FILTER_OPTIONS.some((o) => o.id === parsed.filter)
      ? (parsed.filter as ItemQuantityFilter)
      : "all";
    const sort = SORT_OPTIONS.some((o) => o.id === parsed.sort)
      ? (parsed.sort as ItemSort)
      : "name";
    return { filter, sort };
  } catch {
    return DEFAULT_FILTER_SORT;
  }
}

export function saveFilterSort(value: ItemFilterSort): void {
  try {
    if (isDefaultFilterSort(value)) sessionStorage.removeItem(STORAGE_KEY);
    else sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    /* storage unavailable: state still applies for this page */
  }
}

/**
 * Forget the persisted filter. Called on logout, on login, and on
 * user switch: sessionStorage survives all three in the same tab, so
 * without this the next user inherits the previous user's filter.
 */
export function clearFilterSort(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable: nothing persisted to clear */
  }
}
