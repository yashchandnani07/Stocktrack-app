import type { PoolClient } from "@neondatabase/serverless";
import { fail, iso, num } from "./http";
import type { EntryCheckSummary, EntryType } from "@/lib/types";

export const ENTRY_TYPES: EntryType[] = ["store_in", "store_out"];

export const NUMBER_PREFIX: Record<EntryType, string> = {
  store_in: "IN",
  store_out: "OUT",
};

export function direction(type: EntryType): 1 | -1 {
  return type === "store_in" ? 1 : -1;
}

export interface LineInput {
  itemId: string;
  qty: number;
}

export interface ItemRow {
  id: string;
  business_id: string;
  name: string;
  unit: string;
  opening_stock: string;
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
    if (!itemId) fail(400, "One of the items is missing.");
    if (!Number.isFinite(qty) || qty <= 0) {
      fail(400, "Enter a quantity greater than zero for every item.");
    }
    return { itemId, qty };
  });
}

export interface ValidatedItems {
  items: Map<string, ItemRow>;
  available: Map<string, number>;
}

interface ItemJsonRow {
  id: string;
  business_id: string;
  name: string;
  unit: string;
  opening_stock: number;
  available: number;
}

function itemsFromJson(raw: unknown): ValidatedItems {
  const rows = (Array.isArray(raw) ? raw : []) as ItemJsonRow[];
  return {
    items: new Map(
      rows.map((r) => [
        r.id,
        {
          id: r.id,
          business_id: r.business_id,
          name: r.name,
          unit: r.unit,
          opening_stock: String(r.opening_stock),
        },
      ])
    ),
    available: new Map(rows.map((r) => [r.id, num(r.available)])),
  };
}

/**
 * SQL fragment: the given items with available stock as one JSON array.
 * $itemIds / $excludeEntryId are placeholder numbers in the outer query.
 * Available = opening + store_in − store_out, optionally excluding one
 * entry (edit checks). Call inside the transaction, after the advisory
 * lock, so the numbers cannot move under the checks.
 */
function itemsJsonSql(itemIdsParam: number, excludeEntryParam: number | null) {
  const exclude =
    excludeEntryParam === null
      ? ""
      : ` and ($${excludeEntryParam}::text is null or e.id <> $${excludeEntryParam})`;
  return `(select coalesce(json_agg(row_to_json(t)), '[]'::json) from (
     select i.id, i.business_id, i.name, i.unit, i.opening_stock,
            i.opening_stock
              + coalesce(sum(case when e.type = 'store_in' then l.qty end), 0)
              - coalesce(sum(case when e.type = 'store_out' then l.qty end), 0)
              as available
       from items i
       left join entry_lines l on l.item_id = i.id
       left join entries e on e.id = l.entry_id${exclude}
      where i.id = any($${itemIdsParam}::text[])
      group by i.id
   ) t)`;
}

/** Verify every line item exists and belongs to the business. */
export function requireLineItems(
  validated: ValidatedItems,
  businessId: string,
  lines: LineInput[]
): void {
  for (const id of new Set(lines.map((l) => l.itemId))) {
    const item = validated.items.get(id);
    if (!item || item.business_id !== businessId) {
      fail(400, "One of the items does not belong to this business.");
    }
  }
}

export interface CreateValidation extends ValidatedItems {
  businessOk: boolean;
  /** Warehouse name snapshot for the activity log (null if no business). */
  businessName: string | null;
  partyOk: boolean;
  partyName: string | null;
  /** Current counter value (next auto number before skip-ahead), or null. */
  counterNext: number | null;
  /** First free auto number at/after the counter (skip-ahead resolved). */
  autoNext: number;
  manualDup: boolean;
  /** Existing entry for this offline clientId, if it already synced. */
  existingClientEntry: (EntryRow & { added_by_user_id: string | null }) | null;
  existingClientLines: LineInput[];
}

/**
 * Everything entry-create validation needs, in ONE query (was: business
 * probe + party probe + items fetch + stock aggregate + counter read +
 * duplicate-probe loop). Must run after the per-business advisory lock.
 */
export async function validateEntryCreate(
  client: PoolClient,
  args: {
    businessId: string;
    type: EntryType;
    partyId: string | null;
    manualNumber: string | null;
    itemIds: string[];
    /** Offline write-queue idempotency key, if the client sent one. */
    clientId?: string | null;
  }
): Promise<CreateValidation> {
  const prefix = NUMBER_PREFIX[args.type];
  const { rows } = await client.query(
    `select
       exists(select 1 from businesses where id = $1) as business_ok,
       (select name from businesses where id = $1) as business_name,
       ($2::text is null or exists(
          select 1 from parties where id = $2 and business_id = $1
        )) as party_ok,
       (select name from parties where id = $2 and business_id = $1) as party_name,
       (select next_number from entry_counters
         where business_id = $1 and type = $3) as counter_next,
       (select min(g.n)
          from generate_series(
                 coalesce((select next_number from entry_counters
                            where business_id = $1 and type = $3), 1),
                 coalesce((select next_number from entry_counters
                            where business_id = $1 and type = $3), 1) + 10000
               ) g(n)
         where not exists (
                 select 1 from entries e
                  where e.business_id = $1 and e.type = $3
                    and e.number = $4 || g.n
               )) as auto_next,
       ($5::text is not null and exists(
          select 1 from entries
           where business_id = $1 and type = $3 and number = $5
        )) as manual_dup,
       ${itemsJsonSql(6, null)} as items,
       (select row_to_json(e) from entries e where e.client_id = $7) as existing_entry,
       (select coalesce(json_agg(json_build_object(
                  'itemId', l.item_id, 'qty', l.qty) order by l.id), '[]'::json)
          from entry_lines l
          join entries e on e.id = l.entry_id
         where e.client_id = $7) as existing_lines`,
    [
      args.businessId,
      args.partyId,
      args.type,
      prefix,
      args.manualNumber,
      args.itemIds,
      args.clientId ?? null,
    ]
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    businessOk: row.business_ok === true,
    businessName: (row.business_name as string | null) ?? null,
    partyOk: row.party_ok === true,
    partyName: (row.party_name as string | null) ?? null,
    counterNext:
      row.counter_next === null || row.counter_next === undefined
        ? null
        : Number(row.counter_next),
    autoNext: Number(row.auto_next),
    manualDup: row.manual_dup === true,
    existingClientEntry:
      (row.existing_entry as CreateValidation["existingClientEntry"]) ?? null,
    existingClientLines: (
      (row.existing_lines as { itemId: string; qty: string | number }[]) ?? []
    ).map((l) => ({ itemId: l.itemId, qty: num(l.qty) })),
    ...itemsFromJson(row.items),
  };
}

export interface EditValidation extends ValidatedItems {
  partyOk: boolean;
  partyName: string | null;
  /** Another entry already uses (business, type, number). */
  dup: boolean;
}

/**
 * Entry-edit validation in ONE query: party ownership, number clash,
 * line items + stock excluding the entry being edited. $itemIds should
 * include items from both the old and new lines (negative-stock guard).
 */
export async function validateEntryEdit(
  client: PoolClient,
  args: {
    businessId: string;
    entryId: string;
    type: EntryType;
    number: string;
    partyId: string | null;
    itemIds: string[];
  }
): Promise<EditValidation> {
  const { rows } = await client.query(
    `select
       ($2::text is null or exists(
          select 1 from parties where id = $2 and business_id = $1
        )) as party_ok,
       (select name from parties where id = $2 and business_id = $1) as party_name,
       exists(
         select 1 from entries
          where business_id = $1 and type = $3 and number = $4 and id <> $5
       ) as dup,
       ${itemsJsonSql(6, 5)} as items`,
    [args.businessId, args.partyId, args.type, args.number, args.entryId, args.itemIds]
  );
  const row = rows[0] as Record<string, unknown>;
  return {
    partyOk: row.party_ok === true,
    partyName: (row.party_name as string | null) ?? null,
    dup: row.dup === true,
    ...itemsFromJson(row.items),
  };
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
              + coalesce(sum(case when e.type = 'store_in' then l.qty end), 0)
              - coalesce(sum(case when e.type = 'store_out' then l.qty end), 0)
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
  /** Latest transfer-check summaries by entry id (bootstrap only). */
  checks?: Map<string, EntryCheckSummary>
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
    })),
    addedBy: row.added_by,
    note: row.note ?? "",
    // Stock Out only: latest check summary, or null = not checked.
    // Omitted entirely when the caller has no check data (entry
    // create/edit responses), so the client keeps its known summary.
    ...(checks && row.type === "store_out"
      ? { check: checks.get(row.id) ?? null }
      : {}),
  };
}
