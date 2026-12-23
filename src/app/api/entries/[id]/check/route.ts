import { NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/server/db";
import { requireUser, type AuthUser } from "@/lib/server/auth";
import { fail, handle, iso, num, readBody, uid } from "@/lib/server/http";
import {
  checkHistory,
  entryInCheckScope,
  requireChecker,
  serializeCheck,
  toSummary,
  type CheckableEntry,
  type CheckRow,
} from "@/lib/server/checks";
import { checkLine, roundQty, summarizeCheck } from "@/lib/transferCheck";
import { actorName, fmtQty, logActivity } from "@/lib/server/activity";

export const runtime = "nodejs";

/**
 * Transfer checker for one Stock Out entry.
 *
 * GET  -> the entry's sent lines (item name/unit/sent qty only),
 *         the latest check and the check history, newest first.
 * POST -> record a check: { lines: [{itemId, receivedQty}],
 *         extras: [{itemId, receivedQty}], clientId }.
 *         Every sent item must be present in `lines` (received 0 =
 *         not received). `extras` are items that arrived but were
 *         not on the entry. The result is MATCHED when everything
 *         received equals sent with no extras, else MISMATCH with
 *         per-item differences. Re-checking inserts a new record;
 *         the latest wins and history is kept.
 *
 * A check NEVER creates a Stock In entry and never changes stock.
 * Scope: ANY logged-in user may check ANY Stock Out entry (the
 * receiver can be anyone). No stock totals in any payload; the GET
 * catalog is item name/unit/barcode only, for adding extra items.
 */

const ENTRY_SQL = `select e.id, e.business_id, e.type, e.number, e.date,
       e.party_id, p.name as party_name, b.name as business_name,
       e.added_by, e.added_by_user_id, e.note,
       coalesce(
         (select json_agg(json_build_object(
                   'itemId', l.item_id, 'name', i.name,
                   'unit', i.unit, 'qty', l.qty) order by l.id)
            from entry_lines l
            join items i on i.id = l.item_id
           where l.entry_id = e.id),
         '[]'::json) as lines
  from entries e
  join businesses b on b.id = e.business_id
  left join parties p on p.id = e.party_id
 where e.id = $1`;

async function loadEntry(id: string): Promise<CheckableEntry | null> {
  const rows = await query<CheckableEntry>(ENTRY_SQL, [id]);
  return rows[0] ?? null;
}

/** Sent qty aggregated per item (an entry may repeat an item). */
function sentByItem(entry: CheckableEntry) {
  const map = new Map<string, { name: string; unit: string; qty: number }>();
  for (const l of entry.lines) {
    const prev = map.get(l.itemId);
    if (prev) prev.qty = roundQty(prev.qty + num(l.qty));
    else map.set(l.itemId, { name: l.name, unit: l.unit, qty: num(l.qty) });
  }
  return map;
}

function serializeEntryForCheck(entry: CheckableEntry) {
  return {
    id: entry.id,
    businessId: entry.business_id,
    businessName: entry.business_name,
    type: entry.type,
    number: entry.number,
    date: iso(entry.date),
    partyName: entry.party_name,
    addedBy: entry.added_by,
    note: entry.note ?? "",
    lines: [...sentByItem(entry).entries()].map(([itemId, l]) => ({
      itemId,
      name: l.name,
      unit: l.unit,
      sentQty: l.qty,
    })),
  };
}

/**
 * Resolve + authorize the entry for checking. Out-of-scope entries
 * look exactly like missing ones to staff (no existence leak).
 */
function authorizeEntry(user: AuthUser, entry: CheckableEntry | null) {
  requireChecker(user);
  if (!entry || !entryInCheckScope(user, entry)) {
    fail(404, "Entry not found.");
  }
  const found = entry as CheckableEntry;
  if (found.type !== "store_out") {
    // Someone else's Stock In is invisible to staff, exactly like a
    // missing entry; only their own Stock In earns the plain 400.
    const ownEntry =
      user.role === "owner" ||
      found.added_by_user_id === user.id ||
      (found.added_by_user_id === null && found.added_by === user.staffName);
    if (!ownEntry) fail(404, "Entry not found.");
    fail(400, "Only Stock Out entries can be checked.");
  }
  return found;
}

export const GET = handle(async (req, { params }) => {
  const user = await requireUser(req);
  const { id } = await params;
  const entry = authorizeEntry(user, await loadEntry(id));
  const history = await checkHistory(entry.id);
  const latest = history[0] ?? null;

  // The entry may have been edited after the last check; the check
  // snapshot stays as recorded, but say so plainly.
  let entryChangedSinceCheck = false;
  if (latest) {
    const sent = sentByItem(entry);
    const snapshot = new Map(
      latest.lines.filter((l) => l.sentQty > 0).map((l) => [l.itemId, l.sentQty])
    );
    entryChangedSinceCheck =
      sent.size !== snapshot.size ||
      [...sent.entries()].some(([itemId, l]) => snapshot.get(itemId) !== l.qty);
  }

  // Item catalog of the entry's warehouse (name/unit/barcode only —
  // never stock quantities), so the receiver can add an extra item
  // even when this warehouse is not in their bootstrap payload.
  const catalog = await query<{
    id: string;
    name: string;
    unit: string;
    barcode: string;
  }>(
    `select id, name, unit, barcode from items
      where business_id = $1 order by name`,
    [entry.business_id]
  );

  return NextResponse.json({
    ok: true,
    entry: serializeEntryForCheck(entry),
    catalog,
    latest,
    history,
    entryChangedSinceCheck,
  });
});

interface ReceivedInput {
  itemId: string;
  receivedQty: number;
}

function parseReceived(raw: unknown, label: string): ReceivedInput[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(400, `${label} is not valid.`);
  return (raw as unknown[]).map((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const itemId = typeof row.itemId === "string" ? row.itemId : "";
    const qty =
      typeof row.receivedQty === "number"
        ? row.receivedQty
        : Number(row.receivedQty);
    if (!itemId) fail(400, "One of the items is missing.");
    if (!Number.isFinite(qty) || qty < 0) {
      fail(400, "Received quantity cannot be less than zero.");
    }
    return { itemId, receivedQty: roundQty(qty) };
  });
}

export const POST = handle(async (req, { params }) => {
  const user = await requireUser(req);
  const { id } = await params;
  const body = await readBody(req);
  requireChecker(user);

  const receivedLines = parseReceived(body.lines, "Received items");
  const extraLines = parseReceived(body.extras, "Extra items");
  const clientId =
    typeof body.clientId === "string" && body.clientId.trim()
      ? body.clientId.trim()
      : null;
  if (clientId && clientId.length > 128) fail(400, "Client id is not valid.");

  // checkedBy is always forced server-side from the login's real
  // display name; client-sent values are ignored.
  const checkedBy =
    user.displayName?.trim() ||
    user.staffName ||
    (user.role === "owner" ? "Owner" : "Staff");

  const result = await withTransaction(async (client) => {
    // Serialize against entry edit/delete and other checks of this
    // business (same advisory lock the entry routes take), so the
    // sent snapshot can never straddle an edit.
    const lockRows = (
      await client.query(
        `select business_id, pg_advisory_xact_lock(hashtext(business_id)) as locked
           from entries where id = $1`,
        [id]
      )
    ).rows as { business_id: string }[];
    if (!lockRows.length) fail(404, "Entry not found.");

    // Idempotent retry: this clientId already recorded -> return the
    // existing check. Scoped to the same login + entry; anything else
    // is a plain conflict with no data leak.
    if (clientId) {
      const existing = (
        await client.query(
          `select c.id, c.entry_id, c.status, c.checked_by,
                  c.created_at as checked_at, c.checked_by_user_id,
                  coalesce(
                    (select json_agg(json_build_object(
                              'itemId', cl.item_id, 'name', i.name,
                              'unit', i.unit, 'sentQty', cl.sent_qty,
                              'receivedQty', cl.received_qty)
                            order by cl.id)
                       from entry_check_lines cl
                       join items i on i.id = cl.item_id
                      where cl.check_id = c.id),
                    '[]'::json) as lines
             from entry_checks c
            where c.client_id = $1`,
          [clientId]
        )
      ).rows as (CheckRow & { checked_by_user_id: string | null })[];
      if (existing.length) {
        const row = existing[0];
        if (row.entry_id !== id || row.checked_by_user_id !== user.id) {
          fail(409, "That check already exists.", "duplicate");
        }
        return { check: serializeCheck(row), duplicate: true };
      }
    }

    const entryRows = (
      await client.query(ENTRY_SQL, [id])
    ).rows as CheckableEntry[];
    const entry = authorizeEntry(user, entryRows[0] ?? null);
    const sent = sentByItem(entry);

    // Received qty per item; duplicates aggregate. An "extra" that is
    // actually a sent item merges into that item's received total.
    const received = new Map<string, number>();
    for (const l of [...receivedLines, ...extraLines]) {
      received.set(
        l.itemId,
        roundQty((received.get(l.itemId) ?? 0) + l.receivedQty)
      );
    }
    for (const itemId of sent.keys()) {
      if (!received.has(itemId)) {
        fail(
          400,
          "Enter the received quantity for every item. Enter 0 if an item did not arrive."
        );
      }
    }
    const extraIds = [...received.keys()].filter((itemId) => !sent.has(itemId));
    for (const itemId of extraIds) {
      if ((received.get(itemId) ?? 0) <= 0) {
        fail(400, "Enter a quantity greater than zero for extra items.");
      }
    }

    // Extra items must belong to the entry's warehouse. Name/unit
    // only — no stock quantities are read for the checker.
    const extraItems = new Map<string, { name: string; unit: string }>();
    if (extraIds.length) {
      const rows = (
        await client.query(
          `select id, name, unit from items
            where id = any($1::text[]) and business_id = $2`,
          [extraIds, entry.business_id]
        )
      ).rows as { id: string; name: string; unit: string }[];
      for (const r of rows) extraItems.set(r.id, { name: r.name, unit: r.unit });
      if (extraItems.size !== extraIds.length) {
        fail(400, "One of the extra items does not belong to this warehouse.");
      }
    }

    const lines = [
      ...[...sent.entries()].map(([itemId, l]) =>
        checkLine({
          itemId,
          name: l.name,
          unit: l.unit,
          sentQty: l.qty,
          receivedQty: received.get(itemId) ?? 0,
        })
      ),
      ...extraIds.map((itemId) =>
        checkLine({
          itemId,
          name: extraItems.get(itemId)?.name ?? "Item",
          unit: extraItems.get(itemId)?.unit ?? "Piece",
          sentQty: 0,
          receivedQty: received.get(itemId) ?? 0,
        })
      ),
    ];
    const summary = summarizeCheck(lines);
    const checkId = uid("check");

    const written = await client.query(
      `with chk as (
         insert into entry_checks
           (id, entry_id, status, checked_by, checked_by_user_id, client_id)
         values ($1, $2, $3, $4, $5, $6)
         returning *
       ), inserted_lines as (
         insert into entry_check_lines
           (check_id, item_id, sent_qty, received_qty)
         select chk.id, unnest($7::text[]), unnest($8::numeric[]),
                unnest($9::numeric[])
           from chk
         returning check_id
       )
       select (select row_to_json(chk) from chk) as chk,
              (select count(*)::int from inserted_lines) as line_count`,
      [
        checkId,
        entry.id,
        summary.status,
        checkedBy,
        user.id,
        clientId,
        lines.map((l) => l.itemId),
        lines.map((l) => l.sentQty),
        lines.map((l) => l.receivedQty),
      ]
    );
    const row = (written.rows[0] as { chk: Record<string, unknown> }).chk;

    // Activity log, same transaction as the check write, last step
    // before commit: a logging failure rolls the check back. (The
    // idempotent-duplicate path above returns earlier and is NOT
    // logged again — no new check was recorded.)
    const diffText = lines
      .filter((l) => l.sentQty !== l.receivedQty)
      .map(
        (l) =>
          `${l.name}: sent ${fmtQty(l.sentQty)} ${l.unit}, ` +
          `received ${fmtQty(l.receivedQty)} ${l.unit}`
      )
      .join(" · ");
    await logActivity(client, user, {
      action: "transfer_check.submit",
      entityType: "entry",
      entityId: entry.id,
      entityLabel: entry.number,
      businessId: entry.business_id,
      businessName: entry.business_name,
      summary: `${actorName(user)} checked ${entry.number} — ${summary.status}`,
      detail:
        summary.status === "matched"
          ? `${lines.length} item${lines.length === 1 ? "" : "s"} received as sent`
          : diffText,
      metadata: {
        checkId,
        result: summary.status,
        number: entry.number,
        itemCount: lines.length,
      },
    });

    return {
      duplicate: false,
      check: serializeCheck({
        id: checkId,
        entry_id: entry.id,
        status: summary.status,
        checked_by: checkedBy,
        checked_at: row.created_at as string,
        lines: lines.map((l) => ({
          itemId: l.itemId,
          name: l.name,
          unit: l.unit,
          sentQty: l.sentQty,
          receivedQty: l.receivedQty,
        })),
      }),
    };
  });

  return NextResponse.json(
    {
      ok: true,
      check: result.check,
      summary: toSummary(result.check),
      duplicate: result.duplicate,
    },
    { status: result.duplicate ? 200 : 201 }
  );
});
