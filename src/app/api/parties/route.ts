import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, optString, readBody, reqString, uid } from "@/lib/server/http";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  await requireOwner(req);
  const body = await readBody(req);
  const businessId = reqString(body, "businessId", "Business is required.");
  const name = reqString(body, "name", "Enter a party name.");
  const phone = optString(body, "phone");

  const party = { id: uid("party"), businessId, name, phone };
  const inserted = await query(
    `insert into parties (id, business_id, name, phone)
     select $1, $2, $3, $4
      where exists (select 1 from businesses where id = $2)
     returning id`,
    [party.id, businessId, name, phone]
  );
  if (!inserted.length) fail(400, "Business not found.");
  return NextResponse.json({ ok: true, value: party, party }, { status: 201 });
});
