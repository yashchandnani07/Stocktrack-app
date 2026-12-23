import { NextResponse } from "next/server";
import { withTransaction } from "@/lib/server/db";
import { requireUser } from "@/lib/server/auth";
import { fail, handle, readBody, uid } from "@/lib/server/http";
import {
  checkOversell,
  ENTRY_TYPES,
  NUMBER_PREFIX,
  parseLines,
  requireLineItems,
  serializeEntry,
  validateEntryCreate,
  type EntryRow,
} from "@/lib/server/entries";
import type { EntryType } from "@/lib/types";
import {
  actorName,
  entryCountText,
  entryLinesText,
  logActivity,
} from "@/lib/server/activity";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  const user = await requireUser(req);
  const body = await readBody(req);
  const isStaff = user.role === "staff";

  const type = body.type as EntryType;
  if (!ENTRY_TYPES.includes(type)) fail(400, "Entry type is not valid.");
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
    // Device-recorded time is kept, but absurd future dates (clock skew
    // on a phone that queued offline) are clamped to now.
    date =
      parsed.getTime() > Date.now() + 24 * 60 * 60 * 1000
        ? new Date().toISOString()
        : parsed.toISOString();
  }

  // addedBy is always forced server-side; client-sent values are ignored.
  const addedBy = isStaff ? (user.staffName ?? user.displayName) : "Owner";
  const itemIds = [...new Set(lines.map((l) => l.itemId))];

  // Transaction hops: begin -> advisory lock -> ONE validation query ->
  // ONE write statement (counter + entry + all lines) -> commit.
  // (Previously ~9+N sequential hops; see docs/phase4-speed-plan.md.)
  const { entry, nextNumber, duplicate } = await withTransaction(async (client) => {
    // Serialize all entry writes for this business: counter, oversell
    // check and inserts happen atomically under this lock.
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [businessId]);

    const v = await validateEntryCreate(client, {
      businessId,
      type,
      partyId,
      manualNumber,
      itemIds,
      clientId,
    });
    // Idempotent retry: this clientId already synced -> return the
    // existing entry unchanged (stock counted once). Scoped to the same
    // login; another login's clientId is a plain conflict, no data leak.
    // (Checked inside the one validation query, after the lock.)
    if (clientId && v.existingClientEntry) {
      if (v.existingClientEntry.added_by_user_id !== user.id) {
        fail(409, "That entry already exists.", "duplicate");
      }
      return {
        duplicate: true,
        entry: serializeEntry(v.existingClientEntry, v.existingClientLines),
        nextNumber: v.counterNext ?? 1,
      };
    }
    if (!v.businessOk) fail(400, "Business not found.");
    if (!v.partyOk) fail(400, "Party does not belong to this business.");
    requireLineItems(v, businessId, lines);
    checkOversell(type, lines, v.items, v.available, isStaff);
    if (manualNumber && v.manualDup) {
      fail(409, `Entry number ${manualNumber} is already used.`);
    }

    // Auto numbers skip ahead past any a past manual entry took
    // (resolved in the validation query). The counter always advances:
    // to autoNext+1 for auto numbers, by one for manual numbers —
    // same end state as the old increment-then-probe loop.
    const number = manualNumber ?? `${NUMBER_PREFIX[type]}${v.autoNext}`;
    const finalNext = manualNumber
      ? (v.counterNext ?? 1) + 1
      : v.autoNext + 1;

    const id = uid("entry");
    const written = await client.query(
      `with counter as (
         insert into entry_counters (business_id, type, next_number)
         values ($1, $2, $3)
         on conflict (business_id, type)
         do update set next_number = $3
         returning next_number
       ), entry as (
         insert into entries
           (id, business_id, type, number, date, party_id, added_by,
            added_by_user_id, note, client_id)
         values ($4, $1, $2, $5, $6, $7, $8, $9, $10, $13)
         returning *
       ), inserted_lines as (
         insert into entry_lines (entry_id, item_id, qty)
         select entry.id, unnest($11::text[]), unnest($12::numeric[])
           from entry
         returning entry_id
       )
       select (select row_to_json(entry) from entry) as entry,
              (select next_number from counter) as next_number,
              (select count(*)::int from inserted_lines) as line_count`,
      [
        businessId,
        type,
        finalNext,
        id,
        number,
        date,
        partyId,
        addedBy,
        user.id,
        note,
        lines.map((l) => l.itemId),
        lines.map((l) => l.qty),
        clientId,
      ]
    );
    const row = written.rows[0] as {
      entry: EntryRow;
      next_number: number;
    };
    // Activity log, same transaction as the entry write: a logging
    // failure rolls the entry back. (The idempotent-duplicate path
    // above returns earlier and is NOT logged again — no new entry
    // was created.) Log time is server time, even for an offline
    // entry whose own date is in the past; that date is kept in
    // metadata.
    const counts = entryCountText(lines);
    const warehouse = v.businessName ?? businessId;
    await logActivity(client, user, {
      action: type === "store_in" ? "entry.stock_in" : "entry.stock_out",
      entityType: "entry",
      entityId: id,
      entityLabel: number,
      businessId,
      businessName: v.businessName,
      summary:
        `${actorName(user)} ${type === "store_in" ? "stocked in" : "stocked out"}` +
        ` · ${warehouse} · ${number} · ${counts.text}`,
      detail: [
        v.partyName ? `Party: ${v.partyName}` : null,
        entryLinesText(lines, (itemId) => v.items.get(itemId)?.name),
        note ? `Note: ${note}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      metadata: {
        entryType: type,
        number,
        itemCount: counts.itemCount,
        totalQty: counts.totalQty,
        partyId,
        entryDate: date,
        offlineSync: Boolean(clientId),
      },
    });
    return {
      duplicate: false,
      entry: serializeEntry(row.entry, lines),
      nextNumber: Number(row.next_number),
    };
  });

  // `counters` lets the client patch its next-number state exactly,
  // with no bootstrap refetch after the save.
  return NextResponse.json(
    {
      ok: true,
      value: entry,
      entry,
      counters: { [`${businessId}:${type}`]: nextNumber },
      duplicate,
    },
    { status: duplicate ? 200 : 201 }
  );
});
