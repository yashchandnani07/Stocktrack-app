import { query } from "./db";
import { iso, num } from "./http";
import type { AuthUser } from "./auth";
import { checkLine, summarizeCheck } from "@/lib/transferCheck";
import type {
  EntryCheckDetail,
  EntryCheckLine,
  EntryCheckSummary,
} from "@/lib/types";

/**
 * Transfer checker (receiver verification of a Stock Out entry).
 *
 * Permission scope, enforced here and in the route:
 *   - ANY logged-in user (owner, staff, no-role staff) may check ANY
 *     Stock Out entry — the receiver can be anyone on the app.
 *   - Payloads carry only that entry's sent quantities and the check
 *     result — item names, units and sent/received quantities, plus
 *     the entry warehouse's item name/unit catalog for adding extra
 *     items. No stock totals, no opening/available quantities, ever.
 *   - Stock In entries are never checkable; someone else's Stock In
 *     stays invisible to staff (404, like a missing entry).
 * A check never creates a Stock In entry and never changes stock.
 */

export interface CheckRow {
  id: string;
  entry_id: string;
  status: "matched" | "mismatch";
  checked_by: string;
  checked_at: string | Date;
  lines: {
    itemId: string;
    name: string;
    unit: string;
    sentQty: string | number;
    receivedQty: string | number;
  }[];
}

const CHECK_LINES_JSON = `coalesce(
  (select json_agg(json_build_object(
            'itemId', cl.item_id,
            'name', i.name,
            'unit', i.unit,
            'sentQty', cl.sent_qty,
            'receivedQty', cl.received_qty)
          order by cl.id)
     from entry_check_lines cl
     join items i on i.id = cl.item_id
    where cl.check_id = c.id),
  '[]'::json)`;

export function serializeCheck(row: CheckRow): EntryCheckDetail {
  const lines: EntryCheckLine[] = (row.lines ?? []).map((l) =>
    checkLine({
      itemId: l.itemId,
      name: l.name,
      unit: l.unit,
      sentQty: num(l.sentQty),
      receivedQty: num(l.receivedQty),
    })
  );
  const result = summarizeCheck(lines);
  return {
    id: row.id,
    entryId: row.entry_id,
    // Status is recomputed from the snapshot lines, so it can never
    // disagree with the differences shown next to it.
    status: result.status,
    checkedBy: row.checked_by,
    checkedAt: iso(row.checked_at),
    shortQty: result.shortQty,
    extraQty: result.extraQty,
    differences: result.differences,
    lines,
  };
}

export function toSummary(detail: EntryCheckDetail): EntryCheckSummary {
  return {
    status: detail.status,
    checkedBy: detail.checkedBy,
    checkedAt: detail.checkedAt,
    shortQty: detail.shortQty,
    extraQty: detail.extraQty,
    differences: detail.differences,
  };
}

/**
 * Latest check summary per entry, for the bootstrap payload (badge on
 * every Stock Out card). Owner: all businesses. Staff: assigned
 * warehouse only — the same scope as their entries.
 */
export async function latestCheckSummaries(
  businessId: string | null
): Promise<Map<string, EntryCheckSummary>> {
  const rows = await query<CheckRow>(
    `select c.id, c.entry_id, c.status, c.checked_by,
            c.created_at as checked_at,
            ${CHECK_LINES_JSON} as lines
       from (
         select distinct on (entry_id) *
           from entry_checks
          order by entry_id, created_at desc, id desc
       ) c
       join entries e on e.id = c.entry_id
      where ($1::text is null or e.business_id = $1)`,
    [businessId]
  );
  return new Map(rows.map((r) => [r.entry_id, toSummary(serializeCheck(r))]));
}

/** Full check history for one entry, newest first (latest wins). */
export async function checkHistory(
  entryId: string,
  limit = 20
): Promise<EntryCheckDetail[]> {
  const rows = await query<CheckRow>(
    `select c.id, c.entry_id, c.status, c.checked_by,
            c.created_at as checked_at,
            ${CHECK_LINES_JSON} as lines
       from entry_checks c
      where c.entry_id = $1
      order by c.created_at desc, c.id desc
      limit $2`,
    [entryId, limit]
  );
  return rows.map(serializeCheck);
}

export interface CheckableEntry {
  id: string;
  business_id: string;
  type: string;
  number: string;
  date: string | Date;
  party_id: string | null;
  party_name: string | null;
  business_name: string;
  added_by: string;
  added_by_user_id: string | null;
  note: string;
  lines: { itemId: string; name: string; unit: string; qty: string | number }[];
}

/**
 * Who may check: any logged-in user. Authentication itself is
 * enforced by requireUser in the route; there is no role or
 * warehouse restriction on checking a Stock Out entry.
 */
export function requireChecker(_user: AuthUser): void {
  /* any logged-in user may check */
}

/**
 * Scope test for one entry: every Stock Out entry is in scope for
 * every logged-in user, whichever warehouse it belongs to.
 */
export function entryInCheckScope(
  _user: AuthUser,
  _entry: { business_id: string; type: string }
): boolean {
  return true;
}
