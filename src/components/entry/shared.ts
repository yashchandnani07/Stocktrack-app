import type { EntryType } from "@/lib/types";

/** A line with its item details resolved, ready to render. */
export interface ResolvedLine {
  itemId: string;
  name: string;
  unit: string;
  qty: number;
  rate: number;
}

/** Soft pill colours per entry type. Red only for Store Out. */
export const TYPE_BADGE_CLASS: Record<EntryType, string> = {
  purchase: "bg-amber-soft text-amber",
  store_in: "bg-accent-soft text-accent",
  sale: "bg-accent-soft text-accent",
  store_out: "bg-danger-soft text-danger",
};

export const VOUCHER_TITLE: Record<EntryType, string> = {
  purchase: "Purchase Voucher",
  store_in: "Stock Receipt Voucher",
  sale: "Sales Bill",
  store_out: "Stock Issue Voucher",
};

export const PARTY_LABEL: Record<EntryType, string> = {
  purchase: "Supplier",
  store_in: "Party",
  sale: "Customer",
  store_out: "Party",
};
