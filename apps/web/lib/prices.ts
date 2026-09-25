// Stocks and crypto (spec 0016 market sources) as their own section, like
// WorldMonitor's markets page: every active instrument with its latest stored
// quote and the feed job's freshness, one database round trip. Shared by the
// prices panel (/api/prices) and the map's quotes layer (the pins, hidden from
// the rail by default).
import { sql } from "drizzle-orm";
import { changePct } from "@/features/prices/rows";
import { getDb } from "./db";

export interface PriceRow {
  instrumentId: string;
  /** Finnhub form for stocks (NVDA), CoinGecko id for crypto (bitcoin). */
  symbol: string;
  name: string;
  kind: "stock" | "crypto";
  exchange: string;
  lon: number;
  lat: number;
  price: number | null;
  prevClose: number | null;
  /** Percent versus the previous close, two decimals; null without both numbers. */
  changePct: number | null;
  source: string | null;
  sourcesAgreeing: number | null;
  /** Unix seconds of the latest quote; null when none is stored yet. */
  observedAt: number | null;
}

export interface PricesFeedJob {
  lastSuccessAt: number | null;
  lastError: string | null;
  intervalSecs: number;
}

interface Row {
  instrument_id: string | number;
  symbol: string;
  name: string;
  kind: "stock" | "crypto";
  exchange: string;
  lon: number;
  lat: number;
  price: string | null;
  prev_close: string | null;
  source: string | null;
  agreeing: number | null;
  t: string | number | null;
}
interface JobRow {
  last_success_at: string | number | null;
  last_error: string | null;
  interval_secs: number;
}

export async function listPrices(): Promise<{ rows: PriceRow[]; job: PricesFeedJob | null }> {
  const [res, jobRes] = await Promise.all([
    getDb().execute(sql`
      select i.id as instrument_id, i.symbol, i.name, i.kind, i.exchange, i.exchange_lon::float8 as lon, i.exchange_lat::float8 as lat,
             q.price::text as price, q.prev_close::text as prev_close, q.source, q.sources_agreeing as agreeing, extract(epoch from q.time)::bigint as t
      from instruments i
      left join lateral (select price, prev_close, source, sources_agreeing, time from quotes where instrument_id = i.id order by time desc limit 1) q on true
      where i.active
      order by i.kind, i.tier, i.symbol`),
    getDb().execute(sql`
      select json_build_object('last_success_at', extract(epoch from j.last_success_at)::bigint, 'last_error', j.last_error, 'interval_secs', j.interval_secs) as job
      from feed_jobs j where j.layer = 'quotes' order by j.last_success_at desc nulls last limit 1`),
  ]);
  const rows = (res.rows as unknown as Row[]).map((r): PriceRow => {
    const price = r.price === null ? null : Number(r.price);
    const prevClose = r.prev_close === null ? null : Number(r.prev_close);
    return {
      instrumentId: String(r.instrument_id),
      symbol: r.symbol,
      name: r.name,
      kind: r.kind,
      exchange: r.exchange,
      lon: r.lon,
      lat: r.lat,
      price,
      prevClose,
      changePct: changePct(price, prevClose),
      source: r.source,
      sourcesAgreeing: r.agreeing,
      observedAt: r.t === null ? null : Number(r.t),
    };
  });
  const j = (jobRes.rows as unknown as { job: JobRow | null }[])[0]?.job ?? null;
  const job: PricesFeedJob | null = j
    ? {
        lastSuccessAt: j.last_success_at === null ? null : Number(j.last_success_at),
        lastError: j.last_error,
        intervalSecs: j.interval_secs,
      }
    : null;
  return { rows, job };
}
