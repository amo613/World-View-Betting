// Approve a flagged/held resolution (spec 0015 AC-4): clears the hold so the
// market's already-computed outcome stands. `id` is the market id (a
// resolution is 1:1 with its market; `moderation_target` has no dedicated
// "resolution" enum value, so this audits against target_type "market").
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { clearResolutionFlag } from "@/features/admin/db";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "approve", targetType: "market", targetId: id },
      async () => {
        await clearResolutionFlag(db, BigInt(id));
        return { ok: true, result: { flagged: false } };
      },
    );
  },
);
