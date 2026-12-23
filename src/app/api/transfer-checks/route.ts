import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { requireUser } from "@/lib/server/auth";
import { handle, iso, num } from "@/lib/server/http";
import { latestCheckSummaries } from "@/lib/server/checks";

export const runtime = "nodejs";

/**
 * Recent Stock Out entries across all warehouses, for the transfer
 * checker discovery list ("Stock Out to check" on the Entries page).
 * Any logged-in user may check any Stock Out entry, so a receiver
 * whose bootstrap payload does not carry an entry (another
 * warehouse, or no warehouse assigned) can still find it here.
 * Payload: entry sent lines + latest check summary only — never
 * stock totals or inventory quantities.
 */
export const GET = handle(async (req) => {
  await requireUser(req);
  const [rows, checks] = await Promise.all([
    query<{
      id: string;
      business_id: string;
      business_name: string;
      number: string;
      date: string | Date;
      party_name: string | null;
      added_by: string;
      lines: {
        itemId: string;
        name: string;
        unit: string;
        qty: string | number;
      }[];
    }>(
      `select e.id, e.business_id, b.name as business_name, e.number,
              e.date, p.name as party_name, e.added_by,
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
        where e.type = 'store_out'
        order by e.date desc, e.id desc
        limit 100`
    ),
    latestCheckSummaries(null),
  ]);

  return NextResponse.json({
    ok: true,
    entries: rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      businessName: r.business_name,
      number: r.number,
      date: iso(r.date),
      partyName: r.party_name,
      addedBy: r.added_by,
      lines: (r.lines ?? []).map((l) => ({
        itemId: l.itemId,
        name: l.name,
        unit: l.unit,
        qty: num(l.qty),
      })),
      check: checks.get(r.id) ?? null,
    })),
  });
});
