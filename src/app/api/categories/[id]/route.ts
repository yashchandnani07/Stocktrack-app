import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireOwner } from "@/lib/server/auth";
import { fail, handle, readBody, reqString } from "@/lib/server/http";
import {
  activityInsertSql,
  activityParams,
  actorName,
} from "@/lib/server/activity";

export const runtime = "nodejs";

export const PATCH = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  const body = await readBody(req);
  const name = reqString(body, "name", "Enter a category name.");

  const rows = await query<{ business_id: string; name: string }>(
    "select business_id, name from categories where id = $1",
    [id]
  );
  if (!rows.length) fail(404, "Category not found.");
  const dup = await query(
    "select id from categories where business_id = $1 and lower(name) = lower($2) and id <> $3",
    [rows[0].business_id, name, id]
  );
  if (dup.length) fail(409, "This category already exists.");

  await query(
    `with updated as (
       update categories set name = $1 where id = $2 returning id
     ), logged as (${activityInsertSql(3, "updated")})
     select id from updated`,
    [
      name,
      id,
      ...activityParams(user, {
        action: "category.edit",
        entityType: "category",
        entityId: id,
        entityLabel: name,
        businessId: rows[0].business_id,
        summary: `${actorName(user)} edited category "${rows[0].name}"`,
        detail:
          rows[0].name !== name
            ? `Name: "${rows[0].name}" → "${name}"`
            : "Saved with no changes",
        metadata: { before: { name: rows[0].name }, after: { name } },
      }),
    ]
  );
  const category = { id, businessId: rows[0].business_id, name };
  return NextResponse.json({ ok: true, value: category, category });
});

export const DELETE = handle(async (req, { params }) => {
  const user = await requireOwner(req);
  const { id } = await params;
  // Items in this category keep existing with category_id set null (FK).
  // Snapshot name/warehouse for the log before the row goes away;
  // the log insert rides in the same statement as the delete.
  const existing = await query<{ business_id: string; name: string }>(
    "select business_id, name from categories where id = $1",
    [id]
  );
  if (!existing.length) fail(404, "Category not found.");
  const rows = await query<{ id: string }>(
    `with deleted as (
       delete from categories where id = $1 returning id
     ), logged as (${activityInsertSql(2, "deleted")})
     select id from deleted`,
    [
      id,
      ...activityParams(user, {
        action: "category.delete",
        entityType: "category",
        entityId: id,
        entityLabel: existing[0].name,
        businessId: existing[0].business_id,
        summary: `${actorName(user)} deleted category "${existing[0].name}"`,
        detail: "Items in this category now have no category",
      }),
    ]
  );
  if (!rows.length) fail(404, "Category not found.");
  return NextResponse.json({ ok: true });
});
