import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import {
  fail,
  handle,
  optString,
  readBody,
  reqNumber,
  reqString,
  uid,
} from "@/lib/server/http";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const name = reqString(body, "name", "Enter an item name.");
  const categoryId =
    typeof body.categoryId === "string" && body.categoryId ? body.categoryId : null;
  const barcode = optString(body, "barcode");
  const unit = optString(body, "unit", "Piece") || "Piece";
  const openingStock = body.openingStock === undefined ? 0 : reqNumber(body, "openingStock", "Opening stock cannot be negative.");

  const item = {
    id: uid("item"),
    businessId,
    categoryId,
    name,
    barcode,
    unit,
    openingStock,
    createdAt: new Date().toISOString(),
    totalIn: 0,
    totalOut: 0,
    availableStock: openingStock,
  };
  // One hop on the happy path: business + category ownership checked
  // inside the insert; diagnose only when nothing was inserted.
  const inserted = await query(
    `insert into items (id, business_id, category_id, name, barcode, unit, opening_stock, created_at)
     select $1,$2,$3,$4,$5,$6,$7,$8
      where exists (select 1 from businesses where id = $2)
        and ($3::text is null or exists (
               select 1 from categories where id = $3 and business_id = $2))
     returning id`,
    [item.id, businessId, categoryId, name, barcode, unit, openingStock, item.createdAt]
  );
  if (!inserted.length) {
    const biz = await query("select id from businesses where id = $1", [businessId]);
    if (!biz.length) fail(400, "Business not found.");
    fail(400, "Category does not belong to this business.");
  }
  return NextResponse.json({ ok: true, value: item, item }, { status: 201 });
});
