// GET /api/markets/[id]/analysis: did the market move before the news (spec 0019
// AC-28)? Its big chance moves from its trades, and the related headlines of the
// days around them (features/trade/activity.ts ranks them).
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { rankRelated, type NewsItem } from "@/features/trade/activity";
import { bigMoves, leads, type Tick } from "@/features/analysis/moved";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect(
  "public_read",
  async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    try {
      const db = getDb();
      const m = (
        await db.execute(
          sql`select id::text as id, question, country from markets where market_id = ${id}::numeric`,
        )
      ).rows[0] as { id: string; question: string; country: string | null } | undefined;
      if (!m) return NextResponse.json({ error: "market not found" }, { status: 404 });
      const ticks = (
        (
          await db.execute(sql`
          select extract(epoch from created_at)::bigint as t, (prices_after->>0)::int as bps
          from trades where market_id = ${m.id}::bigint and prices_after is not null order by created_at limit 5000`)
        ).rows as { t: string | number; bps: number }[]
      ).map((r): Tick => ({ t: Number(r.t), bps: r.bps }));
      const moves = bigMoves(ticks);
      if (moves.length === 0) return NextResponse.json({ leads: [] });
      const since = moves[0]!.at - 6 * 3_600;
      const news = (
        await db.execute(sql`
        select id, headline, source, url, extract(epoch from published_at)::bigint as at, threat
        from news_items where published_at >= to_timestamp(${since})
          and (${m.country}::text is null or country = ${m.country})
        order by published_at limit 2000`)
      ).rows as {
        id: string | number;
        headline: string;
        source: string | null;
        url: string;
        at: string | number;
        threat: number | null;
      }[];
      const items: NewsItem[] = news.map((n) => ({
        id: String(n.id),
        headline: n.headline,
        source: n.source,
        url: n.url,
        at: Number(n.at),
        threat: n.threat,
      }));
      const related = rankRelated(m.question, items, 200).map((n) => ({
        at: n.at,
        headline: n.headline,
      }));
      return NextResponse.json({ leads: leads(moves, related) });
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
  },
);
