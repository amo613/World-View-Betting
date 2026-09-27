// Update the fee/share config (spec 0015 AC-8): the mainnet switch, via the
// program's `update_config`. The on-chain call wires at deploy; this records
// the intent, the diff, and the audit trail (a money action — confirm gated).
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { protect } from "@/features/protection/protect";

interface ConfigPatch {
  protocolFeeBps?: number;
  creatorFeeBps?: number;
}

function isValidBps(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 10_000;
}

export const POST = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  return runAdminAction(
    db,
    req,
    { action: "update_config", targetType: "config", targetId: null },
    async ({ payload }) => {
      const patch: ConfigPatch = {};
      if (payload.protocolFeeBps !== undefined) {
        if (!isValidBps(payload.protocolFeeBps))
          return { ok: false, status: 422, error: "protocolFeeBps must be 0..10000" };
        patch.protocolFeeBps = payload.protocolFeeBps;
      }
      if (payload.creatorFeeBps !== undefined) {
        if (!isValidBps(payload.creatorFeeBps))
          return { ok: false, status: 422, error: "creatorFeeBps must be 0..10000" };
        patch.creatorFeeBps = payload.creatorFeeBps;
      }
      if (Object.keys(patch).length === 0)
        return { ok: false, status: 422, error: "no config fields given" };
      // The on-chain `update_config` call wires at deploy (the engine holds the
      // admin key); this records the intended diff and the audit trail now.
      return { ok: true, result: { pending: patch }, detail: patch };
    },
  );
});
