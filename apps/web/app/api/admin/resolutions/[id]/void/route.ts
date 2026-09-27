// Void a flagged/held resolution (spec 0015 AC-4): runs the spec 0007
// refund path instead of forcing a disputed outcome. Same terminal, confirm
// gated action as voiding a live market (markets/[id]/void/route.ts).
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { clearResolutionFlag, getMarketStatus, setMarketStatus } from "@/features/admin/db";
import { canVoid } from "@/features/admin/lifecycle";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "void", targetType: "market", targetId: id },
      async () => {
        const status = await getMarketStatus(db, BigInt(id));
        if (!status) return { ok: false, status: 404, error: "unknown market" };
        if (!canVoid(status))
          return { ok: false, status: 409, error: `cannot void a market already "${status}"` };
        await setMarketStatus(db, BigInt(id), "voided");
        await clearResolutionFlag(db, BigInt(id));
        return { ok: true, result: { status: "voided" } };
      },
    );
  },
);
