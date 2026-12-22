import type { EntryType } from "@/lib/types";

/** A line with its item details resolved, ready to render. */
export interface ResolvedLine {
  itemId: string;
  name: string;
  unit: string;
  qty: number;
}

/** Soft pill colours per entry type. Red only for Stock Out. */
export const TYPE_BADGE_CLASS: Record<EntryType, string> = {
  store_in: "bg-accent-soft text-accent",
  store_out: "bg-danger-soft text-danger",
};

/** Title of the printable entry slip. */
export const SLIP_TITLE: Record<EntryType, string> = {
  store_in: "Stock In Entry",
  store_out: "Stock Out Entry",
};
