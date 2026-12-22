import { NextResponse } from "next/server";
import { requireOwner } from "@/lib/server/auth";
import { query } from "@/lib/server/db";
import { fail, handle, iso, num } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/items/[id]/detail?warehouse=<businessId|all>&from=<ISO>&to=<ISO>&limit=<n>
 *
 * Owner-only item stock detail: summary + entries with the running
 * available-after-entry balance. Staff get 403 before any data is read
 * (requireOwner), so no inventory quantity ever reaches a staff session.
 *
 * An item row belongs to one warehouse; the same product in GD and Glow
 * is two same-name rows. `warehouse=all` (default: the item's own
 * warehouse) combines same-name rows across warehouses.
 *
 * Period semantics match src/lib/itemDetail.ts: opening = balance just
 * before `from`, totals inside [from, to], remaining = period-end
 * balance, availableAfter = true running balance after that entry.
 * The client sends from/to computed in its own timezone.
 */

const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

interface ItemRow {
  id: string;
  business_id: string;
  name: string;
  unit: string;
  opening_stock: string;
}

interface EntryRow {
  entry_id: string;
  business_id: string;
  business_name: string;
  type: "store_in" | "store_out";
  number: string;
  date: string | Date;
  added_by: string;
  qty: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export const GET = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;
  const url = new URL(req.url);

  const baseRows = await query<ItemRow>(
    "select id, business_id, name, unit, opening_stock from items where id = $1",
    [id]
  );
  const base = baseRows[0];
  if (!base) fail(404, "Item not found.");

  const warehouseParam = url.searchParams.get("warehouse");
  const warehouseId =
    warehouseParam === null || warehouseParam === ""
      ? base.business_id
      : warehouseParam === "all"
        ? null
        : warehouseParam;

  if (warehouseId !== null) {
    const biz = await query<{ id: string }>(
      "select id from businesses where id = $1",
      [warehouseId]
    );
    if (!biz[0]) fail(400, "Unknown warehouse.");
  }

  const parseDate = (key: string): number | null => {
    const v = url.searchParams.get(key);
    if (!v) return null;
    const t = new Date(v).getTime();
    if (!Number.isFinite(t)) fail(400, `Invalid ${key} date.`);
    return t;
  };
  const fromMs = parseDate("from");
  const toMs = parseDate("to");

  const limitParam = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(limitParam) && limitParam > 0
    ? Math.min(Math.floor(limitParam), MAX_LIMIT)
    : DEFAULT_LIMIT;

  // Same-name item rows (exact name, case-insensitive), optionally
  // restricted to one warehouse.
  const items = await query<ItemRow>(
    `select id, business_id, name, unit, opening_stock
       from items
      where lower(btrim(name)) = lower(btrim($1))
        and ($2::text is null or business_id = $2)`,
    [base.name, warehouseId]
  );
  const itemIds = items.map((i) => i.id);
  const openingStock = items.reduce((s, i) => s + num(i.opening_stock), 0);

  const rows = itemIds.length
    ? await query<EntryRow>(
        `select e.id as entry_id, e.business_id, b.name as business_name,
                e.type, e.number, e.date, e.added_by, sum(l.qty) as qty
           from entry_lines l
           join entries e on e.id = l.entry_id
           join businesses b on b.id = e.business_id
          where l.item_id in (
                  select id from items
                   where lower(btrim(name)) = lower(btrim($1))
                     and ($2::text is null or business_id = $2)
                )
          group by e.id, b.name
          order by e.date asc, e.id asc`,
        [base.name, warehouseId]
      )
    : [];

  let balance = openingStock;
  let opening = openingStock;
  let totalIn = 0;
  let totalOut = 0;
  const entries: Record<string, unknown>[] = [];

  for (const r of rows) {
    const qty = num(r.qty);
    balance = round2(balance + (r.type === "store_in" ? qty : -qty));
    const at = new Date(r.date).getTime();
    if (fromMs !== null && at < fromMs) {
      opening = balance;
      continue;
    }
    if (toMs !== null && at > toMs) continue;
    if (r.type === "store_in") totalIn = round2(totalIn + qty);
    else totalOut = round2(totalOut + qty);
    entries.push({
      entryId: r.entry_id,
      businessId: r.business_id,
      businessName: r.business_name,
      type: r.type,
      number: r.number,
      date: iso(r.date),
      addedBy: r.added_by,
      qty,
      availableAfter: balance,
    });
  }

  entries.reverse(); // newest first
  const truncated = entries.length > limit;

  return NextResponse.json({
    baseItemId: base.id,
    name: base.name,
    unit: base.unit,
    itemIds,
    opening: round2(opening),
    totalIn,
    totalOut,
    remaining: round2(opening + totalIn - totalOut),
    entries: truncated ? entries.slice(0, limit) : entries,
    truncated,
  });
});
