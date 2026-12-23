import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { parseLowStockThreshold } from "@/lib/server/catalog";
import {
  fail,
  handle,
  optString,
  readBody,
  reqNumber,
  reqString,
  uid,
} from "@/lib/server/http";
import {
  activityInsertSql,
  activityParams,
  actorName,
  fmtQty,
} from "@/lib/server/activity";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  const user = await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const name = reqString(body, "name", "Enter an item name.");
  const categoryId =
    typeof body.categoryId === "string" && body.categoryId ? body.categoryId : null;
  const barcode = optString(body, "barcode");
  const unit = optString(body, "unit", "Piece") || "Piece";
  const openingStock = body.openingStock === undefined ? 0 : reqNumber(body, "openingStock", "Opening stock cannot be negative.");
  const lowStockThreshold = parseLowStockThreshold(body.lowStockThreshold, null);

  const item = {
    id: uid("item"),
    businessId,
    categoryId,
    name,
    barcode,
    unit,
    openingStock,
    lowStockThreshold,
    createdAt: new Date().toISOString(),
    totalIn: 0,
    totalOut: 0,
    availableStock: openingStock,
  };
  // One hop on the happy path: business + category ownership checked
  // inside the insert; diagnose only when nothing was inserted.
  let inserted: unknown[];
  try {
    inserted = await query(
      `with inserted as (
         insert into items (id, business_id, category_id, name, barcode, unit, opening_stock, low_stock_threshold, created_at)
         select $1,$2,$3,$4,$5,$6,$7,$8,$9
          where exists (select 1 from businesses where id = $2)
            and ($3::text is null or exists (
                   select 1 from categories where id = $3 and business_id = $2))
         returning id
       ), logged as (${activityInsertSql(10, "inserted")})
       select id from inserted`,
      [
        item.id, businessId, categoryId, name, barcode, unit, openingStock,
        lowStockThreshold, item.createdAt,
        ...activityParams(user, {
          action: "item.create",
          entityType: "item",
          entityId: item.id,
          entityLabel: name,
          businessId,
          summary: `${actorName(user)} added item "${name}"`,
          detail: `Unit ${unit} · opening stock ${fmtQty(openingStock)}`,
          metadata: { unit, openingStock, categoryId },
        }),
      ]
    );
  } catch (err) {
    // Item names are unique per business (case-insensitive index).
    if ((err as { code?: string })?.code === "23505") {
      fail(409, `An item named "${name}" already exists in this business.`);
    }
    throw err;
  }
  if (!inserted.length) {
    const biz = await query("select id from businesses where id = $1", [businessId]);
    if (!biz.length) fail(400, "Business not found.");
    fail(400, "Category does not belong to this business.");
  }
  return NextResponse.json({ ok: true, value: item, item }, { status: 201 });
});
