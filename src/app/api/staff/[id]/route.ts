import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { requireBusiness } from "@/lib/server/catalog";
import { fail, handle, iso, readBody } from "@/lib/server/http";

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
  await requireOwner(req);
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

  const updated = await query<StaffRow>(
    "update staff set name=$1, phone=$2, role=$3, business_id=$4 where id=$5 returning *",
    [name, phone, role, businessId, id]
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
  await query("delete from staff where id = $1", [id]);
  return NextResponse.json({ ok: true });
});
