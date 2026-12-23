import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { handle, optString, readBody, reqString, uid } from "@/lib/server/http";
import {
  activityInsertSql,
  activityParams,
  actorName,
} from "@/lib/server/activity";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  const user = await requireOwner(req);
  const body = await readBody(req);
  const name = reqString(body, "name", "Enter the staff member's name.");
  const phone = optString(body, "phone");
  const member = {
    id: uid("staff"),
    name,
    phone,
    role: null as string | null,
    businessId: null as string | null,
    addedOn: new Date().toISOString(),
  };
  await query(
    `with inserted as (
       insert into staff (id, name, phone, role, business_id, added_on)
       values ($1,$2,$3,null,null,$4) returning id
     ), logged as (${activityInsertSql(5, "inserted")})
     select id from inserted`,
    [
      member.id,
      name,
      phone,
      member.addedOn,
      ...activityParams(user, {
        action: "staff.create",
        entityType: "staff",
        entityId: member.id,
        entityLabel: name,
        summary: `${actorName(user)} added staff member "${name}"`,
        detail: "No role or warehouse assigned yet",
      }),
    ]
  );
  return NextResponse.json({ ok: true, value: member, staff: member }, { status: 201 });
});
