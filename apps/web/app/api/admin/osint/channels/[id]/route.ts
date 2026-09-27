// PATCH /api/admin/osint/channels/:id: change a channel's fields or status (spec 0021
// AC-1, AC-2, AC-21): pause, resume (clears the failures and the backoff) or remove,
// each audited under its own action.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { updateChannel } from "@/features/osint/admin";
import { parseChannelPatch, patchAction } from "@/features/osint/channels";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const PATCH = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d{1,20}$/.test(id))
      return NextResponse.json({ error: "unknown channel" }, { status: 404 });
    const peek = (await req
      .clone()
      .json()
      .catch(() => ({}))) as { status?: unknown };
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: patchAction(peek.status), targetType: "osint_channel", targetId: id },
      async ({ payload }) => {
        const patch = parseChannelPatch(payload);
        if (!patch.ok) return { ok: false, status: 422, error: patch.error };
        return updateChannel(db, id, patch.value);
      },
    );
  },
);
