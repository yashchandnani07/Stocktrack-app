import { NextResponse } from "next/server";
import {
  deleteSession,
  getAuthUser,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "@/lib/server/auth";
import { handle } from "@/lib/server/http";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  // Resolve the actor before the session goes away so the logout is
  // logged (same statement as the session delete). A logging failure
  // must not trap the user in a session, so errors are swallowed
  // here exactly as delete failures were before.
  const user = await getAuthUser(req).catch(() => null);
  await deleteSession(req, user).catch(() => {});
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return res;
});
