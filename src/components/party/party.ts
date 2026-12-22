import { entryQtyTotal } from "@/lib/store";
import type { AppState, Entry, Party } from "@/lib/types";

export interface PartyStats {
  /** Total quantity that came in with this party (Stock In). */
  qtyIn: number;
  /** Total quantity that went out with this party (Stock Out). */
  qtyOut: number;
  /** All entries with this party. */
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

  let qtyIn = 0;
  let qtyOut = 0;
  for (const e of entries) {
    if (e.type === "store_in") qtyIn += entryQtyTotal(e);
    else qtyOut += entryQtyTotal(e);
  }

  return {
    qtyIn,
    qtyOut,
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
