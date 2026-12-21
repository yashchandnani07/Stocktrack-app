import {
  Pool,
  neon,
  neonConfig,
  type NeonQueryFunction,
  type PoolClient,
} from "@neondatabase/serverless";
import ws from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";

// NOTE: ws must stay unbundled (serverExternalPackages in next.config.ts);
// webpack bundling breaks its optional native bufferutil at runtime
// ("mask is not a function").
//
// Connection strategy (Phase 4 speed work, measured — see
// docs/phase4-speed-plan.md):
//   * Always prefer DATABASE_URL_POOLED (Neon PgBouncer endpoint). The
//     direct host was previously preferred, so every cold serverless
//     instance opened real Postgres connections on the slowest path.
//   * Non-transactional queries go over Neon's HTTP driver: one HTTPS
//     fetch, no WebSocket handshake, no pool to warm — the fastest cold
//     path on serverless, and parallel reads are not capped by a pool
//     size (bootstrap's 8 parallel queries used to run in two waves
//     through a max-5 pool). Warm latency measured equal to pooled WS.
//   * Interactive transactions (entry writes under an advisory lock)
//     keep the WebSocket Pool, reused across requests on a warm
//     instance via globalThis. Advisory xact locks are transaction-
//     scoped, so PgBouncer transaction pooling is safe for them.

// Neon Pool speaks WebSocket. Behind an https proxy (local VM), ws needs an
// explicit proxy agent; on Vercel there is no proxy env and plain ws is used.
const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY;
const proxyAgent = proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined;
neonConfig.webSocketConstructor = proxyAgent
  ? class extends ws {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { agent: proxyAgent });
      }
    }
  : ws;

declare global {
  // eslint-disable-next-line no-var
  var __stocktrackPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __stocktrackSql: NeonQueryFunction<false, false> | undefined;
}

function connectionString(): string {
  const cs = process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL;
  if (!cs) throw new Error("DATABASE_URL_POOLED / DATABASE_URL is not set");
  return cs;
}

function getSql(): NeonQueryFunction<false, false> {
  if (!globalThis.__stocktrackSql) {
    globalThis.__stocktrackSql = neon(connectionString());
  }
  return globalThis.__stocktrackSql;
}

export function getPool(): Pool {
  if (!globalThis.__stocktrackPool) {
    globalThis.__stocktrackPool = new Pool({
      connectionString: connectionString(),
      // Only interactive transactions use the pool now (one client each);
      // 5 concurrent entry writes per instance is plenty for this app.
      max: 5,
    });
  }
  return globalThis.__stocktrackPool;
}

/**
 * One non-transactional query over HTTP. Types match the WS driver:
 * numeric arrives as string, timestamptz as Date, int as number, and
 * errors carry the Postgres SQLSTATE in `code`.
 */
export async function query<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const rows = await getSql().query(text, params as never[]);
  return rows as T[];
}

/** Run fn inside one transaction; rolls back on any throw. */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
