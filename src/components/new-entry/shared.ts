import type { EntryType, Item } from "@/lib/types";

/** A line being edited on the new-entry form. Strings so inputs can be empty. */
export interface DraftLine {
  itemId: string;
  qty: string;
  rate: string;
}

export function parseNum(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/** Rate prefill: purchase/store-in use purchase price, sale/store-out sale price. */
export function defaultRate(item: Item, type: EntryType): number {
  return type === "purchase" || type === "store_in"
    ? item.purchasePrice
    : item.salePrice;
}

export function makeLine(item: Item, type: EntryType, qty = ""): DraftLine {
  return { itemId: item.id, qty, rate: String(defaultRate(item, type)) };
}

export function lineTotal(line: DraftLine): number {
  return parseNum(line.qty) * parseNum(line.rate);
}

export function linesTotal(lines: DraftLine[]): number {
  return lines.reduce((sum, l) => sum + lineTotal(l), 0);
}
