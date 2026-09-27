// Unsuspend a market (spec 0015 AC-3): the admin reopens trading on chain (only the
// admin or a dispute decision reopens; the keeper can only halt, spec 0017).
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { onChain } from "@/features/admin/chain";
import { getMarketStatus, setMarketStatus } from "@/features/admin/db";
import { canUnsuspend } from "@/features/admin/lifecycle";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "unsuspend", targetType: "market", targetId: id },
      async () => {
        const status = await getMarketStatus(db, BigInt(id));
        if (!status) return { ok: false, status: 404, error: "unknown market" };
        if (!canUnsuspend(status))
          return {
            ok: false,
            status: 409,
            error: `cannot unsuspend a market in status "${status}"`,
          };
        const r = await onChain(db, id, "unsuspend");
        if (r.ok) await setMarketStatus(db, BigInt(id), "open");
        return r;
      },
    );
  },
);
