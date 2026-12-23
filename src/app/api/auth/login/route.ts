import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import {
  createSession,
  sessionCookieOptions,
  SESSION_COOKIE,
  verifyPassword,
  type AuthUser,
} from "@/lib/server/auth";
import { buildBootstrap } from "@/lib/server/bootstrap";
import { fail, handle, readBody } from "@/lib/server/http";

export const runtime = "nodejs";

// Verified against when the id does not exist, so response timing does not
// reveal whether an id is valid. Not a real credential.
const DUMMY_HASH =
  "scrypt:00000000000000000000000000000000:" +
  "0000000000000000000000000000000000000000000000000000000000000000" +
  "0000000000000000000000000000000000000000000000000000000000000000";

// Rate limit: at most 10 failed attempts per login id per 10 minutes.
// Generous enough that normal typos / tester wrong-password checks never
// trip it; a successful login clears the id's attempts.
const MAX_FAILED_ATTEMPTS = 10;
const WINDOW_MINUTES = 10;

interface LoginRow {
  id: string | null;
  password_hash: string | null;
  role: "owner" | "staff" | null;
  staff_id: string | null;
  display_name: string | null;
  staff_name: string | null;
  staff_role: "owner" | "operator" | null;
  staff_business_id: string | null;
  recent_failures: string;
}

export const POST = handle(async (req) => {
  const body = await readBody(req);
  const id = typeof body.id === "string" ? body.id.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!id || !password) fail(401, "Incorrect id or password.");

  // ONE hop: user row (with linked staff fields, so the response can
  // carry a full bootstrap) + recent failure count for the rate limit.
  const rows = await query<LoginRow>(
    `select u.id, u.password_hash, u.role, u.staff_id, u.display_name,
            s.name as staff_name, s.role as staff_role,
            s.business_id as staff_business_id,
            (select count(*) from login_attempts la
              where la.login_id = $1
                and la.attempted_at > now() - ($2 || ' minutes')::interval
            )::text as recent_failures
       from (select $1::text as login_id) probe
       left join users u on u.id = probe.login_id
       left join staff s on s.id = u.staff_id`,
    [id, String(WINDOW_MINUTES)]
  );
  const row = rows[0];
  if (Number(row?.recent_failures ?? 0) >= MAX_FAILED_ATTEMPTS) {
    fail(
      429,
      "Too many incorrect attempts. Please wait a few minutes and try again."
    );
  }

  const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  if (!row?.id || !ok) {
    // Record the failure and prune this id's old rows in one statement.
    await query(
      `with pruned as (
         delete from login_attempts
          where login_id = $1
            and attempted_at <= now() - ($2 || ' minutes')::interval
         returning 1
       )
       insert into login_attempts (login_id) values ($1)`,
      [id, String(WINDOW_MINUTES)]
    );
    fail(401, "Incorrect id or password.");
  }

  const user: AuthUser = {
    id: row.id,
    role: row.role as "owner" | "staff",
    staffId: row.staff_id,
    displayName: row.display_name ?? "",
    staffName: row.staff_name,
    staffRole: row.staff_role,
    assignedBusinessId: row.staff_business_id,
  };

  // Session creation (which also clears failed attempts, same statement)
  // and the bootstrap payload run in parallel: the payload needs only
  // the verified user, not the session row. Login is therefore one
  // client round trip returning user + bootstrap — no /me, no second
  // bootstrap fetch. If bootstrap somehow fails, still log in and let
  // the client refetch it.
  const [token, bootstrap] = await Promise.all([
    createSession(user.id, id, user), // + auth.login activity row, same statement
    buildBootstrap(user).catch(() => null),
  ]);

  const res = NextResponse.json({
    ok: true,
    user: {
      id: user.id,
      role: user.role,
      staffId: user.staffId,
      displayName: user.displayName,
    },
    ...(bootstrap ? { bootstrap } : {}),
  });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return res;
});
