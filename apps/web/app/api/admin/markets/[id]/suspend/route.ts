// Suspend a market (spec 0015 AC-3): an admin hold on chain, signed by the engine's
// admin key; it also pauses the resolution ladder (spec 0018 AC-6). Reversible.
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { onChain } from "@/features/admin/chain";
import {
  getMarketStatus,
  resolveMarketReportsForMarket,
  setMarketStatus,
} from "@/features/admin/db";
import { canSuspend } from "@/features/admin/lifecycle";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "suspend", targetType: "market", targetId: id },
      async () => {
        const status = await getMarketStatus(db, BigInt(id));
        if (!status) return { ok: false, status: 404, error: "unknown market" };
        if (!canSuspend(status))
          return { ok: false, status: 409, error: `cannot suspend a market in status "${status}"` };
        const r = await onChain(db, id, "suspend");
        if (r.ok) await setMarketStatus(db, BigInt(id), "suspended");
        return r;
      },
      async ({ adminId, auditId }) => {
        await resolveMarketReportsForMarket(db, BigInt(id), adminId, BigInt(auditId));
      },
    );
  },
);
