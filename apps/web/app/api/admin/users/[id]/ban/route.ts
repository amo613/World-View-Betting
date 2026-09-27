// Ban a user (spec 0015 AC-6): a soft off-chain block — the app refuses their
// post, market create, faucet, and trade build; on-chain trading is
// trustless, so this is not enforced on chain (an accepted devnet limit).
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { getUserById, setUserFlags } from "@/features/admin/db";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "ban", targetType: "user", targetId: id },
      async () => {
        const user = await getUserById(db, id);
        if (!user) return { ok: false, status: 404, error: "unknown user" };
        await setUserFlags(db, id, { isBanned: true });
        return { ok: true, result: { isBanned: true } };
      },
    );
  },
);
