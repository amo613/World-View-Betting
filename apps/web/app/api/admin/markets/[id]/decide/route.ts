// Decide a dispute (spec 0017 AC-17): uphold, overturn (to another outcome), reject
// (premature) or void. The engine signs `decide_dispute` with the admin key; the bond
// payouts happen on chain. Audited; requires confirm: true (it moves money).
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { onChain } from "@/features/admin/chain";
import { protect } from "@/features/protection/protect";

const DECISIONS = { upheld: 1, overturned: 2, rejected: 3, void: 4 } as const;
const body = z.object({
  decision: z.enum(["upheld", "overturned", "rejected", "void"]),
  outcome: z.number().int().min(0).max(7).optional(),
});

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "decide_dispute", targetType: "market", targetId: id },
      async ({ payload }) => {
        const b = body.safeParse(payload);
        if (!b.success)
          return {
            ok: false,
            status: 422,
            error: "decision must be upheld, overturned (with outcome), rejected or void",
          };
        if (b.data.decision === "overturned" && b.data.outcome === undefined)
          return { ok: false, status: 422, error: "overturning needs the outcome it overturns to" };
        return onChain(db, id, "decide", {
          decision: DECISIONS[b.data.decision],
          outcome: b.data.outcome ?? 0,
        });
      },
    );
  },
);
