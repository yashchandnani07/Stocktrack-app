#!/usr/bin/env node
/**
 * StockTrack seed — replicates the original demo seed data exactly (same ids, counters,
 * entries, dates relative to the seed day) into Neon Postgres.
 *
 * Usage:
 *   node --env-file=.env.local scripts/seed.mjs           # idempotent upsert
 *   node --env-file=.env.local scripts/seed.mjs --reset   # truncate + reseed
 *
 * Env:
 *   DATABASE_URL          required. Override to target another database,
 *                         e.g. the stocktrack_test database for tests.
 *   SEED_OWNER_ID / SEED_OWNER_PASSWORD   owner login (created/updated if set)
 *   SEED_STAFF_ID / SEED_STAFF_PASSWORD   staff login, linked to staff-prashant
 *   SEED_OWNER_DISPLAY_NAME / SEED_STAFF_DISPLAY_NAME   optional
 *
 * Passwords are read from env at seed time only and stored as scrypt hashes.
 * Never commit or print them. Without the SEED_* vars, data is seeded but
 * login users are left untouched.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, scryptSync } from "node:crypto";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";

// Behind a corporate/VM https proxy, ws needs an explicit proxy agent
// (fetch-based drivers pick the proxy up from env, ws does not).
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
neonConfig.webSocketConstructor = proxy
  ? class extends ws {
      constructor(url, protocols) {
        super(url, protocols, { agent: new HttpsProxyAgent(proxy) });
      }
    }
  : ws;

const reset = process.argv.includes("--reset");
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set. Run with: node --env-file=.env.local scripts/seed.mjs");
  process.exit(1);
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

function daysAgo(days, hour = 11, minute = 24) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

// --- Seed data: exact copy of the original demo seed ------------------------------
const businesses = [
  { id: "biz-gd", name: "GD" },
  { id: "biz-glow", name: "Glow" },
];
const categories = [
  { id: "cat-bb", businessId: "biz-gd", name: "BB" },
  { id: "cat-bgd", businessId: "biz-gd", name: "BGD" },
  { id: "cat-bk", businessId: "biz-gd", name: "BK" },
  { id: "cat-bh", businessId: "biz-gd", name: "Bh" },
  { id: "cat-dnsh", businessId: "biz-gd", name: "Dnsh toys" },
  { id: "cat-figures", businessId: "biz-gd", name: "Figures" },
  { id: "cat-gw", businessId: "biz-gd", name: "GW" },
  { id: "cat-hunter", businessId: "biz-gd", name: "Hunter" },
  { id: "cat-kgn", businessId: "biz-gd", name: "KGN" },
  { id: "cat-metal", businessId: "biz-gd", name: "Metal" },
  { id: "cat-glow-figures", businessId: "biz-glow", name: "Figures" },
  { id: "cat-glow-metal", businessId: "biz-glow", name: "Metal" },
];
const items = [
  { id: "item-panda", businessId: "biz-gd", categoryId: "cat-figures", name: "12panda gks242", barcode: "8901001001", unit: "Piece", openingStock: 0, purchasePrice: 180, salePrice: 350, createdAt: daysAgo(129) },
  { id: "item-a", businessId: "biz-gd", categoryId: "cat-bb", name: "A", barcode: "", unit: "Piece", openingStock: 89.9, purchasePrice: 40, salePrice: 75, createdAt: daysAgo(120) },
  { id: "item-bamerica", businessId: "biz-gd", categoryId: "cat-bh", name: "Bamerica", barcode: "8901001002", unit: "Piece", openingStock: 5, purchasePrice: 220, salePrice: 420, createdAt: daysAgo(110) },
  { id: "item-banya", businessId: "biz-gd", categoryId: "cat-bh", name: "Banya", barcode: "", unit: "Piece", openingStock: 0, purchasePrice: 150, salePrice: 299, createdAt: daysAgo(105) },
  { id: "item-bhatman", businessId: "biz-gd", categoryId: "cat-figures", name: "Bhatman", barcode: "8901001003", unit: "Piece", openingStock: 24, purchasePrice: 260, salePrice: 499, createdAt: daysAgo(100) },
  { id: "item-tmetal-car", businessId: "biz-gd", categoryId: "cat-metal", name: "tmetal car 350", barcode: "8901001004", unit: "Piece", openingStock: 14, purchasePrice: 210, salePrice: 350, createdAt: daysAgo(95) },
  { id: "item-metal-bike", businessId: "biz-gd", categoryId: "cat-metal", name: "metal bike 220", barcode: "8901001005", unit: "Piece", openingStock: 31, purchasePrice: 140, salePrice: 220, createdAt: daysAgo(90) },
  { id: "item-hunter-gun", businessId: "biz-gd", categoryId: "cat-hunter", name: "hunter gun big", barcode: "", unit: "Piece", openingStock: 18, purchasePrice: 320, salePrice: 599, createdAt: daysAgo(88) },
  { id: "item-hunter-knife", businessId: "biz-gd", categoryId: "cat-hunter", name: "hunter knife set", barcode: "", unit: "Piece", openingStock: 9, purchasePrice: 190, salePrice: 349, createdAt: daysAgo(86) },
  { id: "item-kgn-robot", businessId: "biz-gd", categoryId: "cat-kgn", name: "kgn robot dance", barcode: "8901001006", unit: "Piece", openingStock: 42, purchasePrice: 280, salePrice: 549, createdAt: daysAgo(84) },
  { id: "item-dnsh-teddy", businessId: "biz-gd", categoryId: "cat-dnsh", name: "dnsh teddy small", barcode: "", unit: "Piece", openingStock: 16, purchasePrice: 120, salePrice: 249, createdAt: daysAgo(80) },
  { id: "item-bgd-lamp", businessId: "biz-gd", categoryId: "cat-bgd", name: "bgd lamp table", barcode: "", unit: "Piece", openingStock: 7, purchasePrice: 450, salePrice: 899, createdAt: daysAgo(78) },
  { id: "item-bk-clock", businessId: "biz-gd", categoryId: "cat-bk", name: "bk wall clock", barcode: "", unit: "Piece", openingStock: 11, purchasePrice: 230, salePrice: 449, createdAt: daysAgo(75) },
  { id: "item-figure-hero", businessId: "biz-gd", categoryId: "cat-figures", name: "figure hero 12 inch", barcode: "8901001007", unit: "Piece", openingStock: 27, purchasePrice: 390, salePrice: 749, createdAt: daysAgo(70) },
  { id: "item-metal-plane", businessId: "biz-gd", categoryId: "cat-metal", name: "metal plane silver", barcode: "", unit: "Piece", openingStock: 6, purchasePrice: 520, salePrice: 999, createdAt: daysAgo(65) },
  { id: "item-glow-star", businessId: "biz-glow", categoryId: "cat-glow-figures", name: "glow star figure", barcode: "8902001001", unit: "Piece", openingStock: 20, purchasePrice: 160, salePrice: 320, createdAt: daysAgo(60) },
  { id: "item-glow-car", businessId: "biz-glow", categoryId: "cat-glow-metal", name: "glow metal car", barcode: "", unit: "Piece", openingStock: 13, purchasePrice: 200, salePrice: 399, createdAt: daysAgo(58) },
];
const parties = [
  { id: "party-4th", businessId: "biz-gd", name: "4th setup", phone: "9000000001", type: "customer" },
  { id: "party-alto", businessId: "biz-gd", name: "Alto", phone: "9000000002", type: "supplier" },
  { id: "party-amanora", businessId: "biz-gd", name: "Amanora", phone: "9000000003", type: "customer" },
  { id: "party-ecco", businessId: "biz-gd", name: "Ecco", phone: "9000000004", type: "supplier" },
  { id: "party-missing", businessId: "biz-gd", name: "missing", phone: "", type: "both" },
  { id: "party-glow-alto", businessId: "biz-glow", name: "Alto", phone: "9000000002", type: "supplier" },
];
const staff = [
  { id: "staff-owner", name: "Owner", phone: "9000000010", role: "owner", businessId: null, addedOn: daysAgo(400) },
  { id: "staff-prashant", name: "prashant", phone: "9000000011", role: "operator", businessId: "biz-gd", addedOn: daysAgo(105) },
  { id: "staff-uttara", name: "uttara", phone: "9000000012", role: null, businessId: null, addedOn: daysAgo(12) },
];
const entries = [
  { id: "entry-p6", businessId: "biz-gd", type: "purchase", number: "P6", date: daysAgo(16, 12, 5), partyId: "party-alto", addedBy: "Owner", note: "", lines: [{ itemId: "item-tmetal-car", qty: 10, rate: 210 }, { itemId: "item-metal-bike", qty: 12, rate: 140 }] },
  { id: "entry-out3294", businessId: "biz-gd", type: "store_out", number: "OUT3294", date: daysAgo(9, 18, 40), partyId: "party-4th", addedBy: "prashant", note: "", lines: [{ itemId: "item-kgn-robot", qty: 3, rate: 549 }] },
  { id: "entry-s41", businessId: "biz-gd", type: "sale", number: "S41", date: daysAgo(6, 13, 15), partyId: "party-amanora", addedBy: "Owner", note: "", lines: [{ itemId: "item-figure-hero", qty: 2, rate: 749 }, { itemId: "item-bhatman", qty: 4, rate: 499 }] },
  { id: "entry-p7", businessId: "biz-gd", type: "purchase", number: "P7", date: daysAgo(4, 11, 24), partyId: "party-ecco", addedBy: "Owner", note: "", lines: [{ itemId: "item-bamerica", qty: 6, rate: 220 }, { itemId: "item-hunter-gun", qty: 5, rate: 320 }] },
  { id: "entry-out3295", businessId: "biz-gd", type: "store_out", number: "OUT3295", date: daysAgo(2, 19, 5), partyId: null, addedBy: "prashant", note: "", lines: [{ itemId: "item-metal-bike", qty: 2, rate: 220 }] },
  { id: "entry-out3296", businessId: "biz-gd", type: "store_out", number: "OUT3296", date: daysAgo(1, 20, 52), partyId: null, addedBy: "prashant", note: "", lines: [{ itemId: "item-tmetal-car", qty: 1, rate: 350 }] },
  { id: "entry-in18", businessId: "biz-gd", type: "store_in", number: "IN18", date: daysAgo(1, 10, 30), partyId: null, addedBy: "prashant", note: "", lines: [{ itemId: "item-dnsh-teddy", qty: 8, rate: 120 }] },
  { id: "entry-s42", businessId: "biz-gd", type: "sale", number: "S42", date: daysAgo(0, 12, 10), partyId: "party-4th", addedBy: "Owner", note: "", lines: [{ itemId: "item-tmetal-car", qty: 2, rate: 350 }] },
  { id: "entry-glow-p3", businessId: "biz-glow", type: "purchase", number: "P3", date: daysAgo(5, 11, 0), partyId: "party-glow-alto", addedBy: "Owner", note: "", lines: [{ itemId: "item-glow-star", qty: 10, rate: 160 }] },
];
const counters = {
  "biz-gd:purchase": 8,
  "biz-gd:store_in": 19,
  "biz-gd:sale": 43,
  "biz-gd:store_out": 3297,
  "biz-glow:purchase": 4,
  "biz-glow:store_in": 1,
  "biz-glow:sale": 1,
  "biz-glow:store_out": 1,
};
// --- end seed data ----------------------------------------------------------

const ownerId = process.env.SEED_OWNER_ID?.trim().toLowerCase() || null;
const staffLoginId = process.env.SEED_STAFF_ID?.trim().toLowerCase() || null;
const users = [];
if (ownerId && process.env.SEED_OWNER_PASSWORD) {
  users.push({
    id: ownerId,
    passwordHash: hashPassword(process.env.SEED_OWNER_PASSWORD),
    role: "owner",
    staffId: null,
    displayName: process.env.SEED_OWNER_DISPLAY_NAME || "Akash (Owner)",
  });
}
if (staffLoginId && process.env.SEED_STAFF_PASSWORD) {
  users.push({
    id: staffLoginId,
    passwordHash: hashPassword(process.env.SEED_STAFF_PASSWORD),
    role: "staff",
    staffId: "staff-prashant",
    displayName: process.env.SEED_STAFF_DISPLAY_NAME || "prashant",
  });
}
const seededUserIds = new Set(users.map((u) => u.id));
const userIdForAddedBy = (addedBy) => {
  const id = addedBy === "Owner" ? ownerId : addedBy === "prashant" ? staffLoginId : null;
  return id && seededUserIds.has(id) ? id : null;
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schemaSql = readFileSync(join(root, "schema.sql"), "utf8");

const pool = new Pool({ connectionString });
const client = await pool.connect();
try {
  await client.query(schemaSql);
  await client.query("begin");
  if (reset) {
    await client.query(
      "truncate login_attempts, sessions, entry_lines, entries, entry_counters, users, staff, parties, items, categories, businesses cascade"
    );
  }
  for (const b of businesses) {
    await client.query(
      "insert into businesses (id, name) values ($1, $2) on conflict (id) do update set name = excluded.name",
      [b.id, b.name]
    );
  }
  for (const c of categories) {
    await client.query(
      "insert into categories (id, business_id, name) values ($1, $2, $3) on conflict (id) do update set business_id = excluded.business_id, name = excluded.name",
      [c.id, c.businessId, c.name]
    );
  }
  for (const i of items) {
    await client.query(
      `insert into items (id, business_id, category_id, name, barcode, unit, opening_stock, purchase_price, sale_price, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (id) do update set business_id=excluded.business_id, category_id=excluded.category_id,
         name=excluded.name, barcode=excluded.barcode, unit=excluded.unit,
         opening_stock=excluded.opening_stock, purchase_price=excluded.purchase_price,
         sale_price=excluded.sale_price, created_at=excluded.created_at`,
      [i.id, i.businessId, i.categoryId, i.name, i.barcode, i.unit, i.openingStock, i.purchasePrice, i.salePrice, i.createdAt]
    );
  }
  for (const p of parties) {
    await client.query(
      "insert into parties (id, business_id, name, phone, type) values ($1,$2,$3,$4,$5) on conflict (id) do update set business_id=excluded.business_id, name=excluded.name, phone=excluded.phone, type=excluded.type",
      [p.id, p.businessId, p.name, p.phone, p.type]
    );
  }
  for (const s of staff) {
    await client.query(
      "insert into staff (id, name, phone, role, business_id, added_on) values ($1,$2,$3,$4,$5,$6) on conflict (id) do update set name=excluded.name, phone=excluded.phone, role=excluded.role, business_id=excluded.business_id, added_on=excluded.added_on",
      [s.id, s.name, s.phone, s.role, s.businessId, s.addedOn]
    );
  }
  for (const u of users) {
    await client.query(
      `insert into users (id, password_hash, role, staff_id, display_name) values ($1,$2,$3,$4,$5)
       on conflict (id) do update set password_hash=excluded.password_hash, role=excluded.role,
         staff_id=excluded.staff_id, display_name=excluded.display_name`,
      [u.id, u.passwordHash, u.role, u.staffId, u.displayName]
    );
  }
  for (const e of entries) {
    await client.query(
      `insert into entries (id, business_id, type, number, date, party_id, added_by, added_by_user_id, note)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (id) do update set business_id=excluded.business_id, type=excluded.type,
         number=excluded.number, date=excluded.date, party_id=excluded.party_id,
         added_by=excluded.added_by, added_by_user_id=excluded.added_by_user_id, note=excluded.note`,
      [e.id, e.businessId, e.type, e.number, e.date, e.partyId, e.addedBy, userIdForAddedBy(e.addedBy), e.note]
    );
    await client.query("delete from entry_lines where entry_id = $1", [e.id]);
    for (const l of e.lines) {
      await client.query(
        "insert into entry_lines (entry_id, item_id, qty, rate) values ($1,$2,$3,$4)",
        [e.id, l.itemId, l.qty, l.rate]
      );
    }
  }
  for (const [key, next] of Object.entries(counters)) {
    const [businessId, type] = key.split(":");
    // Never move a counter backwards on a non-reset reseed.
    await client.query(
      `insert into entry_counters (business_id, type, next_number) values ($1,$2,$3)
       on conflict (business_id, type) do update
         set next_number = greatest(entry_counters.next_number, excluded.next_number)`,
      [businessId, type, next]
    );
  }
  await client.query("commit");

  const counts = {};
  for (const t of ["businesses", "categories", "items", "parties", "staff", "users", "entries", "entry_lines", "entry_counters", "sessions"]) {
    const { rows } = await client.query(`select count(*)::int as n from ${t}`);
    counts[t] = rows[0].n;
  }
  const db = (await client.query("select current_database() as db")).rows[0].db;
  console.log(`Seeded database "${db}"${reset ? " (reset)" : ""}. Row counts:`, counts);
  if (!users.length) {
    console.log("Note: no SEED_* login env set — login users left untouched.");
  }
} catch (err) {
  await client.query("rollback").catch(() => {});
  console.error("Seed failed:", err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
