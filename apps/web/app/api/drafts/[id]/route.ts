// GET /api/drafts/[id]: a community market draft's status (spec 0009 AC-7, spec 0017 AC-4, AC-29):
// reviewing (the agent writes free form rules or runs the AI approval, with a note
// while it waits), rules_ready (the rules for the creator to confirm), publishing
// (the engine probes the data source and opens it on chain), published with the
// market id, or rejected with the reason. Signed in users only; the creator polls
// it, and so does a user whose identical create returned it.
import { NextResponse, type NextRequest } from "next/server";
import { getViewer } from "@/lib/auth";
import { draftStatus } from "@/features/market-create/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect(
  "public_read",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "draft id required" }, { status: 400 });
    const viewer = await getViewer(req);
    if (!viewer) return NextResponse.json({ error: "Sign in" }, { status: 401 });
    const d = await draftStatus(id);
    if (!d) return NextResponse.json({ error: "not found" }, { status: 404 });
    return NextResponse.json(d);
  },
);
