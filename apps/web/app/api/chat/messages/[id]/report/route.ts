// Report a chat message (spec 0013 AC-10): a flag into the admin queue,
// distinct from an admin action. Requires a login; one user cannot report the
// same message twice (409, the DB unique index is the source of truth).
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/features/chat/auth";
import { reportMessage } from "@/features/chat/db";
import { protect } from "@/features/protection/protect";

const MAX_REASON_LEN = 500;

export const POST = protect(
  "social",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "invalid message id" }, { status: 400 });

    const db = getDb();
    const user = await getSessionUser(db, req).catch((err: unknown) => {
      console.error("chat/messages/[id]/report: session lookup failed", err);
      return null;
    });
    if (!user) return NextResponse.json({ error: "sign in to report a message" }, { status: 401 });

    const payload = (await req.json().catch(() => null)) as { reason?: unknown } | null;
    const reason =
      typeof payload?.reason === "string" ? payload.reason.trim().slice(0, MAX_REASON_LEN) : null;

    try {
      const outcome = await reportMessage(db, BigInt(id), user.id, reason);
      if (!outcome.ok)
        return NextResponse.json({ error: "you already reported this message" }, { status: 409 });
      return NextResponse.json({ id: outcome.id }, { status: 201 });
    } catch (err) {
      console.error(`chat/messages/${id}/report failed`, err);
      return NextResponse.json({ error: "could not file the report" }, { status: 502 });
    }
  },
);
