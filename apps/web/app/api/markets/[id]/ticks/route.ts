// GET /api/markets/[id]/ticks?range=24h&count=180: price history for the chart
// from `trades.prices_after` (spec 0016 AC-4: only trades move the price, so the
// trades ARE the history). One database round trip: trades in the range are
// bucketed with date_bin (1 minute up to 6 hours, 5 minutes up to 24 hours, 1
// hour beyond), the last trade per bucket wins (slot, tx_sig), and the series is
// seeded with the market's opening prices so a market with no trades renders a
// flat line. Never fabricated: no trades means the seed tick only.
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { openingPricesBps, type MarketTicksResponse, type PriceTick } from "@/features/trade/ticks";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const RANGES: Record<string, { seconds: number; bucket: string }> = {
  "1h": { seconds: 3_600, bucket: "1 minute" },
  "6h": { seconds: 6 * 3_600, bucket: "1 minute" },
  "24h": { seconds: 24 * 3_600, bucket: "5 minutes" },
  "7d": { seconds: 7 * 24 * 3_600, bucket: "1 hour" },
  "30d": { seconds: 30 * 24 * 3_600, bucket: "1 hour" },
};

interface Row {
  market: { outcome_count: number; opened: string | number; labels: string[] | null } | null;
  ticks: { t: string | number; p: number[] }[];
}

export const GET = protect(
  "public_read",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!id || !/^\d+$/.test(id))
      return NextResponse.json({ error: "market id required" }, { status: 400 });
    const range = RANGES[req.nextUrl.searchParams.get("range") ?? "24h"];
    if (!range)
      return NextResponse.json(
        { error: "range must be one of 1h, 6h, 24h, 7d, 30d" },
        { status: 400 },
      );
    const count = Math.min(
      2_000,
      Math.max(1, Number(req.nextUrl.searchParams.get("count") ?? "500")),
    );

    let row: Row | undefined;
    try {
      row = (
        (
          await getDb().execute(sql`
          with m as (
            select id, outcome_count, extract(epoch from created_at)::bigint as opened,
                   (select json_agg(o.label order by o.outcome_index) from market_outcomes o where o.market_id = markets.id) as labels
            from markets where market_id = ${id}::numeric
          ),
          t as (
            select date_bin(${range.bucket}::interval, tr.created_at, timestamp '2020-01-01') as bucket, tr.prices_after, tr.slot, tr.tx_sig
            from trades tr, m where tr.market_id = m.id and tr.created_at >= now() - make_interval(secs => ${range.seconds})
          ),
          last as (
            select distinct on (bucket) extract(epoch from bucket)::bigint as t, prices_after as p
            from t order by bucket, slot desc nulls last, tx_sig desc
          )
          select (select row_to_json(m) from m) as market,
                 (select coalesce(json_agg(json_build_object('t', t, 'p', p) order by t), '[]'::json) from last) as ticks`)
        ).rows as unknown as Row[]
      )[0];
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
    if (!row?.market) return NextResponse.json({ error: "market not found" }, { status: 404 });

    const n = row.market.outcome_count;
    const labels =
      row.market.labels?.length === n
        ? row.market.labels
        : Array.from({ length: n }, (_, i) => `Outcome ${i + 1}`);
    const traded: PriceTick[] = row.ticks.map((x) => ({
      t: Number(x.t),
      pricesBps: x.p.slice(0, n),
    }));
    // Seed at the market's open (or one bucket before the first trade, whichever is earlier).
    const firstT = traded[0]?.t ?? Math.floor(Date.now() / 1_000);
    const seedT = Math.min(Number(row.market.opened), firstT - 60);
    const ticks = [{ t: seedT, pricesBps: openingPricesBps(n) }, ...traded].slice(-count);

    return NextResponse.json({
      marketId: id,
      outcomeLabels: labels,
      ticks,
    } satisfies MarketTicksResponse);
  },
);
