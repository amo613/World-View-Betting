// GET /api/admin/osint/candidates?status=pending|approved|rejected: the channels the
// weekly discovery found with the model's assessment (spec 0021 AC-17), admin only.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import { listCandidates } from "@/features/osint/admin";
import { CANDIDATE_STATUSES, isOneOf } from "@/features/osint/types";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  const gate = await requireAdmin(db, req).catch(() => ({
    ok: false as const,
    status: 401 as const,
  }));
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );
  const status = req.nextUrl.searchParams.get("status") ?? "pending";
  if (!isOneOf(CANDIDATE_STATUSES, status))
    return NextResponse.json({ error: "status is pending, approved or rejected" }, { status: 400 });
  try {
    return NextResponse.json({ candidates: await listCandidates(db, status) });
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
});
