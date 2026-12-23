import { NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { parseLowStockThreshold, validateCategory } from "@/lib/server/catalog";
import { fail, handle, iso, num, readBody } from "@/lib/server/http";
import { availableStockMap } from "@/lib/server/entries";
import { actorName, fmtQty, logActivity } from "@/lib/server/activity";

export const runtime = "nodejs";

interface ItemDbRow {
  id: string;
  business_id: string;
  category_id: string | null;
  name: string;
  barcode: string;
  unit: string;
  opening_stock: string;
  low_stock_threshold: string | null;
  created_at: string | Date;
}

function serialize(i: ItemDbRow) {
  return {
    id: i.id,
    businessId: i.business_id,
    categoryId: i.category_id,
    name: i.name,
    barcode: i.barcode,
    unit: i.unit,
    openingStock: num(i.opening_stock),
    lowStockThreshold:
      i.low_stock_threshold === null ? null : num(i.low_stock_threshold),
    createdAt: iso(i.created_at),
  };
}

export const PATCH = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);

  const rows = await query<ItemDbRow>("select * from items where id = $1", [id]);
  const existing = rows[0];
  if (!existing) fail(404, "Item not found.");

  const name =
    body.name === undefined
      ? existing.name
      : typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : fail(400, "Enter an item name.");
  const categoryId =
    body.categoryId === undefined
      ? existing.category_id
      : typeof body.categoryId === "string" && body.categoryId
        ? body.categoryId
        : null;
  const barcode =
    body.barcode === undefined
      ? existing.barcode
      : typeof body.barcode === "string"
        ? body.barcode.trim()
        : fail(400, "Barcode must be text.");
  const unit =
    body.unit === undefined
      ? existing.unit
      : typeof body.unit === "string" && body.unit.trim()
        ? body.unit.trim()
        : fail(400, "Enter a unit.");

  const numeric = (key: string, current: string, label: string): number => {
    if (body[key] === undefined) return num(current);
    const n = typeof body[key] === "number" ? (body[key] as number) : Number(body[key]);
    if (!Number.isFinite(n) || n < 0) fail(400, `${label} cannot be negative.`);
    return n;
  };
  const openingStock = numeric("openingStock", existing.opening_stock, "Opening stock");
  const lowStockThreshold = parseLowStockThreshold(
    body.lowStockThreshold,
    existing.low_stock_threshold === null
      ? null
      : num(existing.low_stock_threshold)
  );

  await validateCategory(categoryId as string | null, existing.business_id);

  // What-changed summary for the activity log.
  const changes: string[] = [];
  if (existing.name !== name)
    changes.push(`Name: "${existing.name}" → "${name}"`);
  if (existing.category_id !== categoryId) {
    const catNames = await query<{ id: string; name: string }>(
      "select id, name from categories where id = any($1::text[])",
      [[existing.category_id, categoryId].filter(Boolean)]
    );
    const catName = (cid: string | null) =>
      cid ? catNames.find((c) => c.id === cid)?.name ?? "a category" : "no category";
    changes.push(
      `Category: ${catName(existing.category_id)} → ${catName(categoryId as string | null)}`
    );
  }
  if (existing.barcode !== barcode) changes.push("Barcode changed");
  if (existing.unit !== unit)
    changes.push(`Unit: ${existing.unit} → ${unit}`);
  if (num(existing.opening_stock) !== openingStock)
    changes.push(
      `Opening stock: ${fmtQty(num(existing.opening_stock))} → ${fmtQty(openingStock)}`
    );
  const oldThreshold =
    existing.low_stock_threshold === null
      ? null
      : num(existing.low_stock_threshold);
  if (oldThreshold !== lowStockThreshold)
    changes.push(
      `Low-stock alert: ${oldThreshold === null ? "off" : fmtQty(oldThreshold)} → ${
        lowStockThreshold === null ? "off" : fmtQty(lowStockThreshold)
      }`
    );

  let updated: ItemDbRow;
  try {
    updated = await withTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      existing.business_id,
    ]);
    // Lowering opening stock must not drive available stock below zero.
    if (openingStock !== num(existing.opening_stock)) {
      const available = (await availableStockMap(client, [id])).get(id) ?? 0;
      const after = available - num(existing.opening_stock) + openingStock;
      if (after < -1e-9) {
        fail(
          409,
          `This change would make stock of ${existing.name} go below zero. Fix the later entries first.`
        );
      }
    }
    const { rows: updatedRows } = await client.query(
      `update items set name=$1, category_id=$2, barcode=$3, unit=$4,
              opening_stock=$5, low_stock_threshold=$6
        where id=$7 returning *`,
      [name, categoryId, barcode, unit, openingStock, lowStockThreshold, id]
    );
    // Deleted concurrently after the read above: no edit happened, so
    // no activity row either (fail rolls the transaction back).
    if (!updatedRows.length) fail(404, "Item not found.");
    // Same transaction: if this log insert fails, the edit rolls back.
    await logActivity(client, user, {
      action: "item.edit",
      entityType: "item",
      entityId: id,
      entityLabel: name,
      businessId: existing.business_id,
      summary: `${actorName(user)} edited item "${existing.name}"`,
      detail: changes.length ? changes.join(" · ") : "Saved with no changes",
      metadata: {
        before: { name: existing.name, unit: existing.unit, openingStock: num(existing.opening_stock) },
        after: { name, unit, openingStock },
      },
    });
    return updatedRows[0] as ItemDbRow;
    });
  } catch (err) {
    // Item names are unique per business (case-insensitive index).
    if ((err as { code?: string })?.code === "23505") {
      fail(409, `An item named "${name}" already exists in this business.`);
    }
    throw err;
  }

  const item = serialize(updated);
  return NextResponse.json({ ok: true, value: item, item });
});

export const DELETE = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  // Check-then-delete in one transaction under the same per-business
  // advisory lock entry creation takes, so a concurrent entry using this
  // item serializes with the delete instead of racing it into an FK error.
  try {
    await withTransaction(async (client) => {
      const { rows } = await client.query(
        "select business_id, name, unit, opening_stock from items where id = $1",
        [id]
      );
      if (!rows.length) fail(404, "Item not found.");
      await client.query("select pg_advisory_xact_lock(hashtext($1))", [
        rows[0].business_id,
      ]);
      const { rows: used } = await client.query(
        "select 1 from entry_lines where item_id = $1 limit 1",
        [id]
      );
      if (used.length) {
        fail(409, "This item is used in past entries, so it cannot be deleted.");
      }
      await client.query("delete from items where id = $1", [id]);
      // Same transaction as the delete (snapshot taken above).
      await logActivity(client, user, {
        action: "item.delete",
        entityType: "item",
        entityId: id,
        entityLabel: rows[0].name,
        businessId: rows[0].business_id,
        summary: `${actorName(user)} deleted item "${rows[0].name}"`,
        detail: `Unit ${rows[0].unit} · opening stock ${fmtQty(num(rows[0].opening_stock))}`,
      });
    });
  } catch (err) {
    // Belt and braces: an FK violation here means an entry grabbed the
    // item concurrently — that is a conflict, not a server error.
    if ((err as { code?: string })?.code === "23503") {
      fail(409, "This item is used in past entries, so it cannot be deleted.");
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
});
