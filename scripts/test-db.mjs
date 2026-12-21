#!/usr/bin/env node
/**
 * StockTrack test database setup — one isolated database per feature suite.
 *
 * Usage:
 *   node scripts/test-db.mjs <feature>
 *   # e.g. node scripts/test-db.mjs stock-home
 *   #      -> creates (if needed) + reseeds stocktrack_test_stock_home
 *
 * What it does, idempotently:
 *   1. Reads DATABASE_URL from the process env, else from .env.local
 *      (the Neon project connection string; value is never printed).
 *   2. Connects to that database and creates stocktrack_test_<feature>
 *      on the same Neon project if it does not exist yet.
 *   3. Runs `scripts/seed.mjs --reset` against the test database
 *      (same connection string, database name swapped at runtime),
 *      passing SEED_* env through. If a SEED_* var is unset but the
 *      matching TEST_* var is set, the TEST_* value is used, so one set
 *      of exported logins covers both seeding and the test run.
 *   4. Prints only the test database name and a row-count summary.
 *
 * Feature names: letters, digits, "-" and "_" (hyphens become "_").
 * Re-running is safe: the database is reused and wiped back to pristine
 * seed data. The real database is never written to (only used as the
 * maintenance connection for CREATE DATABASE).
 *
 * Never print/log/commit credential values.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";

// Same proxy handling as scripts/seed.mjs: behind a VM https proxy, ws
// needs an explicit proxy agent (fetch-based drivers pick it up, ws does not).
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
neonConfig.webSocketConstructor = proxy
  ? class extends ws {
      constructor(url, protocols) {
        super(url, protocols, { agent: new HttpsProxyAgent(proxy) });
      }
    }
  : ws;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  console.error(`test-db: ${message}`);
  process.exit(1);
}

// --- Feature name -> database name -------------------------------------------
const featureArg = process.argv[2];
if (!featureArg || process.argv.length > 3) {
  fail("usage: node scripts/test-db.mjs <feature>   (e.g. stock-home)");
}
const feature = featureArg.toLowerCase().replace(/-/g, "_");
if (!/^[a-z][a-z0-9_]*$/.test(feature)) {
  fail(
    `invalid feature name ${JSON.stringify(featureArg)}: ` +
      `use letters, digits, "-" and "_", starting with a letter.`
  );
}
const dbName = `stocktrack_test_${feature}`;
if (dbName.length > 63) fail(`database name ${dbName} exceeds Postgres' 63-char limit.`);

// --- DATABASE_URL (env first, else .env.local; never printed) ----------------
function databaseUrlFromEnvFile() {
  const envPath = join(root, ".env.local");
  if (!existsSync(envPath)) return null;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?DATABASE_URL\s*=\s*(.*)\s*$/);
    if (match) return match[1].replace(/^(['"])(.*)\1$/, "$2");
  }
  return null;
}

const baseUrl = process.env.DATABASE_URL || databaseUrlFromEnvFile();
if (!baseUrl) {
  fail("DATABASE_URL is not set and no DATABASE_URL found in .env.local.");
}

let parsed;
try {
  parsed = new URL(baseUrl);
} catch {
  fail("DATABASE_URL is not a valid connection URL (value not shown).");
}
const testUrl = new URL(baseUrl);
testUrl.pathname = "/" + dbName;
const testConnectionString = testUrl.toString();

// Scrub anything secret-shaped out of error text before printing it.
const secrets = [baseUrl, testConnectionString, parsed.password, decodeURIComponent(parsed.password || "")]
  .filter((s) => s && s.length >= 4);
function redact(text) {
  let out = String(text ?? "");
  for (const secret of secrets) out = out.split(secret).join("<redacted>");
  return out.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "<redacted>");
}

// --- Create the test database if needed --------------------------------------
async function ensureDatabase() {
  const pool = new Pool({ connectionString: baseUrl });
  try {
    const { rows } = await pool.query("select 1 from pg_database where datname = $1", [dbName]);
    if (rows.length) return false;
    // Identifier is validated above ([a-z0-9_]) and quoted regardless.
    // CREATE DATABASE cannot run inside a transaction; pool.query autocommits.
    await pool.query(`create database "${dbName}"`);
    return true;
  } catch (err) {
    if (err.code === "42P04") return false; // duplicate_database: lost a create race
    throw err;
  } finally {
    await pool.end();
  }
}

// --- Seed it (--reset), SEED_* passed through --------------------------------
function seedTestDatabase() {
  const env = { ...process.env, DATABASE_URL: testConnectionString };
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
  if (missing.length) {
    console.error(
      `test-db: warning: ${missing.join(", ")} not set (and no TEST_* fallback) — ` +
        `seed data will load but login users will not be created, so loginAs() will fail.`
    );
  }
  const result = spawnSync(process.execPath, [join(root, "scripts", "seed.mjs"), "--reset"], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    const detail = redact(result.stderr || result.stdout || "").trim();
    fail(`seed --reset failed for ${dbName}${detail ? `: ${detail}` : ""}`);
  }
}

// --- Row-count summary --------------------------------------------------------
async function rowCounts() {
  const pool = new Pool({ connectionString: testConnectionString });
  try {
    const tables = [
      "businesses", "categories", "items", "parties", "staff",
      "users", "entries", "entry_lines", "entry_counters", "sessions",
    ];
    const counts = {};
    for (const table of tables) {
      const { rows } = await pool.query(`select count(*)::int as n from ${table}`);
      counts[table] = rows[0].n;
    }
    return counts;
  } finally {
    await pool.end();
  }
}

try {
  const created = await ensureDatabase();
  seedTestDatabase();
  const counts = await rowCounts();
  console.log(`Test database ready: ${dbName}${created ? " (created)" : " (already existed)"}, reseeded with --reset.`);
  console.log(
    "Row counts: " +
      Object.entries(counts)
        .map(([table, n]) => `${table}=${n}`)
        .join(" ")
  );
} catch (err) {
  fail(redact(err.message || err));
}
