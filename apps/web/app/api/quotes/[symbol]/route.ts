// GET /api/quotes/[symbol]?range=24h: an instrument's stored quotes (spec 0016
// market sources) for the card's sparkline, one query: the instrument row plus
// its observed prices in the range, newest last. The symbol is the Finnhub form
// for stocks (NVDA) or the CoinGecko id for crypto (bitcoin); the Yahoo form
// (BTC-USD) is accepted too.
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const RANGES: Record<string, number> = {
  "1h": 3_600,
  "24h": 86_400,
  "7d": 7 * 86_400,
  "30d": 30 * 86_400,
};

interface Row {
  instrument: {
    id: string | number;
    symbol: string;
    name: string;
    kind: string;
    exchange: string;
    yahoo_symbol: string;
  } | null;
  points: {
    t: string | number;
    price: string;
    prev_close: string | null;
    source: string;
    agreeing: number;
  }[];
}

export const GET = protect(
  "public_read",
  async (req: NextRequest, { params }: { params: Promise<{ symbol: string }> }) => {
    const { symbol } = await params;
    const key = decodeURIComponent(symbol ?? "").trim();
    if (!key || key.length > 40)
      return NextResponse.json({ error: "symbol required" }, { status: 400 });
    const seconds = RANGES[req.nextUrl.searchParams.get("range") ?? "24h"];
    if (!seconds)
      return NextResponse.json({ error: "range must be one of 1h, 24h, 7d, 30d" }, { status: 400 });

    let row: Row | undefined;
    try {
      row = (
        (
          await getDb().execute(sql`
          with i as (select id, symbol, name, kind, exchange, yahoo_symbol from instruments
                     where lower(symbol) = lower(${key}) or lower(yahoo_symbol) = lower(${key}) limit 1)
          select (select row_to_json(i) from i) as instrument,
                 (select coalesce(json_agg(json_build_object('t', extract(epoch from q.time)::bigint, 'price', q.price::text, 'prev_close', q.prev_close::text,
                                                             'source', q.source, 'agreeing', q.sources_agreeing) order by q.time), '[]'::json)
                    from quotes q, i where q.instrument_id = i.id and q.time > now() - make_interval(secs => ${seconds})) as points`)
        ).rows as unknown as Row[]
      )[0];
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
    if (!row?.instrument)
      return NextResponse.json({ error: "unknown instrument" }, { status: 404 });
    return jsonResponse(req, {
      instrument: { ...row.instrument, id: String(row.instrument.id) },
      points: row.points.map((p) => ({
        t: Number(p.t),
        price: Number(p.price),
        prevClose: p.prev_close === null ? null : Number(p.prev_close),
        source: p.source,
        agreeing: p.agreeing,
      })),
    });
  },
);
