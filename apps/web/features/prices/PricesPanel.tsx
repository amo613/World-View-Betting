"use client";
// The prices section (spec 0016 market sources; the engineer's direction: stocks
// and crypto are their own area like WorldMonitor's markets page, never pins in
// the ocean): tabs Stocks · Crypto, a search box, one dense row per instrument
// (symbol, name, price, change), and for the selected instrument the 24 h line,
// the markets bound to it and the amber create action (the same prefilled draft a
// quote card offers). Every quote carries its own freshness.
import { MagnifyingGlass, Plus } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Badge, Empty, Skeleton, Sparkline } from "@/components/ui/Card";
import { cn } from "@/lib/cn";
import type { PriceRow, PricesFeedJob } from "@/lib/prices";
import { CreateMarketFlow } from "@/features/market-create/CreateMarketFlow";
import { draftFromEvent } from "@/features/market-create/prefill";
import type { MarketDraftSubmission } from "@/features/market-create/types";
import type { MarketViewDto } from "@/features/trade/dto";
import { filterInstruments, formatChange, formatPrice, isStaleQuote, type PriceKind } from "./rows";
import { backgroundFetch } from "@/features/protection/backoff";

interface PricesResponse {
  instruments: PriceRow[];
  job: PricesFeedJob | null;
  asOf: number;
}
interface QuotePoint {
  t: number;
  price: string;
}

const ago = (ts: number | null, nowSecs: number) => {
  if (ts === null) return "no quote yet";
  const s = Math.max(0, nowSecs - ts);
  return s < 90
    ? "just now"
    : s < 5_400
      ? `${Math.round(s / 60)} min ago`
      : `${Math.round(s / 3_600)} h ago`;
};

export function PricesPanel({
  onOpenMarket,
  onCreateMarket,
}: {
  onOpenMarket: (marketId: string) => void;
  onCreateMarket: (s: MarketDraftSubmission) => void;
}) {
  const [data, setData] = useState<PricesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<PriceKind>("stock");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [series, setSeries] = useState<QuotePoint[] | null>(null);
  const [markets, setMarkets] = useState<MarketViewDto[] | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const nowSecs = Math.floor(Date.now() / 1000);

  // The list, refreshed every 60 s (the engine polls tier 1 instruments every minute).
  useEffect(() => {
    let ok = true;
    const load = () =>
      backgroundFetch("/api/prices", { cache: "no-store" })
        .then((r) =>
          r.ok
            ? (r.json() as Promise<PricesResponse>)
            : Promise.reject(new Error(`prices ${r.status}`)),
        )
        .then((j) => ok && setData(j))
        .catch(
          (e: unknown) => ok && setError(e instanceof Error ? e.message : "prices unavailable"),
        );
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => {
      ok = false;
      clearInterval(id);
    };
  }, []);

  const rows = useMemo(
    () => (data ? filterInstruments(data.instruments, kind, query) : []),
    [data, kind, query],
  );
  const row = useMemo(
    () => data?.instruments.find((r) => r.instrumentId === selected) ?? null,
    [data, selected],
  );

  // The selected instrument: its 24 h line and the markets bound to it.
  useEffect(() => {
    if (!row) return;
    let ok = true;
    setSeries(null);
    setMarkets(null);
    backgroundFetch(`/api/quotes/${encodeURIComponent(row.symbol)}?range=24h`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ points?: QuotePoint[] }>) : null))
      .then((j) => ok && setSeries(j?.points ?? []))
      .catch(() => ok && setSeries([]));
    backgroundFetch(`/api/markets?instrumentId=${encodeURIComponent(row.instrumentId)}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ markets?: MarketViewDto[] }>) : null))
      .then((j) => ok && setMarkets(j?.markets ?? []))
      .catch(() => ok && setMarkets([]));
    return () => {
      ok = false;
    };
  }, [row]);

  const draft = useMemo(
    () =>
      row && row.price !== null
        ? draftFromEvent({
            layerId: "quotes",
            name: `${row.symbol.toUpperCase()} ${row.price}`,
            longitude: row.lon,
            latitude: row.lat,
            isBin: false,
            meta: {
              symbol: row.symbol,
              name: row.name,
              price: row.price,
              kind: row.kind,
              instrument_id: row.instrumentId,
            },
          })
        : null,
    [row],
  );

  if (error) return <Empty>{error}</Empty>;
  if (!data) {
    return (
      <div className="flex flex-col gap-2" aria-busy>
        <Skeleton className="h-8" />
        <Skeleton className="h-40" />
      </div>
    );
  }
  const interval = data.job?.intervalSecs ?? 60;
  const feedStale =
    !data.job || data.job.lastSuccessAt === null || nowSecs - data.job.lastSuccessAt > interval * 3;

  return (
    <div className="flex flex-col gap-2 font-data text-[13px]">
      <div className="flex items-center gap-2">
        <div className="flex flex-1 rounded-control border border-hairline bg-surface p-0.5 text-[12px]">
          {(["stock", "crypto"] as const).map((k) => (
            <button
              key={k}
              onClick={() => {
                setKind(k);
                setSelected(null);
              }}
              className={cn(
                "flex-1 rounded-[3px] px-3 py-1 transition-colors ease-station",
                kind === k
                  ? "bg-surface-raised text-content"
                  : "text-content-muted hover:text-content",
              )}
            >
              {k === "stock" ? "Stocks" : "Crypto"}{" "}
              <span className="text-content-faint">
                {data.instruments.filter((r) => r.kind === k).length}
              </span>
            </button>
          ))}
        </div>
        <Badge kind={feedStale ? "stale" : "live"}>{feedStale ? "stale" : "live"}</Badge>
      </div>
      <label className="flex items-center gap-2 rounded-control border border-hairline bg-ground px-2 py-1">
        <MagnifyingGlass size={13} className="text-content-faint" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search symbol or name"
          className="w-full bg-transparent text-[13px] text-content outline-none placeholder:text-content-faint"
        />
      </label>

      {row && (
        <section className="rounded-panel border border-hairline bg-surface-raised p-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-content">
                {row.symbol.toUpperCase()}{" "}
                <span className="font-normal text-content-muted">{row.name}</span>
              </div>
              <div className="text-[11px] text-content-faint">
                {row.exchange} · {row.source ?? "no source"} · {ago(row.observedAt, nowSecs)}
                {row.sourcesAgreeing !== null && row.sourcesAgreeing > 1
                  ? ` · ${row.sourcesAgreeing} sources agree`
                  : ""}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[17px] font-semibold tabular-nums text-content">
                {formatPrice(row.price)}
              </div>
              <div
                className={cn(
                  "text-[12px] tabular-nums",
                  row.changePct === null
                    ? "text-content-faint"
                    : row.changePct >= 0
                      ? "text-yes"
                      : "text-no",
                )}
              >
                {formatChange(row.changePct)} 24h
              </div>
            </div>
          </div>
          <div className="mt-2">
            {series === null ? (
              <Skeleton className="h-10" />
            ) : (
              <Sparkline
                values={series.map((p) => Number(p.price))}
                up={row.changePct === null ? null : row.changePct >= 0}
              />
            )}
          </div>
          <div className="mt-2 flex items-center justify-between">
            <span className="text-[11px] uppercase tracking-[0.08em] text-content-faint">
              Markets on {row.symbol.toUpperCase()}
            </span>
            {draft && (
              <Button
                variant="primary"
                onClick={() => setCreateOpen(true)}
                className="py-1 text-[12px]"
              >
                <Plus size={12} weight="bold" /> Create market
              </Button>
            )}
          </div>
          {markets === null ? (
            <Skeleton className="mt-1 h-8" />
          ) : markets.length === 0 ? (
            <Empty>no market on this instrument yet</Empty>
          ) : (
            <ul className="mt-1 flex flex-col gap-1">
              {markets.map((m) => (
                <li key={m.marketId}>
                  <button
                    onClick={() => onOpenMarket(m.marketId)}
                    className="w-full rounded-control border border-hairline bg-surface px-2 py-1.5 text-left text-content hover:border-content-faint"
                  >
                    {m.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {draft && (
            <CreateMarketFlow
              key={`${draft.sourceLayerId}:${draft.sourceEventName}:${draft.latitude}:${draft.longitude}`}
              open={createOpen}
              onOpenChange={setCreateOpen}
              draft={draft}
              onSubmit={onCreateMarket}
            />
          )}
        </section>
      )}

      {rows.length === 0 ? (
        <Empty>no instrument matches</Empty>
      ) : (
        <ul className="flex flex-col">
          {rows.map((r) => {
            const stale = isStaleQuote(r.observedAt, interval, nowSecs);
            return (
              <li key={r.instrumentId}>
                <button
                  onClick={() => setSelected(r.instrumentId === selected ? null : r.instrumentId)}
                  aria-pressed={r.instrumentId === selected}
                  className={cn(
                    "flex w-full items-center gap-2 border-b border-hairline px-1 py-1.5 text-left transition-colors ease-station hover:bg-surface-raised",
                    r.instrumentId === selected && "bg-surface-raised",
                  )}
                >
                  <span className="w-16 shrink-0 truncate font-semibold text-content">
                    {r.symbol.toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-content-muted">{r.name}</span>
                  <span
                    className={cn(
                      "w-24 shrink-0 text-right tabular-nums",
                      stale ? "text-content-faint" : "text-content",
                    )}
                    title={stale ? "quote stale" : undefined}
                  >
                    {formatPrice(r.price)}
                  </span>
                  <span
                    className={cn(
                      "w-16 shrink-0 text-right tabular-nums text-[12px]",
                      r.changePct === null
                        ? "text-content-faint"
                        : r.changePct >= 0
                          ? "text-yes"
                          : "text-no",
                    )}
                  >
                    {formatChange(r.changePct)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="text-[11px] text-content-faint">
        Finnhub · Yahoo Finance · Google Finance · CoinGecko · Binance · observed prices, never an
        average
      </div>
    </div>
  );
}
