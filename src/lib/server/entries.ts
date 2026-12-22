import type { PoolClient } from "@neondatabase/serverless";
import { fail, iso, num } from "./http";
import type { EntryType } from "@/lib/types";

export const ENTRY_TYPES: EntryType[] = [
  "purchase",
  "store_in",
  "sale",
  "store_out",
];

export const NUMBER_PREFIX: Record<EntryType, string> = {
  purchase: "P",
  store_in: "IN",
  sale: "S",
  store_out: "OUT",
};

export function direction(type: EntryType): 1 | -1 {
  return type === "purchase" || type === "store_in" ? 1 : -1;
}

export interface LineInput {
  itemId: string;
  qty: number;
  rate: number;
}

export interface ItemRow {
  id: string;
  business_id: string;
  name: string;
  unit: string;
  opening_stock: string;
  purchase_price: string;
  sale_price: string;
}

/** Parse + basic-validate the lines array from a request body. */
export function parseLines(raw: unknown): LineInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail(400, "Add at least one item.");
  }
  return (raw as unknown[]).map((l) => {
    const line = (l ?? {}) as Record<string, unknown>;
    const itemId = typeof line.itemId === "string" ? line.itemId : "";
    const qty = typeof line.qty === "number" ? line.qty : Number(line.qty);
    const rate =
      line.rate === undefined || line.rate === null
        ? 0
        : typeof line.rate === "number"
          ? line.rate
          : Number(line.rate);
    if (!itemId) fail(400, "One of the items is missing.");
    if (!Number.isFinite(qty) || qty <= 0) {
      fail(400, "Enter a quantity greater than zero for every item.");
    }
    if (!Number.isFinite(rate) || rate < 0) {
      fail(400, "Rate cannot be negative.");
    }
    return { itemId, qty, rate };
  });
}

/**
 * Fetch the line items inside the transaction and verify they all belong to
 * the business. Returns a map by item id.
 */
export async function fetchLineItems(
  client: PoolClient,
  businessId: string,
  lines: LineInput[]
): Promise<Map<string, ItemRow>> {
  const ids = [...new Set(lines.map((l) => l.itemId))];
  const { rows } = await client.query(
    `select id, business_id, name, unit, opening_stock, purchase_price, sale_price
       from items where id = any($1::text[])`,
    [ids]
  );
  const map = new Map<string, ItemRow>(
    (rows as ItemRow[]).map((r) => [r.id, r])
  );
  for (const id of ids) {
    const item = map.get(id);
    if (!item || item.business_id !== businessId) {
      fail(400, "One of the items does not belong to this business.");
    }
  }
  return map;
}

/**
 * Available stock per item id, computed from opening stock + all entry lines,
 * optionally excluding one entry (for edit/delete checks). Call inside the
 * transaction, after taking the per-business advisory lock.
 */
export async function availableStockMap(
  client: PoolClient,
  itemIds: string[],
  excludeEntryId?: string
): Promise<Map<string, number>> {
  if (!itemIds.length) return new Map();
  const { rows } = await client.query(
    `select i.id,
            i.opening_stock
              + coalesce(sum(case when e.type in ('purchase','store_in') then l.qty end), 0)
              - coalesce(sum(case when e.type in ('sale','store_out') then l.qty end), 0)
              as available
       from items i
       left join entry_lines l on l.item_id = i.id
       left join entries e on e.id = l.entry_id
        and ($2::text is null or e.id <> $2)
      where i.id = any($1::text[])
      group by i.id, i.opening_stock`,
    [itemIds, excludeEntryId ?? null]
  );
  return new Map(
    (rows as { id: string; available: string }[]).map((r) => [
      r.id,
      num(r.available),
    ])
  );
}

/**
 * Oversell guard for stock-out entry types. Aggregates duplicate lines.
 * Staff never see the available quantity, even in errors.
 */
export function checkOversell(
  type: EntryType,
  lines: LineInput[],
  items: Map<string, ItemRow>,
  available: Map<string, number>,
  isStaff: boolean
): void {
  if (direction(type) !== -1) return;
  const wanted = new Map<string, number>();
  for (const l of lines) wanted.set(l.itemId, (wanted.get(l.itemId) ?? 0) + l.qty);
  for (const [itemId, qty] of wanted) {
    const avail = available.get(itemId) ?? 0;
    if (qty > avail + 1e-9) {
      const item = items.get(itemId);
      if (isStaff) {
        // Staff-safe: no available quantity, in message or details.
        fail(
          409,
          `Not enough stock of ${item?.name}. Please check the quantity or ask the owner.`,
          "oversell",
          { itemId }
        );
      }
      fail(
        409,
        `Only ${avail} ${item?.unit ?? "Piece"} of ${item?.name} in stock.`,
        "oversell",
        { itemId, available: avail, requested: qty }
      );
    }
  }
}

export interface EntryRow {
  id: string;
  business_id: string;
  type: EntryType;
  number: string;
  date: string | Date;
  party_id: string | null;
  added_by: string;
  note: string;
  client_id?: string | null;
}

export function serializeEntry(
  row: EntryRow,
  lines: LineInput[],
  hideRates = false
) {
  return {
    id: row.id,
    businessId: row.business_id,
    type: row.type,
    number: row.number,
    date: iso(row.date),
    partyId: row.party_id,
    lines: lines.map((l) => ({
      itemId: l.itemId,
      qty: num(l.qty),
      rate: hideRates ? 0 : num(l.rate),
    })),
    addedBy: row.added_by,
    note: row.note ?? "",
  };
}
