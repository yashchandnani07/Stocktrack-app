#!/usr/bin/env node
/**
 * StockTrack parallel test runner.
 *
 *   node tests/run-all.mjs [suite...] [--concurrency N] [--keep-dbs]
 *                          [--no-template] [--build] [--suffix <runid>]
 *
 * Suites: login items party new-entry entries staff-settings stock-home
 * csv low-stock offline item-detail fixes-round activities transfer-checker
 * (default: all). Each suite gets:
 *   - its own database stocktrack_test_<feature>_<runid>, logical-cloned
 *     from the seeded template by scripts/test-db.mjs (all databases are
 *     prepared in parallel before any suite starts);
 *   - its own `next start` server on a dynamically allocated free port
 *     (fixed 360x ports collide with other agents/runs on this VM);
 *   - BOTH DATABASE_URL and DATABASE_URL_POOLED pointed at its test
 *     database. This matters: the app prefers DATABASE_URL_POOLED, so
 *     the old recipe (swap only DATABASE_URL) silently serves the pooled
 *     PRODUCTION database from .env.local.
 * Suites then run with a concurrency cap (default 3: each suite is a
 * Next server + Chromium; the VM is CPU/memory constrained and suites
 * mostly wait on Neon, so 3 overlaps waits without thrashing).
 * Per-suite output goes to tests/logs/<suite>-<runid>.log; a summary
 * table with wall times and PASS/FAIL counts prints at the end.
 * Databases are dropped afterwards unless --keep-dbs.
 *
 * Requires TEST_OWNER_ID/PASSWORD + TEST_STAFF_ID/PASSWORD in env (same
 * values seed the template; see README "Tests"). Values never printed.
 * Reuses the existing .next build; pass --build to rebuild first, or it
 * rebuilds automatically when src/ is newer than the build.
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, createWriteStream } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SUITES = {
  login: "test-login.mjs",
  items: "test-items.mjs",
  party: "test-party.mjs",
  "new-entry": "test-new-entry.mjs",
  entries: "test-entries.mjs",
  "staff-settings": "test-staff-settings.mjs",
  "stock-home": "test-stock-home.mjs",
  csv: "test-csv-import.mjs",
  "low-stock": "test-low-stock.mjs",
  offline: "test-offline.mjs",
  "item-detail": "test-item-detail.mjs",
  "fixes-round": "test-fixes-round.mjs",
  activities: "test-activities.mjs",
  "transfer-checker": "test-transfer-checker.mjs",
};

const args = process.argv.slice(2);
const requested = [];
let concurrency = 3;
let keepDbs = false;
let noTemplate = false;
let forceBuild = false;
let suffix = randomBytes(3).toString("hex");
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--concurrency") concurrency = Math.max(1, Number(args[++i]) || 3);
  else if (a === "--keep-dbs") keepDbs = true;
  else if (a === "--no-template") noTemplate = true;
  else if (a === "--build") forceBuild = true;
  else if (a === "--suffix") suffix = args[++i] || suffix;
  else if (a.startsWith("--")) { console.error(`run-all: unknown flag ${a}`); process.exit(1); }
  else requested.push(a);
}
const suites = requested.length ? requested : Object.keys(SUITES);
for (const s of suites) {
  if (!SUITES[s]) {
    console.error(`run-all: unknown suite ${JSON.stringify(s)} (known: ${Object.keys(SUITES).join(", ")})`);
    process.exit(1);
  }
}
const missing = ["TEST_OWNER_ID", "TEST_OWNER_PASSWORD", "TEST_STAFF_ID", "TEST_STAFF_PASSWORD"]
  .filter((v) => !process.env[v]);
if (missing.length) {
  console.error(`run-all: ${missing.join(", ")} must be set (see README "Tests"). Values are never printed.`);
  process.exit(1);
}

// --- Connection strings (env first, else .env.local; never printed) ----------
function envFileValues() {
  const values = {};
  const envPath = join(root, ".env.local");
  if (!existsSync(envPath)) return values;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m) values[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return values;
}
const fileEnv = envFileValues();
const directBase = process.env.DATABASE_URL || fileEnv.DATABASE_URL;
const pooledBase = process.env.DATABASE_URL_POOLED || fileEnv.DATABASE_URL_POOLED;
if (!directBase) {
  console.error("run-all: DATABASE_URL not set and not found in .env.local.");
  process.exit(1);
}
const swapDb = (url, db) => {
  const u = new URL(url);
  u.pathname = "/" + db;
  return u.toString();
};
const dbFor = (suite) => `stocktrack_test_${suite.replace(/-/g, "_")}_${suffix}`;

// --- Build freshness -----------------------------------------------------------
function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestMtime(p));
    else newest = Math.max(newest, statSync(p).mtimeMs);
  }
  return newest;
}
function ensureBuild() {
  const buildId = join(root, ".next", "BUILD_ID");
  const stale =
    forceBuild ||
    !existsSync(buildId) ||
    newestMtime(join(root, "src")) > statSync(buildId).mtimeMs;
  if (!stale) return;
  console.log("run-all: building (src newer than .next or --build)...");
  const started = Date.now();
  const res = spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    console.error("run-all: build failed.");
    process.exit(1);
  }
  console.log(`run-all: build done in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
}

// --- Helpers -------------------------------------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}
async function waitForServer(port, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode})`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) });
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server on port ${port} did not come up within ${timeoutMs / 1000}s`);
}
function run(cmd, cmdArgs, options) {
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, options);
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 1));
  });
}

// --- One suite: server + test process ------------------------------------------
// Capture suite output into its log (spawn with piped stdio).
async function runSuiteCaptured(suite, logDir) {
  const started = Date.now();
  const db = dbFor(suite);
  const port = await freePort();
  const logPath = join(logDir, `${suite}-${suffix}.log`);
  const log = createWriteStream(logPath);
  const env = {
    ...process.env,
    PORT: String(port),
    DATABASE_URL: swapDb(directBase, db),
    DATABASE_URL_POOLED: pooledBase ? swapDb(pooledBase, db) : swapDb(directBase, db),
    STOCKTRACK_URL: `http://127.0.0.1:${port}`,
  };
  const server = spawn(join(root, "node_modules", ".bin", "next"), ["start", "-p", String(port)], {
    cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  let code = 1, serverMs = 0, suiteMs = 0, error = null;
  try {
    await waitForServer(port, server);
    serverMs = Date.now() - started;
    const suiteStarted = Date.now();
    code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [join(root, "tests", SUITES[suite])], {
        cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.pipe(log, { end: false });
      child.stderr.pipe(log, { end: false });
      child.on("error", () => resolve(1));
      child.on("close", (c) => resolve(c ?? 1));
    });
    suiteMs = Date.now() - suiteStarted;
  } catch (err) {
    error = err.message;
    log.write(`\nrun-all: ${err.message}\n`);
  } finally {
    server.kill("SIGTERM");
    setTimeout(() => server.kill("SIGKILL"), 5000).unref();
  }
  await new Promise((r) => log.end(r));
  const text = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  return {
    suite, code, serverMs, suiteMs, error, logPath,
    passes: (text.match(/^PASS:/gm) || []).length,
    fails: (text.match(/^FAIL:/gm) || []).length,
    totalMs: Date.now() - started,
  };
}

// --- Main -----------------------------------------------------------------------
const overallStarted = Date.now();
ensureBuild();
const logDir = join(root, "tests", "logs");
mkdirSync(logDir, { recursive: true });

console.log(`run-all: run ${suffix}, suites [${suites.join(", ")}], concurrency ${concurrency}`);
const dbStarted = Date.now();
const dbArgs = [join(root, "scripts", "test-db.mjs"), ...suites, "--suffix", suffix];
if (noTemplate) dbArgs.push("--no-template");
const dbCode = await run(process.execPath, dbArgs, { cwd: root, env: process.env, stdio: "inherit" });
if (dbCode !== 0) {
  console.error("run-all: test database setup failed.");
  process.exit(1);
}
const dbMs = Date.now() - dbStarted;

const results = [];
let next = 0;
async function worker() {
  while (next < suites.length) {
    const suite = suites[next++];
    console.log(`run-all: starting ${suite}...`);
    const r = await runSuiteCaptured(suite, logDir);
    results.push(r);
    console.log(
      `run-all: ${suite} done in ${(r.suiteMs / 1000).toFixed(1)}s ` +
        `(${r.passes} PASS, ${r.fails} FAIL, exit ${r.code})`
    );
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency, suites.length) }, worker));

if (!keepDbs) {
  await run(
    process.execPath,
    [join(root, "scripts", "test-db.mjs"), ...suites, "--suffix", suffix, "--drop"],
    { cwd: root, env: process.env, stdio: "ignore" }
  );
}

results.sort((a, b) => suites.indexOf(a.suite) - suites.indexOf(b.suite));
console.log("\n=== run-all summary ===");
console.log(`database setup: ${(dbMs / 1000).toFixed(1)}s for ${suites.length} suite(s)`);
for (const r of results) {
  console.log(
    `${r.code === 0 ? "PASS" : "FAIL"}  ${r.suite.padEnd(15)} ` +
      `suite ${(r.suiteMs / 1000).toFixed(1)}s  server ${(r.serverMs / 1000).toFixed(1)}s  ` +
      `${r.passes} PASS / ${r.fails} FAIL  log tests/logs/${r.suite}-${suffix}.log` +
      (r.error ? `  (${r.error})` : "")
  );
}
console.log(`total wall: ${((Date.now() - overallStarted) / 1000).toFixed(1)}s`);
process.exitCode = results.some((r) => r.code !== 0) ? 1 : 0;
