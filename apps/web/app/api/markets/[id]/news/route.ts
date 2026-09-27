// GET /api/markets/[id]/news: headlines of the last three days that fit the market's
// question (features/trade/activity.ts ranks them by shared words): from the
// market's country when it has one, else every headline naming a keyword. When
// nothing matches, the country's newest headlines stand in (`basis: "country"`).
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { keywords, rankRelated, type NewsItem } from "@/features/trade/activity";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  id: string | number;
  headline: string;
  source: string | null;
  url: string;
  at: string | number | null;
  threat: number | null;
}

const toItem = (r: Row): NewsItem => ({
  id: String(r.id),
  headline: r.headline,
  source: r.source,
  url: r.url,
  at: Number(r.at ?? 0),
  threat: r.threat,
});

export const GET = protect(
  "public_read",
  async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    try {
      const db = getDb();
      const market = (
        await db.execute(
          sql`select question, country from markets where market_id = ${id}::numeric limit 1`,
        )
      ).rows[0] as { question: string; country: string | null } | undefined;
      if (!market) return NextResponse.json({ error: "market not found" }, { status: 404 });
      const words = keywords(market.question);
      // Keywords are lower case letters and digits only, so the pattern needs no escaping.
      const pattern = words.length ? words.join("|") : null;
      const rows = (
        await db.execute(sql`
        select id, headline, source, url, extract(epoch from published_at)::bigint as at, threat
        from news_items
        where published_at > now() - interval '3 days'
          and (case when ${market.country}::text is not null then country = ${market.country}
                    else ${pattern}::text is not null and headline ~* ${pattern} end)
        order by published_at desc limit 400`)
      ).rows as unknown as Row[];
      const items = rows.map(toItem);
      const related = rankRelated(market.question, items);
      if (related.length > 0) return NextResponse.json({ items: related, basis: "match" });
      return NextResponse.json({ items: items.slice(0, 4), basis: "country" });
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
  },
);
