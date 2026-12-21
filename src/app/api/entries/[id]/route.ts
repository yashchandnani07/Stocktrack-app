import { NextResponse } from "next/server";
import { withTransaction } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody } from "@/lib/server/http";
import {
  availableStockMap,
  direction,
  ENTRY_TYPES,
  fetchLineItems,
  parseLines,
  serializeEntry,
  type EntryRow,
  type LineInput,
} from "@/lib/server/entries";
import type { EntryType } from "@/lib/types";

export const runtime = "nodejs";

interface FullEntryRow extends EntryRow {
  added_by_user_id: string | null;
}

async function loadEntry(
  client: Parameters<Parameters<typeof withTransaction>[0]>[0],
  id: string
): Promise<{ entry: FullEntryRow; lines: LineInput[] }> {
  const { rows } = await client.query("select * from entries where id = $1", [id]);
  if (!rows.length) fail(404, "Entry not found.");
  const { rows: lineRows } = await client.query(
    "select item_id, qty, rate from entry_lines where entry_id = $1 order by id",
    [id]
  );
  return {
    entry: rows[0] as FullEntryRow,
    lines: (lineRows as { item_id: string; qty: string; rate: string }[]).map(
      (l) => ({ itemId: l.item_id, qty: Number(l.qty), rate: Number(l.rate) })
    ),
  };
}

export const PATCH = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);

  const entry = await withTransaction(async (client) => {
    // Lock by the entry's business; need the row first to know it, then
    // re-read under the lock so concurrent entry writes cannot interleave.
    const probe = await client.query(
      "select business_id from entries where id = $1",
      [id]
    );
    if (!probe.rows.length) fail(404, "Entry not found.");
    const businessId = probe.rows[0].business_id as string;
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [businessId]);

    const { entry: existing, lines: existingLines } = await loadEntry(client, id);

    if (
      typeof body.businessId === "string" &&
      body.businessId &&
      body.businessId !== businessId
    ) {
      fail(400, "An entry cannot be moved to another business.");
    }
    const type = (body.type === undefined ? existing.type : body.type) as EntryType;
    if (!ENTRY_TYPES.includes(type)) fail(400, "Entry type is not valid.");
    const partyId =
      body.partyId === undefined
        ? existing.party_id
        : typeof body.partyId === "string" && body.partyId
          ? body.partyId
          : null;
    const lines = body.lines === undefined ? existingLines : parseLines(body.lines);
    const note = typeof body.note === "string" ? body.note : existing.note;
    const number =
      typeof body.number === "string" && body.number.trim()
        ? body.number.trim()
        : existing.number;
    let date = existing.date;
    if (typeof body.date === "string" && body.date) {
      const parsed = new Date(body.date);
      if (Number.isNaN(parsed.getTime())) fail(400, "Date is not valid.");
      date = parsed.toISOString();
    }

    if (partyId) {
      const party = await client.query(
        "select business_id from parties where id = $1",
        [partyId]
      );
      if (!party.rows.length || party.rows[0].business_id !== businessId) {
        fail(400, "Party does not belong to this business.");
      }
    }
    if (number !== existing.number || type !== existing.type) {
      const dup = await client.query(
        "select id from entries where business_id=$1 and type=$2 and number=$3 and id <> $4",
        [businessId, type, number, id]
      );
      if (dup.rows.length) fail(409, `Entry number ${number} is already used.`);
    }

    const items = await fetchLineItems(client, businessId, lines);

    // Negative-stock guard: stock without this entry, plus the edited
    // entry's contribution, must stay >= 0 for every affected item. This
    // covers both overselling on a stock-out edit and shrinking an old
    // stock-in that later entries already consumed.
    const affected = [
      ...new Set([
        ...existingLines.map((l) => l.itemId),
        ...lines.map((l) => l.itemId),
      ]),
    ];
    const withoutEntry = await availableStockMap(client, affected, id);
    for (const itemId of affected) {
      const contribution =
        direction(type) *
        lines.filter((l) => l.itemId === itemId).reduce((s, l) => s + l.qty, 0);
      if ((withoutEntry.get(itemId) ?? 0) + contribution < -1e-9) {
        const name =
          items.get(itemId)?.name ??
          (
            await client.query("select name from items where id = $1", [itemId])
          ).rows[0]?.name;
        fail(
          409,
          `This change would make stock of ${name} go below zero. Fix the later entries first.`
        );
      }
    }

    const updated = await client.query(
      `update entries set type=$1, number=$2, date=$3, party_id=$4, note=$5
        where id=$6 returning *`,
      [type, number, date, partyId, note, id]
    );
    await client.query("delete from entry_lines where entry_id = $1", [id]);
    for (const l of lines) {
      await client.query(
        "insert into entry_lines (entry_id, item_id, qty, rate) values ($1,$2,$3,$4)",
        [id, l.itemId, l.qty, l.rate]
      );
    }
    return serializeEntry(updated.rows[0] as EntryRow, lines);
  });

  return NextResponse.json({ ok: true, value: entry, entry });
});

export const DELETE = handle(async (req, { params }) => {
  await requireOwner(req);
  const { id } = await params;

  await withTransaction(async (client) => {
    const probe = await client.query(
      "select business_id from entries where id = $1",
      [id]
    );
    if (!probe.rows.length) fail(404, "Entry not found.");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [
      probe.rows[0].business_id,
    ]);

    const { entry: existing, lines } = await loadEntry(client, id);
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const available = await availableStockMap(client, itemIds);
    const qtyByItem = new Map<string, number>();
    for (const l of lines) {
      qtyByItem.set(l.itemId, (qtyByItem.get(l.itemId) ?? 0) + l.qty);
    }
    for (const [itemId, qty] of qtyByItem) {
      const after = (available.get(itemId) ?? 0) - direction(existing.type) * qty;
      if (after < -1e-9) {
        const name = (
          await client.query("select name from items where id = $1", [itemId])
        ).rows[0]?.name;
        fail(
          409,
          `Cannot delete: stock of ${name} would go below zero. Fix the later entries first.`
        );
      }
    }
    await client.query("delete from entries where id = $1", [id]);
  });

  return NextResponse.json({ ok: true });
});
