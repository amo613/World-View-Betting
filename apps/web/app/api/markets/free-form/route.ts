// POST /api/markets/free-form: a signed in user asks a free form question with an end
// date (spec 0017 AC-4). The draft waits for the engine's agent to write its rules;
// poll /api/drafts/[id] until it is `rules_ready`, show the rules, then confirm with
// POST /api/drafts/[id]/confirm. At most 5 per user per day (AC-6).
import { NextResponse } from "next/server";
import { z } from "zod";
import { getViewer, viewerWallet } from "@/lib/auth";
import { createFreeForm } from "@/features/market-create/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const schema = z.object({
  question: z.string().max(400),
  endsAt: z.number().int(),
});

export const POST = protect("money", async (request: Request) => {
  const viewer = await getViewer(request);
  if (!viewer) return NextResponse.json({ error: "Sign in to create a market." }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const r = await createFreeForm(
    { userId: viewer.userId, wallet: viewerWallet(viewer)?.address ?? null },
    parsed.data.question,
    parsed.data.endsAt,
    Math.floor(Date.now() / 1000),
  );
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.httpStatus });
  return NextResponse.json({
    draftId: r.draftId,
    marketId: r.marketId,
    status: r.status,
    question: r.question,
    reused: r.reused,
  });
});
