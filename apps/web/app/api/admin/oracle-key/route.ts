// Rotate the oracle signing pubkey (spec 0015 AC-8): also an `update_config`
// call (the oracle pubkey lives in the on-chain Config), not a separate
// instruction. The on-chain call wires at deploy; this records the old/new
// pubkey and the audit trail (a money-adjacent action — confirm gated).
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { protect } from "@/features/protection/protect";

// Base58, no 0/O/I/l — a loose sanity check, not full key validation.
const BASE58_PUBKEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export const POST = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  return runAdminAction(
    db,
    req,
    { action: "rotate_oracle", targetType: "config", targetId: null },
    async ({ payload }) => {
      const newPubkey = payload.newPubkey;
      if (typeof newPubkey !== "string" || !BASE58_PUBKEY.test(newPubkey)) {
        return { ok: false, status: 422, error: "newPubkey must be a base58 Solana pubkey" };
      }
      // The on-chain `update_config` call wires at deploy (the engine holds the
      // admin key); this records the rotation intent and the audit trail now.
      return { ok: true, result: { pending: { newPubkey } }, detail: { newPubkey } };
    },
  );
});
