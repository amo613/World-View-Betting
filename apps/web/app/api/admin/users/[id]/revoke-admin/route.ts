// Demote an admin (spec 0015 AC-2): refused if this would leave zero admins,
// so the platform can never lock itself out. Destructive — requires confirm.
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { countAdmins, getUserById, setUserFlags } from "@/features/admin/db";
import { canRevokeAdmin } from "@/features/admin/authz";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "revoke_admin", targetType: "user", targetId: id },
      async () => {
        const user = await getUserById(db, id);
        if (!user) return { ok: false, status: 404, error: "unknown user" };
        const adminCount = await countAdmins(db);
        if (!canRevokeAdmin(adminCount)) {
          return { ok: false, status: 409, error: "cannot demote the last remaining admin" };
        }
        await setUserFlags(db, id, { isAdmin: false });
        return { ok: true, result: { isAdmin: false } };
      },
    );
  },
);
