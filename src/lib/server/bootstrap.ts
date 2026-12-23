import { query } from "./db";
import type { AuthUser } from "./auth";
import { iso, num } from "./http";
import { ENTRY_TYPES, serializeEntry, type EntryRow } from "./entries";
import { latestCheckSummaries } from "./checks";

/**
 * The bootstrap payload: everything the client store needs in one
 * response, including the caller's identity (`user` + `session`) so the
 * client never needs a separate /api/auth/me round trip on load or
 * login. All section queries run in parallel (HTTP driver, no pool cap).
 *
 * Payload trims (Phase 4): no `permissions` object (the client derives
 * it from session + staff row; server-side enforcement is unaffected)
 * and no item `createdAt` (unused by the UI).
 */

interface BusinessRow { id: string; name: string }
interface CategoryRow { id: string; business_id: string; name: string }
interface CounterRow { business_id: string; type: string; next_number: number }
interface LineRow { entry_id: string; item_id: string; qty: string }

function countersObject(rows: CounterRow[], businessIds: string[], types: string[]) {
  const counters: Record<string, number> = {};
  for (const b of businessIds) {
    for (const t of types) counters[`${b}:${t}`] = 1;
  }
  for (const r of rows) counters[`${r.business_id}:${r.type}`] = r.next_number;
  return counters;
}

function groupLines(rows: LineRow[]) {
  const map = new Map<string, { itemId: string; qty: number }[]>();
  for (const r of rows) {
    const list = map.get(r.entry_id) ?? [];
    list.push({ itemId: r.item_id, qty: num(r.qty) });
    map.set(r.entry_id, list);
  }
  return map;
}

function identity(user: AuthUser) {
  return {
    user: {
      id: user.id,
      role: user.role,
      staffId: user.staffId,
      displayName: user.displayName,
    },
    session: { role: user.role, staffId: user.staffId, authId: user.id },
  };
}

async function ownerBootstrap(user: AuthUser) {
  const [businesses, categories, items, parties, staff, entries, lines, counters, checks] =
    await Promise.all([
      query<BusinessRow>("select id, name from businesses order by created_at, name"),
      query<CategoryRow>("select id, business_id, name from categories order by name"),
      query<Record<string, unknown>>(
        `select i.id, i.business_id, i.category_id, i.name, i.barcode, i.unit,
                i.opening_stock, i.low_stock_threshold,
                coalesce(sum(case when e.type = 'store_in' then l.qty end), 0) as total_in,
                coalesce(sum(case when e.type = 'store_out' then l.qty end), 0) as total_out
           from items i
           left join entry_lines l on l.item_id = i.id
           left join entries e on e.id = l.entry_id
          group by i.id
          order by i.name`
      ),
      query<Record<string, unknown>>(
        "select id, business_id, name, phone from parties order by name"
      ),
      query<Record<string, unknown>>(
        "select id, name, phone, role, business_id, added_on from staff order by added_on, name"
      ),
      query<EntryRow>(
        `select id, business_id, type, number, date, party_id, added_by, note
           from entries order by date desc, id desc`
      ),
      query<LineRow>(
        "select entry_id, item_id, qty from entry_lines order by id"
      ),
      query<CounterRow>("select business_id, type, next_number from entry_counters"),
      // Latest transfer-check summary per Stock Out entry (badge).
      latestCheckSummaries(null),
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
        lowStockThreshold:
          i.low_stock_threshold === null || i.low_stock_threshold === undefined
            ? null
            : num(i.low_stock_threshold),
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
    })),
    staff: staff.map((s) => ({
      id: s.id as string,
      name: s.name as string,
      phone: s.phone as string,
      role: (s.role as string | null) ?? null,
      businessId: (s.business_id as string | null) ?? null,
      addedOn: iso(s.added_on),
    })),
    entries: entries.map((e) =>
      serializeEntry(e, linesByEntry.get(e.id) ?? [], checks)
    ),
    counters: countersObject(counters, businesses.map((b) => b.id), ENTRY_TYPES),
    currentBusinessId: businesses[0]?.id ?? null,
    ...identity(user),
  };
}

/**
 * Staff bootstrap is filtered here, server-side: assigned business only,
 * no stock quantities/phones. Entries are their own (Stock In + Out)
 * PLUS other people's Stock Out entries in the assigned warehouse, so
 * the receiver can verify a transfer someone else sent (transfer
 * checker; Stock Out in other warehouses is reached via the
 * /api/transfer-checks discovery list). Other people's Stock In
 * entries stay invisible, and the
 * only quantities staff ever receive are entry sent quantities and
 * check results -- never inventory/stock totals.
 */
async function staffBootstrap(user: AuthUser) {
  const businessId = user.assignedBusinessId;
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
      ...identity(user),
    };
  }

  const [businesses, categories, items, parties, entries, lines, counters, checks] =
    await Promise.all([
      query<BusinessRow>("select id, name from businesses where id = $1", [businessId]),
      query<CategoryRow>(
        "select id, business_id, name from categories where business_id = $1 order by name",
        [businessId]
      ),
      // No stock columns selected at all for staff.
      query<Record<string, unknown>>(
        `select id, business_id, category_id, name, barcode, unit
           from items where business_id = $1 order by name`,
        [businessId]
      ),
      query<{ id: string; name: string }>(
        "select id, name from parties where business_id = $1 order by name",
        [businessId]
      ),
      // Own entries (both types) + anyone's Stock Out in this
      // warehouse (transfer checker). Others' Stock In stays hidden.
      query<EntryRow>(
        `select id, business_id, type, number, date, party_id, added_by, note
           from entries
          where business_id = $1
            and (added_by_user_id = $2
                 or (added_by_user_id is null and added_by = $3)
                 or type = 'store_out')
          order by date desc, id desc`,
        [businessId, user.id, user.staffName ?? ""]
      ),
      query<LineRow>(
        `select l.entry_id, l.item_id, l.qty
           from entry_lines l
           join entries e on e.id = l.entry_id
          where e.business_id = $1
            and (e.added_by_user_id = $2
                 or (e.added_by_user_id is null and e.added_by = $3)
                 or e.type = 'store_out')
          order by l.id`,
        [businessId, user.id, user.staffName ?? ""]
      ),
      query<CounterRow>(
        `select business_id, type, next_number from entry_counters
          where business_id = $1 and type in ('store_in', 'store_out')`,
        [businessId]
      ),
      latestCheckSummaries(businessId),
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
      serializeEntry(e, linesByEntry.get(e.id) ?? [], checks)
    ),
    counters: countersObject(counters, [businessId], ["store_in", "store_out"]),
    currentBusinessId: businessId,
    ...identity(user),
  };
}

export async function buildBootstrap(user: AuthUser) {
  return user.role === "owner" ? ownerBootstrap(user) : staffBootstrap(user);
}
