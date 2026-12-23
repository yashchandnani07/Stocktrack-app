#!/usr/bin/env node
/**
 * StockTrack test database setup — one isolated database per feature suite.
 *
 * Usage:
 *   node scripts/test-db.mjs <feature> [<feature>...] [--suffix <runid>]
 *   node scripts/test-db.mjs login items party --suffix a1b2c3
 *   node scripts/test-db.mjs <feature>... --suffix <runid> --drop
 *
 * Fast path (default): a pristine template database
 * (stocktrack_test_template) is seeded ONCE via scripts/seed.mjs --reset,
 * then each feature database is a logical clone of it: drop+create, then
 * schema.sql + every template row replayed as ONE neon HTTP transaction
 * batch (~1.3s per database, parallel-safe). Measured alternatives
 * (Dec 2026, from the VM): seed.mjs per suite 31-47s sequential and
 * ~130s each when run in parallel; CREATE DATABASE ... TEMPLATE ~9s
 * each and serialized (fails while any session touches the template).
 * The template is reseeded automatically when it is missing, when
 * schema.sql changed, when the seed day rolled over (seed dates are
 * relative to "today"), or when the TEST_/SEED_ login ids/passwords no
 * longer match the users inside it. Freshness is tracked in the database
 * COMMENT (schema hash + seed date + login ids; never passwords).
 *
 * Fallbacks, per feature: if the target database has live connections
 * (e.g. a dev server still serving it) and no --suffix was given, it is
 * reseeded in place with seed.mjs --reset instead of dropped+cloned.
 * --no-template forces the old in-place reseed for every feature.
 *
 * --suffix <runid> names databases stocktrack_test_<feature>_<runid> so
 * parallel runs (tests/run-all.mjs, other agents) never share a database
 * or a port. Suffixed databases are owned by the run: stray backends on
 * them are terminated before drop/clone, and --drop removes them.
 *
 * Connections: maintenance DDL (create/drop/clone) uses the direct
 * DATABASE_URL; seeding and row counts use DATABASE_URL_POOLED with the
 * database name swapped when available (~25% faster per query from the
 * VM, and the app itself now prefers the pooled endpoint — a test server
 * must have BOTH vars pointed at the test database, see run-all.mjs).
 *
 * The real database is never written to (only used as the maintenance
 * connection for CREATE/DROP DATABASE). Credential values are read from
 * env / .env.local and are never printed.
 */
import { spawn } from "node:child_process";
import { createHash, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, neon, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";

const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
neonConfig.webSocketConstructor = proxy
  ? class extends ws {
      constructor(url, protocols) {
        super(url, protocols, { agent: new HttpsProxyAgent(proxy) });
      }
    }
  : ws;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEBUG = process.env.TEST_DB_DEBUG === "1";
const t0 = Date.now();
function debug(label) {
  if (DEBUG) console.error(`test-db[debug] ${((Date.now() - t0) / 1000).toFixed(1)}s ${label}`);
}
// Template name is scoped to the login ids in use: concurrent runs with
// different TEST_ credentials (other agents, CI) each get their own
// template instead of reseeding over each other. Assigned after login
// env is parsed, below.
let TEMPLATE_DB = "stocktrack_test_template";

function fail(message) {
  console.error(`test-db: ${message}`);
  process.exit(1);
}

// --- Args --------------------------------------------------------------------
const args = process.argv.slice(2);
const features = [];
let suffix = "";
let drop = false;
let useTemplate = true;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--suffix") suffix = args[++i] || fail("--suffix needs a value");
  else if (a === "--drop") drop = true;
  else if (a === "--no-template") useTemplate = false;
  else if (a.startsWith("--")) fail(`unknown flag ${a}`);
  else features.push(a);
}
if (!features.length) {
  fail("usage: node scripts/test-db.mjs <feature> [<feature>...] [--suffix <runid>] [--no-template] [--drop]");
}
if (suffix && !/^[a-z0-9]+$/i.test(suffix)) fail(`invalid --suffix ${JSON.stringify(suffix)}: letters/digits only.`);
const suffixPart = suffix ? `_${suffix.toLowerCase()}` : "";

function dbNameFor(featureArg) {
  const feature = featureArg.toLowerCase().replace(/-/g, "_");
  if (!/^[a-z][a-z0-9_]*$/.test(feature)) {
    fail(`invalid feature name ${JSON.stringify(featureArg)}: use letters, digits, "-" and "_", starting with a letter.`);
  }
  const name = `stocktrack_test_${feature}${suffixPart}`;
  if (name.length > 63) fail(`database name ${name} exceeds Postgres' 63-char limit.`);
  return name;
}
const targets = features.map((f) => ({ feature: f, db: dbNameFor(f) }));

// --- Connection strings (env first, else .env.local; never printed) ----------
function envFileValues() {
  const envPath = join(root, ".env.local");
  const values = {};
  if (!existsSync(envPath)) return values;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return values;
}
const fileEnv = envFileValues();
const directBase = process.env.DATABASE_URL || fileEnv.DATABASE_URL;
const pooledBase = process.env.DATABASE_URL_POOLED || fileEnv.DATABASE_URL_POOLED || null;
if (!directBase) fail("DATABASE_URL is not set and no DATABASE_URL found in .env.local.");

function swapDb(url, db) {
  const u = new URL(url);
  u.pathname = "/" + db;
  return u.toString();
}
const directFor = (db) => swapDb(directBase, db);
const pooledFor = (db) => (pooledBase ? swapDb(pooledBase, db) : directFor(db));

const secrets = [directBase, pooledBase].filter(Boolean);
function redact(text) {
  let out = String(text ?? "");
  for (const secret of secrets) out = out.split(secret).join("<redacted>");
  return out.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "<redacted>");
}

// --- Login env (SEED_* wins, TEST_* fallback; values never printed) ----------
function loginEnv() {
  const env = { ...process.env };
  const pairs = [
    ["SEED_OWNER_ID", "TEST_OWNER_ID"],
    ["SEED_OWNER_PASSWORD", "TEST_OWNER_PASSWORD"],
    ["SEED_STAFF_ID", "TEST_STAFF_ID"],
    ["SEED_STAFF_PASSWORD", "TEST_STAFF_PASSWORD"],
  ];
  const missing = [];
  for (const [seedVar, testVar] of pairs) {
    if (!env[seedVar] && env[testVar]) env[seedVar] = env[testVar];
    if (!env[seedVar]) missing.push(seedVar);
  }
  return { env, missing };
}
const { env: seedEnvBase, missing: missingLogins } = loginEnv();
if (missingLogins.length && !drop) {
  console.error(
    `test-db: warning: ${missingLogins.join(", ")} not set (and no TEST_* fallback) — ` +
      `seed data will load but login users will not be created, so loginAs() will fail.`
  );
}
const ownerId = (seedEnvBase.SEED_OWNER_ID || "").trim().toLowerCase();
const staffId = (seedEnvBase.SEED_STAFF_ID || "").trim().toLowerCase();
if (ownerId || staffId) {
  const scope = createHash("sha256").update(`${ownerId}|${staffId}`).digest("hex").slice(0, 8);
  TEMPLATE_DB = `stocktrack_test_template_${scope}`;
}

// --- Maintenance connection ----------------------------------------------------
const maint = new Pool({ connectionString: directBase, max: 4 });
async function maintQuery(text, params) {
  return maint.query(text, params);
}
async function dbExists(db) {
  const { rows } = await maintQuery("select 1 from pg_database where datname = $1", [db]);
  return rows.length > 0;
}
async function terminateBackends(db, { idleOnly = false } = {}) {
  await maintQuery(
    `select pg_terminate_backend(pid) from pg_stat_activity
      where datname = $1 and pid <> pg_backend_pid()
        ${idleOnly ? "and state = 'idle'" : ""}`,
    [db]
  ).catch(() => {});
}

// --- Seed one database in place (slow path; pooled endpoint) -------------------
function seedInPlace(db) {
  return new Promise((resolve, reject) => {
    const env = {
      ...seedEnvBase,
      DATABASE_URL: pooledFor(db),
      DATABASE_URL_POOLED: pooledFor(db),
    };
    const child = spawn(process.execPath, [join(root, "scripts", "seed.mjs"), "--reset"], {
      cwd: root,
      env,
      encoding: "utf8",
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`seed --reset failed for ${db}: ${redact(out).trim().slice(-500)}`));
    });
  });
}

// --- Template freshness ---------------------------------------------------------
function schemaHash() {
  return createHash("sha256").update(readFileSync(join(root, "schema.sql"))).digest("hex").slice(0, 16);
}
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function templateMarker() {
  const raw = `stocktrack-test-template v1 schema=${schemaHash()} seeded=${localToday()} owner=${ownerId} staff=${staffId}`;
  return raw.replace(/[^a-z0-9@._= -]/gi, "");
}
async function readTemplateMarker() {
  const { rows } = await maintQuery(
    `select shobj_description(oid, 'pg_database') as comment from pg_database where datname = $1`,
    [TEMPLATE_DB]
  );
  return rows[0]?.comment || null;
}
function passwordMatches(password, stored) {
  const parts = String(stored || "").split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt" || !password) return false;
  try {
    const hash = scryptSync(password, Buffer.from(parts[1], "hex"), 64, { N: 16384, r: 8, p: 1 });
    const expected = Buffer.from(parts[2], "hex");
    return hash.length === expected.length && timingSafeEqual(hash, expected);
  } catch {
    return false;
  }
}
async function templateUsersMatch() {
  if (!ownerId && !staffId) return true; // no logins requested; marker covers it
  try {
    const sql = neon(pooledFor(TEMPLATE_DB));
    const rows = await sql.query("select id, password_hash from users");
    const byId = new Map(rows.map((r) => [r.id, r.password_hash]));
    if (ownerId && !passwordMatches(seedEnvBase.SEED_OWNER_PASSWORD, byId.get(ownerId))) return false;
    if (staffId && !passwordMatches(seedEnvBase.SEED_STAFF_PASSWORD, byId.get(staffId))) return false;
    return true;
  } catch {
    return false; // template missing/unreadable -> reseed
  }
}

/**
 * Ensure the template exists and is fresh. Serialized across processes with
 * an advisory lock so parallel runs don't reseed over each other.
 * Returns "fresh" | "reseeded".
 */
async function ensureTemplate() {
  const client = await maint.connect();
  try {
    debug("waiting for template lock");
    await client.query("select pg_advisory_lock(hashtext('stocktrack-test-template'))");
    debug("template lock acquired");
    const marker = templateMarker();
    const [exists, storedMarker, usersMatch] = await Promise.all([
      dbExists(TEMPLATE_DB),
      readTemplateMarker(),
      templateUsersMatch(),
    ]);
    debug(`freshness exists=${exists} marker=${storedMarker === marker} users=${usersMatch}`);
    if (exists && storedMarker === marker && usersMatch) {
      return "fresh";
    }
    if (!exists) {
      await client.query(`create database "${TEMPLATE_DB}"`).catch((err) => {
        if (err.code !== "42P04") throw err;
      });
    }
    console.log(`test-db: seeding template ${TEMPLATE_DB} (slow path, once per schema/day/login change)...`);
    const started = Date.now();
    await seedInPlace(TEMPLATE_DB);
    // COMMENT ON DATABASE takes no bind params; marker is sanitized instead.
    const safeMarker = marker.replace(/[^a-z0-9@._= -]/gi, "");
    await client.query(`comment on database "${TEMPLATE_DB}" is '${safeMarker}'`);
    // Seed pool backends linger idle on Neon and would block TEMPLATE clones.
    await terminateBackends(TEMPLATE_DB, { idleOnly: true });
    console.log(`test-db: template ready in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
    return "reseeded";
  } finally {
    await client.query("select pg_advisory_unlock(hashtext('stocktrack-test-template'))").catch(() => {});
    client.release();
  }
}

// --- Clone / reseed / drop one target -------------------------------------------
// --- Logical clone: dump template once, replay as ONE HTTP transaction ----
// CREATE DATABASE ... TEMPLATE measured ~9s per database on Neon (and
// fails while any session touches the template), and parallel seed.mjs
// runs degrade to ~130s each through the proxy. Instead: read the
// template's tables once (9 parallel HTTP queries, ~1.4s), then for each
// target drop+create the database (~0.7s) and replay schema.sql + all
// rows as a single neon HTTP transaction batch (~0.7s, one request).
// Measured ~1.3s per database, parallel-safe. Any failure falls back to
// the in-place seed.mjs reseed for that feature.
const KNOWN_TABLE_ORDER = [
  "businesses", "categories", "items", "parties", "staff",
  "users", "entries", "entry_lines", "entry_checks",
  "entry_check_lines", "entry_counters",
];
const SKIP_TABLES = new Set(["sessions", "login_attempts", "activity_logs"]);

function splitSql(sql) {
  const stmts = [];
  let cur = "", inStr = false, inComment = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i], n = sql[i + 1];
    if (inComment) { cur += c; if (c === "\n") inComment = false; continue; }
    if (inStr) {
      cur += c;
      if (c === "'") { if (n === "'") { cur += n; i++; } else inStr = false; }
      continue;
    }
    if (c === "-" && n === "-") { inComment = true; cur += c; continue; }
    if (c === "'") { inStr = true; cur += c; continue; }
    if (c === ";") {
      cur += c;
      if (cur.replace(/--.*$/gm, "").trim().length > 1) stmts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.replace(/--.*$/gm, "").trim()) stmts.push(cur);
  return stmts;
}

let templateDumpPromise = null;
function dumpTemplate() {
  if (!templateDumpPromise) {
    templateDumpPromise = (async () => {
      const sql = neon(pooledFor(TEMPLATE_DB));
      const tableRows = await sql.query(
        `select table_name from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'`
      );
      const present = tableRows.map((r) => r.table_name).filter((t) => !SKIP_TABLES.has(t));
      const tables = [
        ...KNOWN_TABLE_ORDER.filter((t) => present.includes(t)),
        ...present.filter((t) => !KNOWN_TABLE_ORDER.includes(t)).sort(),
      ];
      // One query for every table's rows (parallel HTTP queries contend
      // through the proxy; a single json_agg query is ~1 RTT).
      const rows = await sql.query(
        "select " +
          tables
            .map((t) => `(select coalesce(json_agg(x), '[]'::json) from "${t}" x) as "${t}"`)
            .join(", ")
      );
      const dump = {};
      for (const t of tables) dump[t] = rows[0][t] || [];
      debug("template dumped");
      return { tables, dump };
    })();
  }
  return templateDumpPromise;
}

async function logicalClone(db) {
  const { tables, dump } = await dumpTemplate();
  if (suffix) await terminateBackends(db);
  try {
    await maintQuery(`drop database if exists "${db}"`);
  } catch (err) {
    if (err.code === "55006") return false; // in use -> in-place reseed
    throw err;
  }
  await maintQuery(`create database "${db}"`);
  const sql = neon(pooledFor(db));
  const schemaStmts = splitSql(readFileSync(join(root, "schema.sql"), "utf8"));
  const queries = schemaStmts.map((s) => sql.query(s));
  for (const table of tables) {
    for (const row of dump[table]) {
      // Identity ids (entry_lines/entry_check_lines .id) are
      // regenerated; nothing references them.
      const cols = Object.keys(row).filter(
        (c) => !((table === "entry_lines" || table === "entry_check_lines") && c === "id")
      );
      queries.push(
        sql.query(
          `insert into "${table}" (${cols.map((c) => `"${c}"`).join(",")}) ` +
            `values (${cols.map((_, i) => "$" + (i + 1)).join(",")})`,
          cols.map((c) => (row[c] instanceof Date ? row[c].toISOString() : row[c]))
        )
      );
    }
  }
  await sql.transaction(queries);
  return true;
}

async function rowCounts(db) {
  const sql = neon(pooledFor(db));
  const rows = await sql.query(
    `select (select count(*) from businesses)::int as businesses,
            (select count(*) from categories)::int as categories,
            (select count(*) from items)::int as items,
            (select count(*) from parties)::int as parties,
            (select count(*) from staff)::int as staff,
            (select count(*) from users)::int as users,
            (select count(*) from entries)::int as entries,
            (select count(*) from entry_lines)::int as entry_lines,
            (select count(*) from entry_counters)::int as entry_counters,
            (select count(*) from sessions)::int as sessions`
  );
  return rows[0];
}

async function prepareTarget({ feature, db }) {
  const started = Date.now();
  let how;
  if (useTemplate) {
    let cloned = false;
    try {
      cloned = await logicalClone(db);
    } catch (err) {
      console.error(`test-db: warning: logical clone of ${db} failed (${redact(err.message).slice(0, 200)}); falling back to seed.`);
    }
    if (cloned) how = "logical clone of template";
    else {
      await seedInPlace(db);
      how = "reseeded in place (database in use)";
    }
  } else {
    if (!(await dbExists(db))) {
      await maintQuery(`create database "${db}"`).catch((err) => {
        if (err.code !== "42P04") throw err;
      });
    }
    await seedInPlace(db);
    how = "reseeded in place (--no-template)";
  }
  const counts = await rowCounts(db);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `Test database ready: ${db} (${how}, ${secs}s). Row counts: ` +
      Object.entries(counts).map(([t, n]) => `${t}=${n}`).join(" ")
  );
  return { feature, db, how, ms: Date.now() - started };
}

async function dropTarget({ db }) {
  await terminateBackends(db);
  await maintQuery(`drop database if exists "${db}"`);
  console.log(`Test database dropped: ${db}`);
}

try {
  const started = Date.now();
  if (drop) {
    await Promise.all(targets.map(dropTarget));
  } else {
    if (useTemplate) await ensureTemplate();
    debug("template ensured");
    await Promise.all(targets.map(prepareTarget));
  }
  console.log(`test-db: ${targets.length} database(s) ${drop ? "dropped" : "ready"} in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
} catch (err) {
  fail(redact(err.message || err));
} finally {
  await maint.end().catch(() => {});
}
