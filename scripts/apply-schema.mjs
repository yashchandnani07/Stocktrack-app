#!/usr/bin/env node
/**
 * Apply schema.sql (idempotent) to the database in DATABASE_URL,
 * without seeding or touching any data. Use this to roll schema
 * changes (new columns/indexes) to production:
 *
 *   node --env-file=.env.local scripts/apply-schema.mjs
 *
 * Never print/log/commit credential values; only the database name
 * is printed.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";

// Same proxy handling as scripts/seed.mjs.
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
neonConfig.webSocketConstructor = proxy
  ? class extends ws {
      constructor(url, protocols) {
        super(url, protocols, { agent: new HttpsProxyAgent(proxy) });
      }
    }
  : ws;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error(
    "DATABASE_URL is not set. Run with: node --env-file=.env.local scripts/apply-schema.mjs"
  );
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schemaSql = readFileSync(join(root, "schema.sql"), "utf8");

const pool = new Pool({ connectionString });
try {
  const db = (await pool.query("select current_database() as db")).rows[0].db;
  await pool.query(schemaSql);
  console.log(`Schema applied to database "${db}".`);
} catch (err) {
  console.error("Apply schema failed:", err.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
