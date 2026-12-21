import { NextResponse } from "next/server";
import {
  deleteSession,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "@/lib/server/auth";
import { handle } from "@/lib/server/http";

export const runtime = "nodejs";

export const POST = handle(async (req) => {
  await deleteSession(req).catch(() => {});
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return res;
});
