import { Pool, neonConfig, type PoolClient } from "@neondatabase/serverless";
import ws from "ws";
import { HttpsProxyAgent } from "https-proxy-agent";

// NOTE: ws must stay unbundled (serverExternalPackages in next.config.ts);
// webpack bundling breaks its optional native bufferutil at runtime
// ("mask is not a function").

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
}

export function getPool(): Pool {
  if (!globalThis.__stocktrackPool) {
    const connectionString =
      process.env.DATABASE_URL || process.env.DATABASE_URL_POOLED;
    if (!connectionString) {
      throw new Error("DATABASE_URL is not set");
    }
    globalThis.__stocktrackPool = new Pool({ connectionString, max: 5 });
  }
  return globalThis.__stocktrackPool;
}

export async function query<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const result = await getPool().query(text, params as never[]);
  return result.rows as T[];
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
