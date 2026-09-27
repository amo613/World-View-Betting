// GET /api/news/[id]: one stored headline with its summary, for the map card's
// "read" action (spec 0016 click model child). One row read; nothing upstream.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  id: string | number;
  headline: string;
  summary: string | null;
  source: string | null;
  url: string;
  country: string | null;
  published_at: string | number | null;
  sentiment_label: string | null;
}

export const GET = protect(
  "public_read",
  async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id ?? ""))
      return NextResponse.json({ error: "id required" }, { status: 400 });
    try {
      const rows = (
        await getDb().execute(sql`
        select id, headline, summary, source, url, country, extract(epoch from published_at)::bigint as published_at, sentiment_label
        from news_items where id = ${id}::bigint`)
      ).rows as unknown as Row[];
      const r = rows[0];
      if (!r) return NextResponse.json({ error: "not found" }, { status: 404 });
      return NextResponse.json({
        id: Number(r.id),
        headline: r.headline,
        summary: r.summary,
        source: r.source,
        url: r.url,
        country: r.country,
        publishedAt: r.published_at === null ? null : Number(r.published_at),
        sentimentLabel: r.sentiment_label,
      });
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
  },
);
