import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { requireBusiness } from "@/lib/server/catalog";
import { fail, handle, optString, readBody, reqString, uid } from "@/lib/server/http";

export const runtime = "nodejs";

const PARTY_TYPES = ["supplier", "customer", "both"];

export const POST = handle(async (req) => {
  await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const name = reqString(body, "name", "Enter a party name.");
  const phone = optString(body, "phone");
  const type = typeof body.type === "string" ? body.type : "both";
  if (!PARTY_TYPES.includes(type)) fail(400, "Party type is not valid.");

  await requireBusiness(businessId);
  const party = { id: uid("party"), businessId, name, phone, type };
  await query(
    "insert into parties (id, business_id, name, phone, type) values ($1,$2,$3,$4,$5)",
    [party.id, businessId, name, phone, type]
  );
  return NextResponse.json({ ok: true, value: party, party }, { status: 201 });
});
