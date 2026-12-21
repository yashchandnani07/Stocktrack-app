import { NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import {
  assertItemNameFree,
  parseLowStockThreshold,
  validateCategory,
} from "@/lib/server/catalog";
import { fail, handle, iso, num, readBody } from "@/lib/server/http";
import { availableStockMap } from "@/lib/server/entries";

export const runtime = "nodejs";

interface ItemDbRow {
  id: string;
  business_id: string;
  category_id: string | null;
  name: string;
  barcode: string;
  unit: string;
  opening_stock: string;
  purchase_price: string;
  sale_price: string;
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
    purchasePrice: num(i.purchase_price),
    salePrice: num(i.sale_price),
    lowStockThreshold:
      i.low_stock_threshold === null ? null : num(i.low_stock_threshold),
    createdAt: iso(i.created_at),
  };
}

export const PATCH = handle(async (req, { params }) => {
  await requireOwner(req);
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
  const purchasePrice = numeric("purchasePrice", existing.purchase_price, "Purchase price");
  const salePrice = numeric("salePrice", existing.sale_price, "Sale price");
  const lowStockThreshold = parseLowStockThreshold(
    body.lowStockThreshold,
    existing.low_stock_threshold === null
      ? null
      : num(existing.low_stock_threshold)
  );

  await validateCategory(categoryId as string | null, existing.business_id);
  await assertItemNameFree(existing.business_id, name as string, id);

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
                opening_stock=$5, purchase_price=$6, sale_price=$7,
                low_stock_threshold=$8
          where id=$9 returning *`,
        [name, categoryId, barcode, unit, openingStock, purchasePrice, salePrice, lowStockThreshold, id]
      );
      return updatedRows[0] as ItemDbRow;
    });
  } catch (err) {
    // Race with a concurrent rename/create of the same name.
    if ((err as { code?: string })?.code === "23505") {
      fail(409, `An item named "${name}" already exists in this business.`);
    }
    throw err;
  }

  const item = serialize(updated);
  return NextResponse.json({ ok: true, value: item, item });
});

export const DELETE = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;
  // Check-then-delete in one transaction under the same per-business
  // advisory lock entry creation takes, so a concurrent entry using this
  // item serializes with the delete instead of racing it into an FK error.
  try {
    await withTransaction(async (client) => {
      const { rows } = await client.query(
        "select business_id from items where id = $1",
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
