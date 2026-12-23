import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { handle, iso } from "@/lib/server/http";

export const runtime = "nodejs";

/**
 * GET /api/activities — owner ONLY (staff get 403, logged-out 401).
 * Read-only: there is deliberately no POST/PATCH/DELETE here, so log
 * rows cannot be created, edited or deleted through the API.
 *
 * Query params:
 *   actor   actor_user_id exact match (see `actors` in the response)
 *   action  a filter group (below) or an exact action id
 *   range   today | week (last 7 days) | all   (IST day boundaries)
 *   q       free-text search over summary/detail/labels/actor/warehouse
 *   cursor  id of the last row of the previous page (keyset paging)
 *   limit   page size, default 50, max 100
 *
 * Response: { ok, activities, nextCursor, actors, total }
 * `total` is the filtered count (for "showing X of Y"); `actors` is
 * every user who has ever logged an activity, latest name first-seen
 * per login, for the filter dropdown. Each row's `href` is null when
 * the entity it describes no longer exists (checked server-side, so
 * rows written before an entry/item/party/category/staff delete do
 * not link to a dead "not found" page); such rows carry
 * `entityDeleted: true` and stay readable from their snapshots.
 */

const ACTION_GROUPS: Record<string, string[]> = {
  stock: ["entry.stock_in", "entry.stock_out"],
  entry_changes: ["entry.edit", "entry.delete"],
  items: ["item.create", "item.edit", "item.delete"],
  categories: ["category.create", "category.edit", "category.delete"],
  parties: ["party.create", "party.edit", "party.delete"],
  staff: ["staff.create", "staff.edit", "staff.delete"],
  import: ["import.csv"],
  checks: ["transfer_check.submit"],
  login: ["auth.login", "auth.logout"],
};

interface ActivityRow {
  id: string;
  created_at: string | Date;
  actor_user_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  entity_label: string | null;
  business_id: string | null;
  business_name: string | null;
  summary: string;
  detail: string;
  metadata: Record<string, unknown> | null;
  /** Live existence of the entity; null for types with no entity row. */
  entity_exists: boolean | null;
}

/**
 * Tap target for a row; null when the entity is gone. That covers the
 * delete row itself AND every earlier row for the same entity (a
 * Stock Out row whose entry was deleted later must not link to the
 * dead /entry/<id> page), via the server-side existence check.
 */
function hrefFor(row: ActivityRow): string | null {
  if (!row.entity_id || row.action.endsWith(".delete")) return null;
  if (row.entity_exists === false) return null;
  switch (row.entity_type) {
    case "entry":
      return `/entry/${row.entity_id}`;
    case "item":
      return `/items/${row.entity_id}`;
    case "party":
      return `/party/${row.entity_id}`;
    case "category":
      return "/items";
    case "staff":
      return "/settings";
    case "import":
      return "/items";
    default:
      return null;
  }
}

export const GET = handle(async (req) => {
  await requireOwner(req);
  const url = new URL(req.url);
  const actor = url.searchParams.get("actor")?.trim() || null;
  const actionParam = url.searchParams.get("action")?.trim() || null;
  const range = url.searchParams.get("range")?.trim() || "all";
  const q = url.searchParams.get("q")?.trim() || null;
  const cursorRaw = url.searchParams.get("cursor")?.trim() || null;
  const cursor =
    cursorRaw && /^\d+$/.test(cursorRaw) ? cursorRaw : null;
  const limitRaw = Number(url.searchParams.get("limit"));
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.min(Math.floor(limitRaw), 100)
      : 50;

  const where: string[] = [];
  const params: unknown[] = [];
  const bind = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (actor) where.push(`actor_user_id = ${bind(actor)}`);
  if (actionParam && actionParam !== "all") {
    const group = ACTION_GROUPS[actionParam];
    if (group) {
      where.push(`action = any(${bind(group)}::text[])`);
    } else {
      where.push(`action = ${bind(actionParam)}`);
    }
  }
  if (range === "today") {
    // IST calendar day, whatever timezone the server runs in.
    where.push(
      `created_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata')
                       at time zone 'Asia/Kolkata')`
    );
  } else if (range === "week") {
    where.push(`created_at >= now() - interval '7 days'`);
  }
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const p = bind(like);
    where.push(
      `(summary ilike ${p} or detail ilike ${p} or actor_name ilike ${p}` +
        ` or coalesce(entity_label, '') ilike ${p}` +
        ` or coalesce(business_name, '') ilike ${p} or action ilike ${p})`
    );
  }
  const filterSql = where.length ? `where ${where.join(" and ")}` : "";

  // Page query adds the keyset cursor; total/actors ignore it.
  const pageWhere = [...where];
  const pageParams = [...params];
  if (cursor) {
    pageParams.push(cursor);
    pageWhere.push(`id < $${pageParams.length}::bigint`);
  }
  pageParams.push(limit + 1); // one extra row tells us if more exist
  // NB: order by the bigint column, not the id::text output alias
  // (that would sort lexicographically: 9, 8, ..., 22, 21, 2, ...).
  // entity_exists: does the row's entity still exist right now?
  // activity_logs deliberately has no FKs (snapshots survive deletes),
  // so existence is resolved per type against the live tables. Types
  // with no entity row of their own (import/auth/transfer_check) and
  // rows without an entity_id get null (= not deleted).
  const pageSql = `
    select id::text as id, created_at, actor_user_id, actor_name,
           actor_role, action, entity_type, entity_id, entity_label,
           business_id, business_name, summary, detail, metadata,
           case
             when entity_id is null then null
             when entity_type = 'entry' then
               exists (select 1 from entries e where e.id = activity_logs.entity_id)
             when entity_type = 'item' then
               exists (select 1 from items i where i.id = activity_logs.entity_id)
             when entity_type = 'party' then
               exists (select 1 from parties p where p.id = activity_logs.entity_id)
             when entity_type = 'category' then
               exists (select 1 from categories c where c.id = activity_logs.entity_id)
             when entity_type = 'staff' then
               exists (select 1 from staff s where s.id = activity_logs.entity_id)
             else null
           end as entity_exists
      from activity_logs
      ${pageWhere.length ? `where ${pageWhere.join(" and ")}` : ""}
     order by activity_logs.id desc
     limit $${pageParams.length}`;

  const [rows, totalRows, actorRows] = await Promise.all([
    query<ActivityRow>(pageSql, pageParams),
    query<{ total: string }>(
      `select count(*)::text as total from activity_logs ${filterSql}`,
      params
    ),
    query<{ actor_user_id: string; actor_name: string; actor_role: string }>(
      `select distinct on (actor_user_id)
              actor_user_id, actor_name, actor_role
         from activity_logs
        order by actor_user_id, id desc`
    ),
  ]);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return NextResponse.json({
    ok: true,
    activities: page.map((row) => ({
      id: row.id,
      createdAt: iso(row.created_at),
      actorUserId: row.actor_user_id,
      actorName: row.actor_name,
      actorRole: row.actor_role,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      entityLabel: row.entity_label,
      businessId: row.business_id,
      businessName: row.business_name,
      summary: row.summary,
      detail: row.detail,
      metadata: row.metadata ?? {},
      entityDeleted: row.entity_exists === false,
      href: hrefFor(row),
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
    total: Number(totalRows[0]?.total ?? 0),
    actors: actorRows
      .map((a) => ({
        userId: a.actor_user_id,
        name: a.actor_name,
        role: a.actor_role,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});
