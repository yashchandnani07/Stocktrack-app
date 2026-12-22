import { NextResponse } from "next/server";
import { withTransaction } from "@/lib/server/db";
import { requireUser } from "@/lib/server/auth";
import { fail, handle, num, readBody, uid } from "@/lib/server/http";
import {
  availableStockMap,
  checkOversell,
  ENTRY_TYPES,
  fetchLineItems,
  NUMBER_PREFIX,
  parseLines,
  serializeEntry,
  type EntryRow,
} from "@/lib/server/entries";
import type { EntryType } from "@/lib/types";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  const user = await requireUser(req);
  const body = await readBody(req);
  const isStaff = user.role === "staff";

  const type = body.type as EntryType;
  if (!ENTRY_TYPES.includes(type)) fail(400, "Entry type is not valid.");
  if (isStaff && type !== "store_in" && type !== "store_out") {
    fail(403, "Staff can only do Stock In and Stock Out.");
  }
  if (isStaff && user.staffRole !== "operator") {
    fail(403, "No role assigned yet. Ask the owner to assign one.");
  }

  let businessId: string;
  if (isStaff) {
    if (!user.assignedBusinessId) {
      fail(403, "No warehouse assigned. Ask the owner to assign one.");
    }
    if (
      typeof body.businessId === "string" &&
      body.businessId &&
      body.businessId !== user.assignedBusinessId
    ) {
      fail(403, "Staff can only work in their assigned warehouse.", "forbidden");
    }
    businessId = user.assignedBusinessId as string;
  } else {
    if (typeof body.businessId !== "string" || !body.businessId) {
      fail(400, "Business is required.");
    }
    businessId = body.businessId as string;
  }

  const partyId =
    typeof body.partyId === "string" && body.partyId ? body.partyId : null;
  const lines = parseLines(body.lines);
  const note = typeof body.note === "string" ? body.note : "";
  const manualNumber =
    typeof body.number === "string" && body.number.trim()
      ? body.number.trim()
      : null;
  // Offline write-queue idempotency key (client-generated UUID).
  const clientId =
    typeof body.clientId === "string" && body.clientId.trim()
      ? body.clientId.trim()
      : null;
  if (clientId && clientId.length > 128) fail(400, "Client id is not valid.");

  let date = new Date().toISOString();
  if (typeof body.date === "string" && body.date) {
    const parsed = new Date(body.date);
    if (Number.isNaN(parsed.getTime())) fail(400, "Date is not valid.");
    // Device-recorded time is kept, but absurd future dates (clock skew on
    // a phone that queued offline) are clamped to now.
    date =
      parsed.getTime() > Date.now() + 24 * 60 * 60 * 1000
        ? new Date().toISOString()
        : parsed.toISOString();
  }

  // addedBy is always forced server-side; client-sent values are ignored.
  const addedBy = isStaff ? (user.staffName ?? user.displayName) : "Owner";

  const result = await withTransaction(async (client) => {
    // Serialize all entry writes for this business: counter increment,
    // oversell check and inserts happen atomically under this lock.
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [businessId]);

    // Idempotent retry: this clientId already synced -> return the existing
    // entry unchanged (stock counted once). Scoped to the same login; a
    // clientId belonging to someone else is a plain conflict, no data leak.
    if (clientId) {
      const existing = await client.query(
        "select * from entries where client_id = $1",
        [clientId]
      );
      if (existing.rows.length) {
        const row = existing.rows[0] as EntryRow & {
          added_by_user_id: string | null;
        };
        if (row.added_by_user_id !== user.id) {
          fail(409, "That entry already exists.", "duplicate");
        }
        const lineRows = await client.query(
          "select item_id, qty, rate from entry_lines where entry_id = $1 order by id",
          [row.id]
        );
        return {
          duplicate: true,
          entry: serializeEntry(
            row,
            lineRows.rows.map((l: { item_id: string; qty: string; rate: string }) => ({
              itemId: l.item_id,
              qty: num(l.qty),
              rate: num(l.rate),
            })),
            isStaff
          ),
        };
      }
    }

    const biz = await client.query("select id from businesses where id = $1", [
      businessId,
    ]);
    if (!biz.rows.length) fail(400, "Business not found.");

    if (partyId) {
      const party = await client.query(
        "select business_id from parties where id = $1",
        [partyId]
      );
      if (!party.rows.length || party.rows[0].business_id !== businessId) {
        fail(400, "Party does not belong to this business.");
      }
    }

    const items = await fetchLineItems(client, businessId, lines);

    // Staff rates are ignored and set from item prices server-side.
    const finalLines = lines.map((l) => {
      if (!isStaff) return l;
      const item = items.get(l.itemId);
      return {
        ...l,
        rate:
          type === "store_in"
            ? num(item?.purchase_price)
            : num(item?.sale_price),
      };
    });

    const available = await availableStockMap(
      client,
      [...items.keys()]
    );
    checkOversell(type, finalLines, items, available, isStaff);

    // Counter increment in the same transaction (also for manual numbers,
    // matching the previous store behaviour).
    const counter = await client.query(
      `insert into entry_counters (business_id, type, next_number) values ($1, $2, 2)
       on conflict (business_id, type)
       do update set next_number = entry_counters.next_number + 1
       returning next_number`,
      [businessId, type]
    );
    let autoNumber = `${NUMBER_PREFIX[type]}${counter.rows[0].next_number - 1}`;
    if (!manualNumber) {
      // A past manual number may have taken this auto number; skip ahead.
      for (;;) {
        const dup = await client.query(
          "select id from entries where business_id=$1 and type=$2 and number=$3",
          [businessId, type, autoNumber]
        );
        if (!dup.rows.length) break;
        const next = await client.query(
          `update entry_counters set next_number = next_number + 1
            where business_id=$1 and type=$2 returning next_number`,
          [businessId, type]
        );
        autoNumber = `${NUMBER_PREFIX[type]}${next.rows[0].next_number - 1}`;
      }
    }
    const number = manualNumber ?? autoNumber;

    if (manualNumber) {
      const dup = await client.query(
        "select id from entries where business_id=$1 and type=$2 and number=$3",
        [businessId, type, manualNumber]
      );
      if (dup.rows.length) fail(409, `Entry number ${manualNumber} is already used.`);
    }

    const id = uid("entry");
    const inserted = await client.query(
      `insert into entries (id, business_id, type, number, date, party_id, added_by, added_by_user_id, note, client_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [id, businessId, type, number, date, partyId, addedBy, user.id, note, clientId]
    );
    for (const l of finalLines) {
      await client.query(
        "insert into entry_lines (entry_id, item_id, qty, rate) values ($1,$2,$3,$4)",
        [id, l.itemId, l.qty, l.rate]
      );
    }
    return {
      duplicate: false,
      entry: serializeEntry(inserted.rows[0] as EntryRow, finalLines, isStaff),
    };
  });

  return NextResponse.json(
    { ok: true, value: result.entry, entry: result.entry, duplicate: result.duplicate },
    { status: result.duplicate ? 200 : 201 }
  );
});
