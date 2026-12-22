import { NextResponse } from "next/server";
import { requireUser } from "@/lib/server/auth";
import { buildBootstrap } from "@/lib/server/bootstrap";
import { handle } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const user = await requireUser(req);
  return NextResponse.json(await buildBootstrap(user));
});
