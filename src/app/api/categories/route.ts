import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody, reqString, uid } from "@/lib/server/http";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const name = reqString(body, "name", "Enter a category name.");

  const biz = await query("select id from businesses where id = $1", [businessId]);
  if (!biz.length) fail(400, "Business not found.");
  const dup = await query(
    "select id from categories where business_id = $1 and lower(name) = lower($2)",
    [businessId, name]
  );
  if (dup.length) fail(409, "This category already exists.");

  const category = { id: uid("cat"), businessId, name };
  await query(
    "insert into categories (id, business_id, name) values ($1, $2, $3)",
    [category.id, businessId, name]
  );
  return NextResponse.json({ ok: true, value: category, category }, { status: 201 });
});
