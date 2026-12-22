import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import { permissionsFor, requireUser, type AuthUser } from "@/lib/server/auth";
import { handle, iso, num } from "@/lib/server/http";
import { ENTRY_TYPES, serializeEntry, type EntryRow } from "@/lib/server/entries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BusinessRow { id: string; name: string }
interface CategoryRow { id: string; business_id: string; name: string }
interface CounterRow { business_id: string; type: string; next_number: number }
interface LineRow { entry_id: string; item_id: string; qty: string; rate: string }

function countersObject(rows: CounterRow[], businessIds: string[], types: string[]) {
  const counters: Record<string, number> = {};
  for (const b of businessIds) {
    for (const t of types) counters[`${b}:${t}`] = 1;
  }
  for (const r of rows) counters[`${r.business_id}:${r.type}`] = r.next_number;
  return counters;
}

function groupLines(rows: LineRow[]) {
  const map = new Map<string, { itemId: string; qty: number; rate: number }[]>();
  for (const r of rows) {
    const list = map.get(r.entry_id) ?? [];
    list.push({ itemId: r.item_id, qty: num(r.qty), rate: num(r.rate) });
    map.set(r.entry_id, list);
  }
  return map;
}

async function ownerBootstrap(user: AuthUser) {
  const [businesses, categories, items, parties, staff, entries, lines, counters] =
    await Promise.all([
      query<BusinessRow>("select id, name from businesses order by created_at, name"),
      query<CategoryRow>("select id, business_id, name from categories order by name"),
      query<Record<string, unknown>>(
        `select i.id, i.business_id, i.category_id, i.name, i.barcode, i.unit,
                i.opening_stock, i.purchase_price, i.sale_price, i.low_stock_threshold, i.created_at,
                coalesce(sum(case when e.type in ('purchase','store_in') then l.qty end), 0) as total_in,
                coalesce(sum(case when e.type in ('sale','store_out') then l.qty end), 0) as total_out
           from items i
           left join entry_lines l on l.item_id = i.id
           left join entries e on e.id = l.entry_id
          group by i.id
          order by i.name`
      ),
      query<Record<string, unknown>>(
        "select id, business_id, name, phone, type from parties order by name"
      ),
      query<Record<string, unknown>>(
        "select id, name, phone, role, business_id, added_on from staff order by added_on, name"
      ),
      query<EntryRow>(
        `select id, business_id, type, number, date, party_id, added_by, note
           from entries order by date desc, id desc`
      ),
      query<LineRow>(
        "select entry_id, item_id, qty, rate from entry_lines order by id"
      ),
      query<CounterRow>("select business_id, type, next_number from entry_counters"),
    ]);

  const linesByEntry = groupLines(lines);
  return {
    businesses: businesses.map((b) => ({ id: b.id, name: b.name })),
    categories: categories.map((c) => ({
      id: c.id,
      businessId: c.business_id,
      name: c.name,
    })),
    items: items.map((i) => {
      const openingStock = num(i.opening_stock);
      const totalIn = num(i.total_in);
      const totalOut = num(i.total_out);
      return {
        id: i.id as string,
        businessId: i.business_id as string,
        categoryId: (i.category_id as string | null) ?? null,
        name: i.name as string,
        barcode: i.barcode as string,
        unit: i.unit as string,
        openingStock,
        purchasePrice: num(i.purchase_price),
        salePrice: num(i.sale_price),
        lowStockThreshold:
          i.low_stock_threshold === null || i.low_stock_threshold === undefined
            ? null
            : num(i.low_stock_threshold),
        createdAt: iso(i.created_at),
        totalIn,
        totalOut,
        availableStock: Math.round((openingStock + totalIn - totalOut) * 100) / 100,
      };
    }),
    parties: parties.map((p) => ({
      id: p.id as string,
      businessId: p.business_id as string,
      name: p.name as string,
      phone: p.phone as string,
      type: p.type as string,
    })),
    staff: staff.map((s) => ({
      id: s.id as string,
      name: s.name as string,
      phone: s.phone as string,
      role: (s.role as string | null) ?? null,
      businessId: (s.business_id as string | null) ?? null,
      addedOn: iso(s.added_on),
    })),
    entries: entries.map((e) => serializeEntry(e, linesByEntry.get(e.id) ?? [])),
    counters: countersObject(counters, businesses.map((b) => b.id), ENTRY_TYPES),
    currentBusinessId: businesses[0]?.id ?? null,
    session: { role: user.role, staffId: user.staffId, authId: user.id },
    permissions: permissionsFor(user),
  };
}

/**
 * Staff bootstrap is filtered here, server-side: assigned business only,
 * no prices/stock/money/phones, only their own entries with rates zeroed.
 */
async function staffBootstrap(user: AuthUser) {
  const businessId = user.assignedBusinessId;
  const base = {
    session: { role: user.role, staffId: user.staffId, authId: user.id },
    permissions: permissionsFor(user),
  };
  if (!businessId || !user.staffId) {
    return {
      businesses: [],
      categories: [],
      items: [],
      parties: [],
      staff: user.staffId
        ? [{ id: user.staffId, name: user.staffName ?? user.displayName, role: user.staffRole, businessId: null }]
        : [],
      entries: [],
      counters: {},
      currentBusinessId: null,
      ...base,
    };
  }

  const [businesses, categories, items, parties, entries, lines, counters] =
    await Promise.all([
      query<BusinessRow>("select id, name from businesses where id = $1", [businessId]),
      query<CategoryRow>(
        "select id, business_id, name from categories where business_id = $1 order by name",
        [businessId]
      ),
      // No price/stock/threshold columns selected at all for staff.
      query<Record<string, unknown>>(
        `select id, business_id, category_id, name, barcode, unit
           from items where business_id = $1 order by name`,
        [businessId]
      ),
      query<{ id: string; name: string }>(
        "select id, name from parties where business_id = $1 order by name",
        [businessId]
      ),
      query<EntryRow>(
        `select id, business_id, type, number, date, party_id, added_by, note
           from entries
          where business_id = $1
            and (added_by_user_id = $2 or (added_by_user_id is null and added_by = $3))
          order by date desc, id desc`,
        [businessId, user.id, user.staffName ?? ""]
      ),
      query<LineRow>(
        `select l.entry_id, l.item_id, l.qty, 0 as rate
           from entry_lines l
           join entries e on e.id = l.entry_id
          where e.business_id = $1
            and (e.added_by_user_id = $2 or (e.added_by_user_id is null and e.added_by = $3))
          order by l.id`,
        [businessId, user.id, user.staffName ?? ""]
      ),
      query<CounterRow>(
        `select business_id, type, next_number from entry_counters
          where business_id = $1 and type in ('store_in', 'store_out')`,
        [businessId]
      ),
    ]);

  const linesByEntry = groupLines(lines);
  return {
    businesses: businesses.map((b) => ({ id: b.id, name: b.name })),
    categories: categories.map((c) => ({
      id: c.id,
      businessId: c.business_id,
      name: c.name,
    })),
    items: items.map((i) => ({
      id: i.id as string,
      businessId: i.business_id as string,
      categoryId: (i.category_id as string | null) ?? null,
      name: i.name as string,
      barcode: i.barcode as string,
      unit: i.unit as string,
    })),
    parties: parties.map((p) => ({ id: p.id, name: p.name })),
    staff: [
      {
        id: user.staffId,
        name: user.staffName ?? user.displayName,
        role: user.staffRole,
        businessId,
      },
    ],
    entries: entries.map((e) =>
      serializeEntry(e, linesByEntry.get(e.id) ?? [], true)
    ),
    counters: countersObject(counters, [businessId], ["store_in", "store_out"]),
    currentBusinessId: businessId,
    ...base,
  };
}

export const GET = handle(async (req) => {
  const user = await requireUser(req);
  const data =
    user.role === "owner" ? await ownerBootstrap(user) : await staffBootstrap(user);
  return NextResponse.json(data);
});
