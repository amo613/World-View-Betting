// POST /api/admin/osint/candidates/:id: approve a discovered channel (with the admin's
// changes to the assessment) or reject it for 90 days (spec 0021 AC-17), audited.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { decideCandidate } from "@/features/osint/admin";
import { parseDecision } from "@/features/osint/channels";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d{1,20}$/.test(id))
      return NextResponse.json({ error: "unknown candidate" }, { status: 404 });
    const peek = (await req
      .clone()
      .json()
      .catch(() => ({}))) as { decision?: unknown };
    const db = getDb();
    return runAdminAction(
      db,
      req,
      {
        action: peek.decision === "reject" ? "osint_candidate_reject" : "osint_candidate_approve",
        targetType: "osint_candidate",
        targetId: id,
      },
      async ({ adminId, payload }) => {
        const d = parseDecision(payload);
        if (!d.ok) return { ok: false, status: 422, error: d.error };
        return decideCandidate(db, id, d.value.decision, d.value.fields, adminId);
      },
    );
  },
);
