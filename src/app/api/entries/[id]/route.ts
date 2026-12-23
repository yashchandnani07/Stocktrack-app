import { NextResponse } from "next/server";
import { withTransaction } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody } from "@/lib/server/http";
import {
  availableStockMap,
  direction,
  ENTRY_TYPES,
  parseLines,
  requireLineItems,
  serializeEntry,
  validateEntryEdit,
  type EntryRow,
  type LineInput,
} from "@/lib/server/entries";
import type { EntryType } from "@/lib/types";
import {
  actorName,
  entryCountText,
  entryLinesText,
  fmtQty,
  logActivity,
} from "@/lib/server/activity";

export const runtime = "nodejs";

type Client = Parameters<Parameters<typeof withTransaction>[0]>[0];

/**
 * Take the per-business advisory lock for an entry in one hop: the lock
 * key comes from the entry's own row, so no probe query is needed first.
 * Returns the business id, or null when the entry does not exist.
 */
async function lockEntryBusiness(
  client: Client,
  id: string
): Promise<string | null> {
  const { rows } = await client.query(
    `select business_id, pg_advisory_xact_lock(hashtext(business_id)) as locked
       from entries where id = $1`,
    [id]
  );
  return rows.length ? (rows[0].business_id as string) : null;
}

/** Entry row + its lines in one query (call under the advisory lock). */
async function loadEntry(
  client: Client,
  id: string
): Promise<{
  entry: EntryRow;
  lines: LineInput[];
  businessName: string | null;
  partyName: string | null;
}> {
  const { rows } = await client.query(
    `select e.*,
            (select name from businesses b where b.id = e.business_id) as business_name,
            (select name from parties p where p.id = e.party_id) as party_name,
            coalesce(
              (select json_agg(json_build_object('itemId', l.item_id, 'qty', l.qty)
                               order by l.id)
                 from entry_lines l where l.entry_id = e.id),
              '[]'::json
            ) as lines
       from entries e where e.id = $1`,
    [id]
  );
  if (!rows.length) fail(404, "Entry not found.");
  const row = rows[0] as EntryRow & {
    lines: { itemId: string; qty: number }[];
    business_name: string | null;
    party_name: string | null;
  };
  return {
    entry: row,
    lines: row.lines.map((l) => ({ itemId: l.itemId, qty: Number(l.qty) })),
    businessName: row.business_name ?? null,
    partyName: row.party_name ?? null,
  };
}

export const PATCH = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);

  const entry = await withTransaction(async (client) => {
    const businessId = await lockEntryBusiness(client, id);
    if (!businessId) fail(404, "Entry not found.");

    const {
      entry: existing,
      lines: existingLines,
      businessName,
      partyName: existingPartyName,
    } = await loadEntry(client, id);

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

    const affected = [
      ...new Set([
        ...existingLines.map((l) => l.itemId),
        ...lines.map((l) => l.itemId),
      ]),
    ];
    // One validation query: party, number clash, items + stock without
    // this entry. (Previously five sequential hops.)
    const v = await validateEntryEdit(client, {
      businessId,
      entryId: id,
      type,
      number,
      partyId,
      itemIds: affected,
    });
    if (!v.partyOk) fail(400, "Party does not belong to this business.");
    if (
      (number !== existing.number || type !== existing.type) &&
      v.dup
    ) {
      fail(409, `Entry number ${number} is already used.`);
    }
    requireLineItems(v, businessId, lines);

    // Negative-stock guard: stock without this entry, plus the edited
    // entry's contribution, must stay >= 0 for every affected item. This
    // covers both overselling on a stock-out edit and shrinking an old
    // stock-in that later entries already consumed.
    for (const itemId of affected) {
      const contribution =
        direction(type) *
        lines.filter((l) => l.itemId === itemId).reduce((s, l) => s + l.qty, 0);
      if ((v.available.get(itemId) ?? 0) + contribution < -1e-9) {
        fail(
          409,
          `This change would make stock of ${v.items.get(itemId)?.name} go below zero. Fix the later entries first.`
        );
      }
    }

    // One write statement: update entry, replace its lines. The delete
    // and insert see the same pre-statement snapshot, so the delete can
    // never remove the freshly inserted lines.
    const written = await client.query(
      `with updated as (
         update entries set type=$1, number=$2, date=$3, party_id=$4, note=$5
          where id=$6 returning *
       ), removed as (
         delete from entry_lines where entry_id = $6 returning entry_id
       ), inserted_lines as (
         insert into entry_lines (entry_id, item_id, qty)
         select updated.id, unnest($7::text[]), unnest($8::numeric[])
           from updated
         returning entry_id
       )
       select (select row_to_json(updated) from updated) as entry,
              (select count(*)::int from removed) as removed_count,
              (select count(*)::int from inserted_lines) as line_count`,
      [
        type,
        number,
        date,
        partyId,
        note,
        id,
        lines.map((l) => l.itemId),
        lines.map((l) => l.qty),
      ]
    );
    const row = written.rows[0] as { entry: EntryRow };

    // What-changed summary for the activity log (same transaction).
    const typeLabel = (t: EntryType) =>
      t === "store_in" ? "Stock In" : "Stock Out";
    const changes: string[] = [];
    if (existing.type !== type)
      changes.push(`Type: ${typeLabel(existing.type)} → ${typeLabel(type)}`);
    if (existing.number !== number)
      changes.push(`Number: ${existing.number} → ${number}`);
    if (existing.party_id !== partyId)
      changes.push(
        `Party: ${existingPartyName ?? "none"} → ${v.partyName ?? "none"}`
      );
    const oldDate = new Date(existing.date).toISOString();
    if (oldDate !== new Date(date).toISOString())
      changes.push("Date changed");
    if ((existing.note ?? "") !== note) changes.push("Note changed");
    const qtyOf = (ls: LineInput[], itemId: string) =>
      ls.filter((l) => l.itemId === itemId).reduce((sum, l) => sum + l.qty, 0);
    for (const itemId of affected) {
      const before = qtyOf(existingLines, itemId);
      const after = qtyOf(lines, itemId);
      if (before !== after) {
        const name = v.items.get(itemId)?.name ?? "Item";
        changes.push(
          before === 0
            ? `Added ${name} × ${fmtQty(after)}`
            : after === 0
              ? `Removed ${name} × ${fmtQty(before)}`
              : `${name}: ${fmtQty(before)} → ${fmtQty(after)}`
        );
      }
    }
    const counts = entryCountText(lines);
    await logActivity(client, user, {
      action: "entry.edit",
      entityType: "entry",
      entityId: id,
      entityLabel: number,
      businessId,
      businessName,
      summary:
        `${actorName(user)} edited ${typeLabel(type)} ${number}` +
        ` · ${businessName ?? businessId} · ${counts.text}`,
      detail: changes.length ? changes.join(" · ") : "Saved with no changes",
      metadata: {
        entryType: type,
        number,
        beforeNumber: existing.number,
        itemCount: counts.itemCount,
        totalQty: counts.totalQty,
        changes,
      },
    });
    return serializeEntry(row.entry, lines);
  });

  return NextResponse.json({ ok: true, value: entry, entry });
});

export const DELETE = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;

  await withTransaction(async (client) => {
    const businessId = await lockEntryBusiness(client, id);
    if (!businessId) fail(404, "Entry not found.");

    const { entry: existing, lines, businessName, partyName } =
      await loadEntry(client, id);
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
    // Item names for the log snapshot, before the entry goes away.
    const nameRows = itemIds.length
      ? (
          await client.query(
            "select id, name from items where id = any($1::text[])",
            [itemIds]
          )
        ).rows
      : [];
    const itemNames = new Map<string, string>(
      nameRows.map((r: { id: string; name: string }) => [r.id, r.name])
    );
    await client.query("delete from entries where id = $1", [id]);
    // Same transaction as the delete.
    const counts = entryCountText(lines);
    await logActivity(client, user, {
      action: "entry.delete",
      entityType: "entry",
      entityId: id,
      entityLabel: existing.number,
      businessId,
      businessName,
      summary:
        `${actorName(user)} deleted ${
          existing.type === "store_in" ? "Stock In" : "Stock Out"
        } ${existing.number} · ${businessName ?? businessId} · ${counts.text}`,
      detail: [
        partyName ? `Party: ${partyName}` : null,
        `Was added by ${existing.added_by}`,
        entryLinesText(lines, (itemId) => itemNames.get(itemId)),
      ]
        .filter(Boolean)
        .join(" · "),
      metadata: {
        entryType: existing.type,
        number: existing.number,
        itemCount: counts.itemCount,
        totalQty: counts.totalQty,
        addedBy: existing.added_by,
      },
    });
  });

  return NextResponse.json({ ok: true });
});
