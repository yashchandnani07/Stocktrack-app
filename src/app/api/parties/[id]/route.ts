import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody } from "@/lib/server/http";
import {
  activityInsertSql,
  activityParams,
  actorName,
} from "@/lib/server/activity";

export const runtime = "nodejs";

interface PartyRow {
  id: string;
  business_id: string;
  name: string;
  phone: string;
}

export const PATCH = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);
  const rows = await query<PartyRow>("select * from parties where id = $1", [id]);
  const existing = rows[0];
  if (!existing) fail(404, "Party not found.");

  const name =
    body.name === undefined
      ? existing.name
      : typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : fail(400, "Enter a party name.");
  const phone =
    body.phone === undefined
      ? existing.phone
      : typeof body.phone === "string"
        ? body.phone.trim()
        : fail(400, "Phone must be text.");
  const changes: string[] = [];
  if (existing.name !== name)
    changes.push(`Name: "${existing.name}" → "${name}"`);
  // Phone value itself stays out of the log; only that it changed.
  if (existing.phone !== phone) changes.push("Phone changed");
  await query(
    `with updated as (
       update parties set name=$1, phone=$2 where id=$3 returning id
     ), logged as (${activityInsertSql(4, "updated")})
     select id from updated`,
    [
      name,
      phone,
      id,
      ...activityParams(user, {
        action: "party.edit",
        entityType: "party",
        entityId: id,
        entityLabel: name,
        businessId: existing.business_id,
        summary: `${actorName(user)} edited party "${existing.name}"`,
        detail: changes.length ? changes.join(" · ") : "Saved with no changes",
        metadata: { before: { name: existing.name }, after: { name } },
      }),
    ]
  );
  const party = { id, businessId: existing.business_id, name, phone };
  return NextResponse.json({ ok: true, value: party, party });
});

export const DELETE = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  // Entries keep existing with party_id set null (FK).
  const existing = await query<PartyRow>(
    "select * from parties where id = $1",
    [id]
  );
  if (!existing.length) fail(404, "Party not found.");
  const rows = await query<{ id: string }>(
    `with deleted as (
       delete from parties where id = $1 returning id
     ), logged as (${activityInsertSql(2, "deleted")})
     select id from deleted`,
    [
      id,
      ...activityParams(user, {
        action: "party.delete",
        entityType: "party",
        entityId: id,
        entityLabel: existing[0].name,
        businessId: existing[0].business_id,
        summary: `${actorName(user)} deleted party "${existing[0].name}"`,
      }),
    ]
  );
  if (!rows.length) fail(404, "Party not found.");
  return NextResponse.json({ ok: true });
});
