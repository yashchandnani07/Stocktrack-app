import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, optString, readBody, reqString, uid } from "@/lib/server/http";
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
  const name = reqString(body, "name", "Enter a party name.");
  const phone = optString(body, "phone");

  const party = { id: uid("party"), businessId, name, phone };
  const inserted = await query(
    `with inserted as (
       insert into parties (id, business_id, name, phone)
       select $1, $2, $3, $4
        where exists (select 1 from businesses where id = $2)
       returning id
     ), logged as (${activityInsertSql(5, "inserted")})
     select id from inserted`,
    [
      party.id,
      businessId,
      name,
      phone,
      ...activityParams(user, {
        action: "party.create",
        entityType: "party",
        entityId: party.id,
        entityLabel: name,
        businessId,
        summary: `${actorName(user)} added party "${name}"`,
      }),
    ]
  );
  if (!inserted.length) fail(400, "Business not found.");
  return NextResponse.json({ ok: true, value: party, party }, { status: 201 });
});
