// The moderation audit view (spec 0015 AC-12): every admin action, filterable
// by actor, target, and action, so it stays reviewable after the fact.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import { listAuditLog } from "@/features/admin/db";
import { filterAuditLog } from "@/features/admin/audit";
import { sampleAuditLog } from "@/features/admin/sample";
import type { ModerationAction, ModerationTarget } from "@/features/admin/types";
import { protect } from "@/features/protection/protect";

export const GET = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  const gate = await requireAdmin(db, req).catch((err: unknown) => {
    console.error("admin/audit: gate check failed", err);
    return { ok: false as const, status: 401 as const };
  });
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );

  const sp = req.nextUrl.searchParams;
  const filter = {
    actorUserId: sp.get("actor") ?? undefined,
    targetType: (sp.get("target") as ModerationTarget | null) ?? undefined,
    action: (sp.get("action") as ModerationAction | null) ?? undefined,
  };

  try {
    const rows = await listAuditLog(db);
    return NextResponse.json({ entries: filterAuditLog(rows, filter), source: "db" });
  } catch (err) {
    console.error("admin/audit: falling back to sample data", err);
    return NextResponse.json({
      entries: filterAuditLog(sampleAuditLog(), filter),
      source: "sample",
    });
  }
});
