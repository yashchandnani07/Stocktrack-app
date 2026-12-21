import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody, reqString } from "@/lib/server/http";

export const runtime = "nodejs";

export const PATCH = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);
  const name = reqString(body, "name", "Enter a category name.");

  const rows = await query<{ business_id: string }>(
    "select business_id from categories where id = $1",
    [id]
  );
  if (!rows.length) fail(404, "Category not found.");
  const dup = await query(
    "select id from categories where business_id = $1 and lower(name) = lower($2) and id <> $3",
    [rows[0].business_id, name, id]
  );
  if (dup.length) fail(409, "This category already exists.");

  await query("update categories set name = $1 where id = $2", [name, id]);
  const category = { id, businessId: rows[0].business_id, name };
  return NextResponse.json({ ok: true, value: category, category });
});

export const DELETE = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;
  // Items in this category keep existing with category_id set null (FK).
  const rows = await query<{ id: string }>(
    "delete from categories where id = $1 returning id",
    [id]
  );
  if (!rows.length) fail(404, "Category not found.");
  return NextResponse.json({ ok: true });
});
