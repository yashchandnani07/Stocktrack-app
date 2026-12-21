import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { requireBusiness, validateCategory } from "@/lib/server/catalog";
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
  const purchasePrice = body.purchasePrice === undefined ? 0 : reqNumber(body, "purchasePrice", "Purchase price cannot be negative.");
  const salePrice = body.salePrice === undefined ? 0 : reqNumber(body, "salePrice", "Sale price cannot be negative.");

  await requireBusiness(businessId);
  await validateCategory(categoryId, businessId);

  const item = {
    id: uid("item"),
    businessId,
    categoryId,
    name,
    barcode,
    unit,
    openingStock,
    purchasePrice,
    salePrice,
    createdAt: new Date().toISOString(),
    totalIn: 0,
    totalOut: 0,
    availableStock: openingStock,
  };
  await query(
    `insert into items (id, business_id, category_id, name, barcode, unit, opening_stock, purchase_price, sale_price, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [item.id, businessId, categoryId, name, barcode, unit, openingStock, purchasePrice, salePrice, item.createdAt]
  );
  return NextResponse.json({ ok: true, value: item, item }, { status: 201 });
});
