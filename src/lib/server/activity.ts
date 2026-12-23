import type { PoolClient } from "@neondatabase/serverless";
import { query } from "./db";

/**
 * Activity log (audit trail) — owner-only Activities tab.
 *
 * RULE FOR EVERY MUTATING ROUTE: a successful create / update / delete
 * MUST write one activity_logs row in the SAME database transaction (or
 * the same single SQL statement) as the mutation itself, so the log can
 * never be bypassed from the UI and a logging failure rolls the
 * mutation back instead of silently losing the record. Never log
 * fire-and-forget, never log after responding.
 *
 * Two ways to use this module:
 *
 * 1. Inside an existing transaction (entry create/edit/delete, item
 *    edit/delete, CSV import, and the future transfer-check submit):
 *
 *      await logActivity(client, user, {
 *        action: "transfer_check.submit",
 *        entityType: "entry",
 *        entityId: entry.id,
 *        entityLabel: entry.number,          // e.g. "OUT123"
 *        businessId: entry.businessId,
 *        summary: `${actorName(user)} checked ${entry.number} — matched`,
 *        detail: "5 items received as sent",
 *        metadata: { result: "matched" },
 *      });
 *
 *    Call it as the last step before the transaction commits. If it
 *    throws, withTransaction rolls everything back.
 *
 * 2. Single-statement routes (catalog/staff create/update/delete,
 *    login, logout): embed the log insert as a CTE fed by the mutation
 *    CTE, so both land in one statement — the log row is written if
 *    and only if the mutation row was:
 *
 *      const event = { action: "party.create", ... };
 *      const rows = await query(
 *        `with inserted as (
 *           insert into parties (...) values ($1,$2,$3,$4) returning id
 *         ), logged as (
 *           ${activityInsertSql(5, "inserted")}
 *         )
 *         select id from inserted`,
 *        [id, businessId, name, phone, ...activityParams(user, event)]
 *      );
 *
 *    activityInsertSql(firstParam) numbers its 12 placeholders from
 *    firstParam; pass activityParams(...) after the mutation's own
 *    params. Without a source CTE it is a plain insert (used by
 *    logActivity and by login/logout, where the session write is the
 *    companion CTE).
 *
 * Actor identity is always taken from the authenticated session
 * server-side (AuthUser), never from the request body. Names/labels
 * are snapshotted into the row, and the table has no foreign keys, so
 * a log entry stays readable after the entity (or staff row) it
 * describes is deleted. There is deliberately no update/delete path
 * for activity_logs anywhere in the API or UI.
 *
 * Not logged (personal / non-CRUD): theme and font-size preferences
 * (device-local, never reach the server), failed logins (already
 * rate-limited via login_attempts), reads. Successful login AND
 * logout are logged.
 */

export interface ActivityActor {
  id: string;
  role: "owner" | "staff";
  displayName: string;
  staffName: string | null;
}

export interface ActivityEvent {
  /** Dotted action id, e.g. "entry.stock_out", "item.edit". */
  action: string;
  /** "entry" | "item" | "category" | "party" | "staff" | "import" | "auth" | ... */
  entityType?: string | null;
  entityId?: string | null;
  /** Human label snapshot: entry number, item/category/party/staff name. */
  entityLabel?: string | null;
  businessId?: string | null;
  /** Warehouse name snapshot; looked up from businessId when omitted. */
  businessName?: string | null;
  /** Plain-words line, e.g. "prashant stocked out · GD · OUT123 · 5 items · total qty 12". */
  summary: string;
  /** Optional second line: what changed / line items. */
  detail?: string;
  metadata?: Record<string, unknown>;
}

/** Display name for the actor, from the session only. */
export function actorName(user: ActivityActor): string {
  const name = (user.staffName ?? user.displayName ?? "").trim();
  if (name) return name;
  return user.role === "owner" ? "Owner" : user.id;
}

/** Number formatting for summaries: 12 -> "12", 2.50 -> "2.5". */
export function fmtQty(n: number): string {
  return Number.isFinite(n)
    ? n.toLocaleString("en-IN", { maximumFractionDigits: 2 })
    : "0";
}

const COLUMNS =
  "actor_user_id, actor_name, actor_role, action, entity_type, entity_id, " +
  "entity_label, business_id, business_name, summary, detail, metadata";

/**
 * The 12 bind values for activityInsertSql, in column order.
 * metadata is sent as a JSON string (cast to jsonb in the SQL).
 */
export function activityParams(
  user: ActivityActor,
  event: ActivityEvent
): unknown[] {
  return [
    user.id,
    actorName(user),
    user.role,
    event.action,
    event.entityType ?? null,
    event.entityId ?? null,
    event.entityLabel ?? null,
    event.businessId ?? null,
    event.businessName ?? null,
    event.summary,
    event.detail ?? "",
    JSON.stringify(event.metadata ?? {}),
  ];
}

/**
 * INSERT INTO activity_logs ... with placeholders starting at
 * $firstParam (12 of them, matching activityParams). When sourceCte
 * is given, the insert SELECTs from that CTE, so it writes a row only
 * when the mutation CTE produced one; otherwise it is a plain VALUES
 * insert. business_name falls back to a lookup by business_id, so
 * callers that only know the id still snapshot the warehouse name.
 */
export function activityInsertSql(
  firstParam: number,
  sourceCte?: string
): string {
  const p = (i: number) => `$${firstParam + i}`;
  const values = [
    p(0),
    p(1),
    p(2),
    p(3),
    p(4),
    p(5),
    p(6),
    p(7),
    // business_name snapshot: explicit value, else look it up by id.
    `coalesce(${p(8)}::text, (select name from businesses where id = ${p(7)}))`,
    p(9),
    p(10),
    `${p(11)}::jsonb`,
  ].join(", ");
  return sourceCte
    ? `insert into activity_logs (${COLUMNS}) select ${values} from ${sourceCte} returning id`
    : `insert into activity_logs (${COLUMNS}) values (${values}) returning id`;
}

/**
 * Write one activity row. Pass the transaction client when the
 * mutation runs in withTransaction (preferred: same transaction, a
 * logging failure rolls the mutation back). Pass null only when the
 * mutation itself is a single statement that already carries the log
 * insert as a CTE — in that case prefer activityInsertSql directly;
 * the null form is a standalone awaited insert whose failure still
 * fails the request.
 */
export async function logActivity(
  client: PoolClient | null,
  user: ActivityActor,
  event: ActivityEvent
): Promise<void> {
  const sql = activityInsertSql(1);
  const params = activityParams(user, event);
  if (client) {
    await client.query(sql, params);
  } else {
    await query(sql, params);
  }
}

/** "5 items · total qty 12" / "1 item · total qty 3" for entry summaries. */
export function entryCountText(lines: { itemId: string; qty: number }[]): {
  itemCount: number;
  totalQty: number;
  text: string;
} {
  const itemCount = new Set(lines.map((l) => l.itemId)).size;
  const totalQty = Math.round(lines.reduce((s, l) => s + l.qty, 0) * 100) / 100;
  return {
    itemCount,
    totalQty,
    text: `${itemCount} item${itemCount === 1 ? "" : "s"} · total qty ${fmtQty(totalQty)}`,
  };
}

/**
 * "Metal bike 220 × 2, KGN robot dance × 3" for entry detail lines.
 * Duplicate lines for one item are merged; long lists are capped.
 */
export function entryLinesText(
  lines: { itemId: string; qty: number }[],
  itemName: (itemId: string) => string | undefined,
  cap = 6
): string {
  const byItem = new Map<string, number>();
  for (const l of lines) byItem.set(l.itemId, (byItem.get(l.itemId) ?? 0) + l.qty);
  const parts = [...byItem.entries()].map(
    ([itemId, qty]) => `${itemName(itemId) ?? "Item"} × ${fmtQty(qty)}`
  );
  if (parts.length > cap) {
    return `${parts.slice(0, cap).join(", ")} +${parts.length - cap} more`;
  }
  return parts.join(", ");
}
