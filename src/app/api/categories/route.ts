import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody, reqString, uid } from "@/lib/server/http";
import {
  activityInsertSql,
  activityParams,
  actorName,
} from "@/lib/server/activity";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  const user = await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const name = reqString(body, "name", "Enter a category name.");

  const category = { id: uid("cat"), businessId, name };
  // One hop on the happy path: insert only if the business exists and
  // the name is free; diagnose the failure only when nothing inserted.
  const inserted = await query(
    `with inserted as (
       insert into categories (id, business_id, name)
       select $1, $2, $3
        where exists (select 1 from businesses where id = $2)
          and not exists (select 1 from categories
                           where business_id = $2 and lower(name) = lower($3))
       returning id
     ), logged as (${activityInsertSql(4, "inserted")})
     select id from inserted`,
    [
      category.id,
      businessId,
      name,
      ...activityParams(user, {
        action: "category.create",
        entityType: "category",
        entityId: category.id,
        entityLabel: name,
        businessId,
        summary: `${actorName(user)} added category "${name}"`,
      }),
    ]
  );
  if (!inserted.length) {
    const biz = await query("select id from businesses where id = $1", [businessId]);
    if (!biz.length) fail(400, "Business not found.");
    fail(409, "This category already exists.");
  }
  return NextResponse.json({ ok: true, value: category, category }, { status: 201 });
});
