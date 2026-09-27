// Void a market (spec 0015 AC-3, spec 0017 AC-19): the takedown, on chain. A live
// proposal is voided through the dispute decision, which returns both bonds in the
// same instruction; otherwise `void_market` with reason 3. Refunds follow spec 0018
// AC-8. Terminal: requires confirm: true (authz.ts).
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { onChain } from "@/features/admin/chain";
import {
  getMarketStatus,
  resolveMarketReportsForMarket,
  setMarketStatus,
} from "@/features/admin/db";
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
        const r = await onChain(db, id, "void");
        if (r.ok) await setMarketStatus(db, BigInt(id), "voided");
        return r;
      },
      async ({ adminId, auditId }) => {
        await resolveMarketReportsForMarket(db, BigInt(id), adminId, BigInt(auditId));
      },
    );
  },
);
