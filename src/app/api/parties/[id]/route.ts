import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody } from "@/lib/server/http";

export const runtime = "nodejs";

const PARTY_TYPES = ["supplier", "customer", "both"];

interface PartyRow {
  id: string;
  business_id: string;
  name: string;
  phone: string;
  type: string;
}

export const PATCH = handle(async (req, { params }) => {
  await requireOwner(req);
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
  const type = body.type === undefined ? existing.type : body.type;
  if (typeof type !== "string" || !PARTY_TYPES.includes(type)) {
    fail(400, "Party type is not valid.");
  }

  await query("update parties set name=$1, phone=$2, type=$3 where id=$4", [
    name,
    phone,
    type,
    id,
  ]);
  const party = { id, businessId: existing.business_id, name, phone, type };
  return NextResponse.json({ ok: true, value: party, party });
});

export const DELETE = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;
  // Entries keep existing with party_id set null (FK).
  const rows = await query<{ id: string }>(
    "delete from parties where id = $1 returning id",
    [id]
  );
  if (!rows.length) fail(404, "Party not found.");
  return NextResponse.json({ ok: true });
});
