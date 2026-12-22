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

  const category = { id: uid("cat"), businessId, name };
  // One hop on the happy path: insert only if the business exists and
  // the name is free; diagnose the failure only when nothing inserted.
  const inserted = await query(
    `insert into categories (id, business_id, name)
     select $1, $2, $3
      where exists (select 1 from businesses where id = $2)
        and not exists (select 1 from categories
                         where business_id = $2 and lower(name) = lower($3))
     returning id`,
    [category.id, businessId, name]
  );
  if (!inserted.length) {
    const biz = await query("select id from businesses where id = $1", [businessId]);
    if (!biz.length) fail(400, "Business not found.");
    fail(409, "This category already exists.");
  }
  return NextResponse.json({ ok: true, value: category, category }, { status: 201 });
});
