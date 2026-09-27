// POST /api/markets/[id]/hints { url }: a signed in user hands the agent a link
// (spec 0017 AC-21). Answers 202 with the evidence id; the engine checks it within
// HINT_CHECK_SECS and the note shows in the market's evidence list.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getViewer, viewerWallet } from "@/lib/auth";
import { submitHint } from "@/features/resolution/hints";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const body = z.object({ url: z.string().min(1).max(2_000) });

export const POST = protect(
  "money",
  async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    const viewer = await getViewer(request);
    if (!viewer) return NextResponse.json({ error: "Sign in to send a link." }, { status: 401 });
    const parsed = body.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return NextResponse.json({ error: "Give a link." }, { status: 400 });
    const r = await submitHint(
      { userId: viewer.userId, wallet: viewerWallet(viewer)?.address ?? null },
      id,
      parsed.data.url,
    );
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.httpStatus });
    return NextResponse.json({ evidenceId: r.evidenceId, status: "pending" }, { status: 202 });
  },
);
