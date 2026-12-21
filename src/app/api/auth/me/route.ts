import { NextResponse } from "next/server";
import { requireUser } from "@/lib/server/auth";
import { handle } from "@/lib/server/http";

export const runtime = "nodejs";

export const GET = handle(async (req) => {
  const user = await requireUser(req);
  return NextResponse.json({
    user: {
      id: user.id,
      role: user.role,
      staffId: user.staffId,
      displayName: user.displayName,
    },
  });
});
