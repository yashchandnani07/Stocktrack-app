import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { handle, optString, readBody, reqString, uid } from "@/lib/server/http";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  await requireOwner(req);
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
    "insert into staff (id, name, phone, role, business_id, added_on) values ($1,$2,$3,null,null,$4)",
    [member.id, name, phone, member.addedOn]
  );
  return NextResponse.json({ ok: true, value: member, staff: member }, { status: 201 });
});
