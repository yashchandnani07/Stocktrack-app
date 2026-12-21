import { entryTotal } from "@/lib/store";
import type { AppState, Entry, Party, PartyType } from "@/lib/types";

export const PARTY_TYPE_LABEL: Record<PartyType, string> = {
  supplier: "Supplier",
  customer: "Customer",
  both: "Both",
};

export interface PartyStats {
  /** Sum of purchase entries with this party. */
  totalPurchase: number;
  /** Sum of sale entries with this party. */
  totalSale: number;
  /** All entries with this party (any type). */
  entryCount: number;
  /** ISO date of the most recent entry, or null. */
  lastEntryDate: string | null;
  /** This party's entries in the business, newest first. */
  entries: Entry[];
}

export function partyStats(
  state: AppState,
  businessId: string,
  partyId: string
): PartyStats {
  const entries = state.entries
    .filter((e) => e.businessId === businessId && e.partyId === partyId)
    .sort((a, b) => +new Date(b.date) - +new Date(a.date));

  let totalPurchase = 0;
  let totalSale = 0;
  for (const e of entries) {
    if (e.type === "purchase") totalPurchase += entryTotal(e);
    else if (e.type === "sale") totalSale += entryTotal(e);
  }

  return {
    totalPurchase,
    totalSale,
    entryCount: entries.length,
    lastEntryDate: entries[0]?.date ?? null,
    entries,
  };
}

/** Parties in the current business, A–Z. */
export function businessParties(state: AppState): Party[] {
  return state.parties
    .filter((p) => p.businessId === state.currentBusinessId)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}
