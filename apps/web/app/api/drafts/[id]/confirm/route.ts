// POST /api/drafts/[id]/confirm: the creator accepts the rules the agent wrote for a
// free form question (spec 0017 AC-4); the draft goes to the AI approval (AC-29).
import { NextResponse, type NextRequest } from "next/server";
import { getViewer } from "@/lib/auth";
import { confirmDraft } from "@/features/market-create/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const POST = protect(
  "money",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "draft id required" }, { status: 400 });
    const viewer = await getViewer(req);
    if (!viewer) return NextResponse.json({ error: "Sign in" }, { status: 401 });
    if (!(await confirmDraft(viewer.userId, id)))
      return NextResponse.json(
        { error: "This draft is not waiting for your confirmation." },
        { status: 409 },
      );
    return NextResponse.json({ ok: true });
  },
);
