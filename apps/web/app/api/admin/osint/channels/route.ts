// The OSINT channel list for the admin (spec 0021 AC-1, AC-21): GET lists every
// channel with all its columns; POST adds one by handle after its public preview
// answers with posts, gated, reasoned and audited like every admin write.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import { runAdminAction } from "@/features/admin/action";
import { addChannel, listChannels } from "@/features/osint/admin";
import { parseNewChannel } from "@/features/osint/channels";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  const gate = await requireAdmin(db, req).catch(() => ({
    ok: false as const,
    status: 401 as const,
  }));
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );
  try {
    return NextResponse.json({ channels: await listChannels(db) });
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
});

export const POST = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  return runAdminAction(
    db,
    req,
    { action: "osint_channel_add", targetType: "osint_channel", targetId: null },
    async ({ adminId, payload }) => {
      const input = parseNewChannel(payload);
      if (!input.ok) return { ok: false, status: 422, error: input.error };
      return addChannel(db, input.value, adminId);
    },
  );
});
