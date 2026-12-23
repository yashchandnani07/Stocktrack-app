import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { requireBusiness } from "@/lib/server/catalog";
import { fail, handle, iso, readBody } from "@/lib/server/http";
import {
  activityInsertSql,
  activityParams,
  actorName,
} from "@/lib/server/activity";

export const runtime = "nodejs";

interface StaffRow {
  id: string;
  name: string;
  phone: string;
  role: string | null;
  business_id: string | null;
  added_on: string | Date;
}

function serialize(s: StaffRow) {
  return {
    id: s.id,
    name: s.name,
    phone: s.phone,
    role: s.role,
    businessId: s.business_id,
    addedOn: iso(s.added_on),
  };
}

export const PATCH = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);
  const rows = await query<StaffRow>("select * from staff where id = $1", [id]);
  const existing = rows[0];
  if (!existing) fail(404, "Staff member not found.");

  const name =
    body.name === undefined
      ? existing.name
      : typeof body.name === "string" && body.name.trim()
        ? body.name.trim()
        : fail(400, "Enter the staff member's name.");
  const phone =
    body.phone === undefined
      ? existing.phone
      : typeof body.phone === "string"
        ? body.phone.trim()
        : fail(400, "Phone must be text.");
  const role = body.role === undefined ? existing.role : body.role;
  if (role !== null && role !== "owner" && role !== "operator") {
    fail(400, "Role is not valid.");
  }
  // Only the existing owner row may carry the owner role.
  if (existing.role !== "owner" && role === "owner") {
    fail(400, "Only the owner can have the owner role.");
  }
  // The owner row must stay the owner row.
  if (existing.role === "owner" && role !== "owner") {
    fail(409, "The owner's role cannot be changed.");
  }
  const businessId =
    body.businessId === undefined
      ? existing.business_id
      : typeof body.businessId === "string" && body.businessId
        ? body.businessId
        : null;
  if (businessId) await requireBusiness(businessId as string);

  // What-changed summary for the activity log (role/warehouse changes
  // are the ones the owner most needs to see; phone value stays out).
  const roleLabel = (r: string | null) =>
    r === "operator" ? "operator" : r === "owner" ? "owner" : "no role";
  const changes: string[] = [];
  if (existing.name !== name)
    changes.push(`Name: "${existing.name}" → "${name}"`);
  if (existing.phone !== phone) changes.push("Phone changed");
  if (existing.role !== role)
    changes.push(`Role: ${roleLabel(existing.role)} → ${roleLabel(role as string | null)}`);
  if (existing.business_id !== businessId) {
    const names = await query<{ id: string; name: string }>(
      "select id, name from businesses where id = any($1::text[])",
      [[existing.business_id, businessId].filter(Boolean)]
    );
    const nameOf = (bid: string | null) =>
      bid ? names.find((b) => b.id === bid)?.name ?? bid : "no warehouse";
    changes.push(
      `Warehouse: ${nameOf(existing.business_id)} → ${nameOf(businessId as string | null)}`
    );
  }
  const updated = await query<StaffRow>(
    `with updated as (
       update staff set name=$1, phone=$2, role=$3, business_id=$4
        where id=$5 returning *
     ), logged as (${activityInsertSql(6, "updated")})
     select * from updated`,
    [
      name,
      phone,
      role,
      businessId,
      id,
      ...activityParams(user, {
        action: "staff.edit",
        entityType: "staff",
        entityId: id,
        entityLabel: name,
        businessId: (businessId as string | null) ?? existing.business_id,
        summary: `${actorName(user)} edited staff member "${existing.name}"`,
        detail: changes.length ? changes.join(" · ") : "Saved with no changes",
        metadata: {
          before: { name: existing.name, role: existing.role, businessId: existing.business_id },
          after: { name, role, businessId },
        },
      }),
    ]
  );
  const member = serialize(updated[0]);
  return NextResponse.json({ ok: true, value: member, staff: member });
});

export const DELETE = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  const rows = await query<StaffRow>("select * from staff where id = $1", [id]);
  const existing = rows[0];
  if (!existing) fail(404, "Staff member not found.");
  if (existing.role === "owner" || id === user.staffId) {
    fail(409, "The owner cannot be removed.");
  }
  await query(
    `with deleted as (
       delete from staff where id = $1 returning id
     ), logged as (${activityInsertSql(2, "deleted")})
     select id from deleted`,
    [
      id,
      ...activityParams(user, {
        action: "staff.delete",
        entityType: "staff",
        entityId: id,
        entityLabel: existing.name,
        businessId: existing.business_id,
        summary: `${actorName(user)} removed staff member "${existing.name}"`,
        detail: existing.role
          ? `Was ${existing.role === "operator" ? "an operator" : "the owner"}`
          : "Had no role assigned",
      }),
    ]
  );
  return NextResponse.json({ ok: true });
});
