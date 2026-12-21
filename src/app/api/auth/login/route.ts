import { NextResponse } from "next/server";
import { query } from "@/lib/server/db";
import {
  createSession,
  sessionCookieOptions,
  SESSION_COOKIE,
  verifyPassword,
} from "@/lib/server/auth";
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

export const POST = handle(async (req) => {
  const body = await readBody(req);
  const id = typeof body.id === "string" ? body.id.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!id || !password) fail(401, "Incorrect id or password.");

  const recent = await query<{ n: string }>(
    `select count(*)::text as n from login_attempts
      where login_id = $1
        and attempted_at > now() - ($2 || ' minutes')::interval`,
    [id, String(WINDOW_MINUTES)]
  );
  if (Number(recent[0]?.n ?? 0) >= MAX_FAILED_ATTEMPTS) {
    fail(
      429,
      "Too many incorrect attempts. Please wait a few minutes and try again."
    );
  }

  const rows = await query<{
    id: string;
    password_hash: string;
    role: "owner" | "staff";
    staff_id: string | null;
    display_name: string;
  }>(
    "select id, password_hash, role, staff_id, display_name from users where id = $1",
    [id]
  );
  const user = rows[0];
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    // Record the failure; prune this id's rows outside the window.
    await query(
      `delete from login_attempts
        where login_id = $1
          and attempted_at <= now() - ($2 || ' minutes')::interval`,
      [id, String(WINDOW_MINUTES)]
    );
    await query("insert into login_attempts (login_id) values ($1)", [id]);
    fail(401, "Incorrect id or password.");
  }

  // Success clears any recorded failures for this id.
  await query("delete from login_attempts where login_id = $1", [id]);

  const token = await createSession(user.id);
  const res = NextResponse.json({
    ok: true,
    user: {
      id: user.id,
      role: user.role,
      staffId: user.staff_id,
      displayName: user.display_name,
    },
  });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return res;
});
