import type { Item } from "@/lib/types";

/** A line being edited on the new-entry form. Strings so inputs can be empty. */
export interface DraftLine {
  itemId: string;
  qty: string;
}

export function parseNum(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

export function makeLine(item: Item, qty = ""): DraftLine {
  return { itemId: item.id, qty };
}

/** Total quantity across draft lines. */
export function linesQtyTotal(lines: DraftLine[]): number {
  return lines.reduce((sum, l) => sum + parseNum(l.qty), 0);
}
