// POST /api/markets/create: a signed in user creates a market from a template
// (spec 0009 guided creation). The server validates the typed params against the
// template (features/market-create/oracle.ts), derives the question, the data
// binding, the resolve and trading close times, and writes an approved draft
// (features/market-create/db.ts); the engine probes the data source and opens the
// market on chain, keeper signed and paid, with this user as creator
// (apps/engine/src/publish.rs). The response carries the draft id and the market id
// the engine will open; poll /api/drafts/[id] for the status.
import { NextResponse } from "next/server";
import { z } from "zod";
import { getViewer, viewerWallet } from "@/lib/auth";
import { createDraft } from "@/features/market-create/db";
import { isOracleTemplate } from "@/features/market-create/oracle";
import { isEventTemplate } from "@/features/market-create/events";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const schema = z.object({
  template: z.string(),
  name: z.string().max(200),
  latitude: z.number(),
  longitude: z.number(),
  threshold: z.number(),
  boundaries: z.array(z.number()).min(2).max(7).optional(),
  horizonSecs: z.number().int(),
  eventId: z.string().regex(/^\d+$/).optional(),
  word: z.string().max(60).optional(),
  values: z.record(z.string().max(40), z.string().max(200)).optional(),
  horizonDays: z.number().int().positive().max(90).optional(),
});

export const POST = protect("money", async (request: Request) => {
  const viewer = await getViewer(request);
  if (!viewer) return NextResponse.json({ error: "Sign in to create a market." }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { template, ...rest } = parsed.data;
  if (!isOracleTemplate(template) && !isEventTemplate(template))
    return NextResponse.json(
      { error: "This kind of market cannot be created: no data source resolves it." },
      { status: 422 },
    );

  const r = await createDraft(
    { userId: viewer.userId, wallet: viewerWallet(viewer)?.address ?? null },
    { template, ...rest },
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
