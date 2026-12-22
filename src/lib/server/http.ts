import { NextResponse } from "next/server";

export class HttpError extends Error {
  status: number;
  /** Machine-readable reason (e.g. "oversell") for offline sync handling. */
  code?: string;
  /** Extra machine-readable detail; never contains staff-hidden quantities. */
  details?: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    code?: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function fail(
  status: number,
  message: string,
  code?: string,
  details?: Record<string, unknown>
): never {
  throw new HttpError(status, message, code, details);
}

/**
 * Wrap a route handler: HttpError -> {error} with its status; anything
 * else -> 500. Every API response is authenticated, per-user data (or an
 * error about it), so all of them carry `private, no-store` — never
 * `public`, and no shared/browser HTTP cache may keep them. The client
 * store's own snapshot cache is the only data cache.
 */
export function handle(
  fn: (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<NextResponse>
) {
  return async (
    req: Request,
    ctx: { params: Promise<Record<string, string>> }
  ): Promise<NextResponse> => {
    let res: NextResponse;
    try {
      res = await fn(req, ctx);
    } catch (err) {
      if (err instanceof HttpError) {
        res = NextResponse.json(
          {
            error: err.message,
            ...(err.code ? { code: err.code } : {}),
            ...(err.details ? { details: err.details } : {}),
          },
          { status: err.status }
        );
      } else {
        // Postgres unique/FK violations that slipped past explicit checks
        // (e.g. a referenced row deleted concurrently) are conflicts.
        const code = (err as { code?: string })?.code;
        if (code === "23505") {
          res = NextResponse.json(
            { error: "That already exists." },
            { status: 409 }
          );
        } else if (code === "23503") {
          res = NextResponse.json(
            { error: "Something this refers to no longer exists. Please refresh and try again." },
            { status: 409 }
          );
        } else {
          console.error("API error:", err instanceof Error ? err.message : err);
          res = NextResponse.json(
            { error: "Something went wrong. Please try again." },
            { status: 500 }
          );
        }
      }
    }
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  };
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    /* fall through */
  }
  return fail(400, "Invalid request body.");
}

export function uid(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

export function reqString(
  body: Record<string, unknown>,
  key: string,
  message: string
): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim()) fail(400, message);
  return (v as string).trim();
}

export function optString(
  body: Record<string, unknown>,
  key: string,
  fallback = ""
): string {
  const v = body[key];
  return typeof v === "string" ? v.trim() : fallback;
}

export function reqNumber(
  body: Record<string, unknown>,
  key: string,
  message: string,
  min = 0
): number {
  const v = body[key];
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < min) fail(400, message);
  return n;
}

/** Numeric column from Postgres (numeric arrives as string) -> JS number. */
export function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return new Date(v as string).toISOString();
}
