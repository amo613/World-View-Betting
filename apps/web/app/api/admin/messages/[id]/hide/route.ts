// Hide a chat message (spec 0013 AC-11, spec 0015 AC-6): a soft delete
// audited as `moderation_actions.action = "delete"` (the schema has no
// separate "hide" value). Any open chat_reports on this message move to
// "actioned", linked to this action.
import type { NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { hideMessage, resolveChatReportsForMessage } from "@/features/admin/db";
import { protect } from "@/features/protection/protect";

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "delete", targetType: "message", targetId: id },
      async ({ adminId }) => {
        await hideMessage(db, BigInt(id), adminId);
        return { ok: true, result: { hidden: true } };
      },
      async ({ adminId, auditId }) => {
        await resolveChatReportsForMessage(db, BigInt(id), adminId, BigInt(auditId));
      },
    );
  },
);
