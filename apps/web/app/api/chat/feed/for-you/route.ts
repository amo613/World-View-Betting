// The personalized "for you" feed (spec 0013 AC-8): owner only, ranked from
// the user's held/trending candidates by the versioned weighted formula, with
// diversity and dedup filters. Namespaced under /api/chat/* per this build's
// route scope; the spec's channel name (`user:{id}:feed`) is the spec 0012
// realtime push, a later thickening pass over this same ranker.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/features/chat/auth";
import { feedCandidatesForUser } from "@/features/chat/db";
import { DEFAULT_RANK_LIMITS, FEED_WEIGHTS_V1, rankForYou } from "@/features/chat/ranking";
import { sampleForYouFeed } from "@/features/chat/sample";
import { protect } from "@/features/protection/protect";

export const GET = protect("public_read", async (req: NextRequest) => {
  const db = getDb();
  const user = await getSessionUser(db, req).catch((err: unknown) => {
    console.error("chat/feed/for-you: session lookup failed", err);
    return null;
  });
  if (!user)
    return NextResponse.json({ error: "sign in for a personalized feed" }, { status: 401 });

  try {
    const candidates = await feedCandidatesForUser(db, user.walletPubkey);
    const rankedIds = rankForYou(
      candidates,
      FEED_WEIGHTS_V1,
      Math.floor(Date.now() / 1_000),
      DEFAULT_RANK_LIMITS,
    );
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const items = rankedIds
      .map((id) => byId.get(id))
      .filter((c): c is NonNullable<typeof c> => c !== undefined)
      .map((c) => ({
        id: c.id,
        marketId: c.marketId,
        title: c.title,
        category: c.category,
        source: c.source,
      }));
    return NextResponse.json({ items, configVersion: FEED_WEIGHTS_V1.version, source: "db" });
  } catch (err) {
    console.error("chat/feed/for-you: falling back to sample data", err);
    return NextResponse.json({
      items: sampleForYouFeed(),
      configVersion: FEED_WEIGHTS_V1.version,
      source: "sample",
    });
  }
});
