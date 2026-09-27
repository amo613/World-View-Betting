// GET /api/markets/[id]/events?range=24h: the map events that mark the market's
// chart (spec 0019 AC-12): quakes, conflict and disaster alerts within their radius
// of the market, and the related headlines, inside the chart window. The rows come
// from map_events_latest (kept 7 days) and news_items; features/trade/chart-events.ts
// picks and labels them.
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { rankRelated, type NewsItem } from "@/features/trade/activity";
import { EVENT_RADIUS_KM, pickChartEvents, type EventRow } from "@/features/trade/chart-events";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const RANGE_SECS: Record<string, number> = {
  "1h": 3_600,
  "24h": 86_400,
  "7d": 7 * 86_400,
  "30d": 30 * 86_400,
};
const MAX_RADIUS_KM = Math.max(...Object.values(EVENT_RADIUS_KM));

export const GET = protect(
  "public_read",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    const span = RANGE_SECS[req.nextUrl.searchParams.get("range") ?? "24h"] ?? 86_400;
    const to = Math.floor(Date.now() / 1000);
    const from = to - span;
    try {
      const db = getDb();
      const market = (
        await db.execute(
          sql`select question, country, latitude::float8 as latitude, longitude::float8 as longitude
            from markets where market_id = ${id}::numeric limit 1`,
        )
      ).rows[0] as
        | {
            question: string;
            country: string | null;
            latitude: number | null;
            longitude: number | null;
          }
        | undefined;
      if (!market) return NextResponse.json({ error: "market not found" }, { status: 404 });
      const at =
        market.latitude !== null && market.longitude !== null
          ? { latitude: market.latitude, longitude: market.longitude }
          : null;
      let rows: EventRow[] = [];
      if (at) {
        // A box around the market first (the index), the exact radius in the picker.
        const dLat = MAX_RADIUS_KM / 111;
        const dLon = MAX_RADIUS_KM / (111 * Math.max(Math.cos((at.latitude * Math.PI) / 180), 0.1));
        rows = (
          (
            await db.execute(sql`
          select layer, name, extract(epoch from observed_at)::bigint as at,
                 latitude::float8 as latitude, longitude::float8 as longitude, props
          from map_events_latest
          where layer in ('quakes', 'conflict', 'disasters')
            and observed_at >= to_timestamp(${from})
            and latitude between ${at.latitude - dLat} and ${at.latitude + dLat}
            and longitude between ${at.longitude - dLon} and ${at.longitude + dLon}
          order by observed_at desc limit 2000`)
          ).rows as (Omit<EventRow, "at"> & { at: string | number })[]
        ).map((r) => ({ ...r, at: Number(r.at) }));
      }
      const news = (
        await db.execute(sql`
        select id, headline, source, url, extract(epoch from published_at)::bigint as at, threat
        from news_items
        where published_at >= to_timestamp(${from})
          and (${market.country}::text is null or country = ${market.country})
        order by published_at desc limit 400`)
      ).rows as {
        id: string | number;
        headline: string;
        source: string | null;
        url: string;
        at: string | number;
        threat: number | null;
      }[];
      const items: NewsItem[] = news.map((r) => ({
        id: String(r.id),
        headline: r.headline,
        source: r.source,
        url: r.url,
        at: Number(r.at),
        threat: r.threat,
      }));
      const headlines = rankRelated(market.question, items).map((n) => ({
        at: n.at,
        headline: n.headline,
      }));
      return NextResponse.json({
        events: pickChartEvents(rows, at, headlines, from, to),
        from,
        to,
      });
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
  },
);
