"use client";
// The country brief (spec 0016 click model child, AC-14, AC-14a; UI direction
// child): the one thing a map click opens in the side panel, built like
// WorldMonitor's country page from the precomputed `country_briefs` row (one
// request). Header with flag, name, ISO and a watch star; share and expand; tabs
// Overview · Security · Economy · News · Markets. Overview: the gauge with trend,
// the five factor scorecard, hazard tiles, dense headlines with a sentiment dot,
// markets with their odds bar, the amber create action. Every section carries its
// own freshness; the header the brief's build age; an empty section says "no data
// yet". Nothing here resolves a market.
import { cn } from "@/lib/cn";
import {
  ArrowSquareOut,
  ArrowsInSimple,
  ArrowsOutSimple,
  Fire,
  Plus,
  ShareNetwork,
  Star,
  Tornado,
  Waves,
  Wind,
  Mountains,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import {
  Badge,
  Card,
  DataRow,
  Empty,
  Gauge,
  OddsBar,
  ScoreBar,
  Section,
  Skeleton,
  StatTiles,
} from "@/components/ui/Card";
import { outcomeBg } from "@/components/trade/palette";
import { CreateMarketFlow } from "@/features/market-create/CreateMarketFlow";
import { canCreateMarket, draftFromCountry } from "@/features/market-create/prefill";
import type { MarketDraftSubmission } from "@/features/market-create/types";
import {
  briefShareUrl,
  builtLabel,
  isEmptyEconomy,
  isEmptyHazards,
  isEmptySecurity,
  ucdpTrendLine,
  updatedLabel,
  type BriefNews,
  type BriefUcdp,
  type CountryBrief,
  advisoryLabel,
  changeLabel,
} from "./brief";
import { backgroundFetch } from "@/features/protection/backoff";

type Tab = "overview" | "security" | "economy" | "news" | "markets";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "security", label: "Security" },
  { id: "economy", label: "Economy" },
  { id: "news", label: "News" },
  { id: "markets", label: "Markets" },
];
const WATCH_KEY = "gev.watch";

const compact = (n: number) =>
  Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);
const strip = (s: string) => s.replace(/^\d+\.\s*/, "");

function watched(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(WATCH_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function ago(ts: number, nowMs: number): string {
  const s = Math.max(0, Math.floor(nowMs / 1000 - ts));
  if (s < 3_600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

interface MarketRow {
  marketId: string;
  title: string;
  status: number;
}

/** A dense headline row: sentiment dot, headline, source and age. */
function Headline({ n, nowMs }: { n: BriefNews; nowMs: number }) {
  const dot =
    n.sentiment_label === "negative"
      ? "bg-no"
      : n.sentiment_label === "positive"
        ? "bg-yes"
        : n.sentiment_label === "neutral"
          ? "bg-content-muted"
          : "bg-content-faint";
  const ts = n.published_at ? Math.floor(Date.parse(n.published_at) / 1000) : null;
  return (
    <li className="flex items-start gap-2 border-b border-hairline py-1.5 last:border-b-0">
      <span
        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`}
        aria-label={n.sentiment_label ?? "no sentiment"}
      />
      <div className="min-w-0 flex-1">
        <a
          href={n.url}
          target="_blank"
          rel="noopener noreferrer"
          className="line-clamp-2 text-[13px] leading-snug text-content hover:underline"
        >
          {n.headline}
        </a>
        <div className="mt-0.5 flex items-center gap-2 font-data text-[11px] text-content-faint">
          <span className="truncate text-content-muted">{n.site ?? n.source ?? "wire"}</span>
          {ts && <span>{ago(ts, nowMs)}</span>}
          {n.source === "webz" && <Badge kind="source">sentiment</Badge>}
        </div>
      </div>
    </li>
  );
}

export function CountryPanel({
  iso,
  wide,
  onToggleWide,
  onOpenMarket,
  onCreateMarket,
}: {
  iso: string;
  wide: boolean;
  onToggleWide: () => void;
  onOpenMarket: (marketId: string) => void;
  onCreateMarket: (submission: MarketDraftSubmission) => void;
}) {
  const [b, setB] = useState<CountryBrief | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [star, setStar] = useState(false);
  const [copied, setCopied] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [allMarkets, setAllMarkets] = useState<MarketRow[] | null>(null);
  const now = Date.now();

  useEffect(() => {
    let ok = true;
    setB(null);
    setError(null);
    setTab("overview");
    setAllMarkets(null);
    setStar(watched().has(iso.toUpperCase()));
    backgroundFetch(`/api/country?iso=${encodeURIComponent(iso)}`, { cache: "no-store" })
      .then(async (r) => {
        const j = (await r.json()) as CountryBrief | { error: string };
        if (!ok) return;
        if (!r.ok || "error" in j)
          setError(("error" in j && j.error) || "Country brief unavailable");
        else setB(j);
      })
      .catch(() => ok && setError("Country brief unavailable"));
    return () => {
      ok = false;
    };
  }, [iso]);

  // The Markets tab lists every open market of the country (the brief holds the top three).
  useEffect(() => {
    if (tab !== "markets" || allMarkets !== null) return;
    let ok = true;
    backgroundFetch(`/api/markets?country=${encodeURIComponent(iso)}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ markets?: MarketRow[] }>)
      .then((j) => ok && setAllMarkets(j.markets ?? []))
      .catch(() => ok && setAllMarkets([]));
    return () => {
      ok = false;
    };
  }, [tab, iso, allMarkets]);

  const toggleStar = useCallback(() => {
    const set = watched();
    const key = iso.toUpperCase();
    if (set.has(key)) set.delete(key);
    else set.add(key);
    try {
      localStorage.setItem(WATCH_KEY, JSON.stringify([...set]));
    } catch {
      /* ignore */
    }
    setStar(set.has(key));
  }, [iso]);

  const share = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(briefShareUrl(window.location.origin, iso.toUpperCase()));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard blocked */
    }
  }, [iso]);

  const draft = useMemo(
    () => (b ? draftFromCountry(b.country, b.name, b.center?.[1] ?? 0, b.center?.[0] ?? 0) : null),
    [b],
  );

  if (error) return <Empty>{error}</Empty>;
  if (!b) {
    return (
      <div className="flex flex-col gap-2" aria-busy>
        <Skeleton className="h-10" />
        <Skeleton className="h-24" />
        <Skeleton className="h-8" />
        <Skeleton className="h-32" />
        <Skeleton className="h-20" />
      </div>
    );
  }

  const fresh = (at: string | null) => updatedLabel(at, now) ?? "no observation";
  // A country market needs a country level data source that resolves it; none is
  // live yet, so the brief says so instead of offering a market that could never settle.
  const createButton =
    draft && !canCreateMarket(draft.sourceLayerId) ? (
      <p className="font-data text-[12px] text-content-faint">
        Markets on this country open from its quake, fire and flight cards on the map, or from
        Prices.
      </p>
    ) : (
      draft && (
        <>
          <Button
            variant="primary"
            onClick={() => setCreateOpen(true)}
            className="w-full justify-center"
          >
            <Plus size={14} weight="bold" /> Create a market on {b.name}
          </Button>
          <CreateMarketFlow
            key={`${draft.sourceLayerId}:${draft.sourceEventName}:${draft.latitude}:${draft.longitude}`}
            open={createOpen}
            onOpenChange={setCreateOpen}
            draft={draft}
            onSubmit={(s) => {
              setCreateOpen(false);
              onCreateMarket(s);
            }}
          />
        </>
      )
    );

  const scorecard = (
    <Section label="Scorecard" right={fresh(b.instability.observed_at)}>
      <div className="flex flex-col gap-1.5">
        {b.scorecard.map((s) => (
          <ScoreBar key={s.factor} label={s.factor} value={s.value} />
        ))}
      </div>
    </Section>
  );

  const hazardTiles = (
    <Section label="Live hazards" right={fresh(b.hazards.observed_at)}>
      {isEmptyHazards(b.hazards) ? (
        <Empty />
      ) : (
        <StatTiles cols={5} className="gap-1.5">
          <Card
            label="Quakes 7d"
            value={b.hazards.quakes_7d}
            tone={b.hazards.quakes_7d > 0 ? "signal" : undefined}
            className="p-2"
            sub={<Waves size={12} />}
          />
          <Card
            label="Fires 24h"
            value={b.hazards.fires_24h}
            tone={b.hazards.fires_24h > 0 ? "signal" : undefined}
            className="p-2"
            sub={<Fire size={12} />}
          />
          <Card
            label="Volcano"
            value={b.hazards.volcanoes_active}
            tone={b.hazards.volcanoes_active > 0 ? "no" : undefined}
            className="p-2"
            sub={<Mountains size={12} />}
          />
          <Card
            label="Storms"
            value={b.hazards.storms_active}
            tone={b.hazards.storms_active > 0 ? "no" : undefined}
            className="p-2"
            sub={<Tornado size={12} />}
          />
          <Card
            label="AQI"
            value={b.hazards.air_quality_worst ?? "—"}
            tone={(b.hazards.air_quality_worst ?? 0) >= 100 ? "no" : undefined}
            className="p-2"
            sub={<Wind size={12} />}
          />
        </StatTiles>
      )}
    </Section>
  );

  const security = (
    <Section label="Security" right={fresh(b.security.observed_at)}>
      {isEmptySecurity(b.security) ? (
        <Empty />
      ) : (
        <StatTiles cols={3} className="gap-1.5">
          <Card
            label="Conflict 7d"
            value={b.security.conflict_events_7d}
            tone={b.security.conflict_events_7d > 0 ? "signal" : undefined}
            className="p-2"
          />
          <Card
            label="Conflict 24h"
            value={b.security.conflict_events_24h}
            tone={b.security.conflict_events_24h > 0 ? "no" : undefined}
            className="p-2"
          />
          <Card label="Bases" value={b.security.bases} className="p-2" />
          <Card label="Nuclear" value={b.security.nuclear} className="p-2" />
          <Card
            label="Chokepoints"
            value={b.security.chokepoints_nearby}
            className="p-2"
            hint="within ~150 km of the country"
          />
        </StatTiles>
      )}
      {b.security.ucdp && <UcdpFigures u={b.security.ucdp} />}
    </Section>
  );

  const economy = (
    <Section
      label="Economy"
      right={
        b.economy.observed_at ? `vintage ${b.economy.observed_at.slice(0, 4)}` : "no observation"
      }
    >
      {isEmptyEconomy(b.economy) ? (
        <Empty />
      ) : (
        <>
          <StatTiles cols={2} className="gap-1.5">
            <Card
              label="Population"
              value={b.economy.population === null ? "—" : compact(b.economy.population)}
              className="p-2"
            />
            <Card
              label="GDP"
              value={b.economy.gdp_md === null ? "—" : `$${compact(b.economy.gdp_md * 1_000_000)}`}
              className="p-2"
            />
          </StatTiles>
          <dl className="mt-2">
            {b.economy.income_group && (
              <DataRow label="Income group" value={strip(b.economy.income_group)} />
            )}
            {b.economy.economy && <DataRow label="Economy" value={strip(b.economy.economy)} />}
            {b.economy.continent && <DataRow label="Continent" value={b.economy.continent} />}
            {b.economy.subregion && <DataRow label="Region" value={b.economy.subregion} />}
          </dl>
        </>
      )}
    </Section>
  );

  const news = (limit?: number) => (
    <Section label={`News${limit ? "" : ` (${b.news.length})`}`} right={fresh(b.news_observed_at)}>
      {b.news.length === 0 ? (
        <Empty />
      ) : (
        <ul className="flex flex-col">
          {(limit ? b.news.slice(0, limit) : b.news).map((n) => (
            <Headline key={n.id} n={n} nowMs={now} />
          ))}
        </ul>
      )}
    </Section>
  );

  const marketCards = (
    <ul className="flex flex-col gap-1.5">
      {b.markets.map((m) => {
        const label = m.question || `Market #${m.market_id}`;
        return (
          <li key={m.market_id}>
            <button
              onClick={() => onOpenMarket(m.market_id)}
              className="w-full rounded-panel border border-hairline bg-surface-raised p-2 text-left hover:border-content-faint"
            >
              <div className="line-clamp-2 text-[13px] leading-snug text-content">{label}</div>
              <div className="mt-1.5">
                <OddsBar pricesBps={m.prices_bps} classes={outcomeBg} />
              </div>
              <div className="mt-1 flex items-center justify-between font-data text-[11px] text-content-faint">
                <span>
                  {m.prices_bps
                    .map((p, i) => `${i === 0 ? "" : "· "}${(p / 100).toFixed(0)}%`)
                    .join(" ")}
                </span>
                {m.resolve_at && (
                  <span>resolves {new Date(m.resolve_at).toLocaleDateString()}</span>
                )}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="flex flex-col gap-2 font-sans text-[13px]">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="text-[24px] leading-none" aria-hidden>
            {b.flag}
          </span>
          <div>
            <h1 className="text-[20px] font-semibold leading-tight text-content">{b.name}</h1>
            <p className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
              {b.country} · {builtLabel(b.computed_at, now)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            onClick={toggleStar}
            aria-pressed={star}
            aria-label="Watch this country"
            className={`rounded-control p-1 hover:bg-surface-raised ${star ? "text-signal" : "text-content-muted"}`}
          >
            <Star size={16} weight={star ? "fill" : "regular"} />
          </button>
          <button
            onClick={share}
            aria-label="Copy share link"
            title={copied ? "Link copied" : "Share"}
            className="rounded-control p-1 text-content-muted hover:bg-surface-raised hover:text-content"
          >
            <ShareNetwork size={16} />
          </button>
          <button
            onClick={onToggleWide}
            aria-label={wide ? "Collapse" : "Expand"}
            className="rounded-control p-1 text-content-muted hover:bg-surface-raised hover:text-content"
          >
            {wide ? <ArrowsInSimple size={16} /> : <ArrowsOutSimple size={16} />}
          </button>
        </div>
      </div>

      {/* Instability gauge + sub scores */}
      <div className="flex items-center gap-3 rounded-panel border border-hairline bg-surface p-3">
        <Gauge score={b.instability.score} trend={b.instability.trend} label="Instability" />
        <div className="min-w-0 flex-1">
          <dl className="grid grid-cols-2 gap-x-3">
            <DataRow label="Unrest" value={b.instability.sub.unrest ?? "—"} />
            <DataRow label="Conflict" value={b.instability.sub.conflict ?? "—"} />
            <DataRow label="Security" value={b.instability.sub.security ?? "—"} />
            <DataRow label="Information" value={b.instability.sub.information ?? "—"} />
          </dl>
          <div className="mt-1 font-data text-[11px] text-content-faint">
            {[
              b.instability.band,
              changeLabel(b.instability.change_24h),
              b.instability.trend ?? "no trend",
              fresh(b.instability.observed_at),
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {advisoryLabel(b.instability.advisory_level) && (
            <div
              className={cn(
                "mt-0.5 font-data text-[11px]",
                (b.instability.advisory_level ?? 0) >= 3 ? "text-no" : "text-content-muted",
              )}
            >
              {advisoryLabel(b.instability.advisory_level)}
            </div>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div
        role="tablist"
        className="flex rounded-control border border-hairline bg-surface p-0.5 font-data text-[12px]"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 rounded-[3px] px-2 py-1 transition-colors ease-station ${tab === t.id ? "bg-surface-raised text-content" : "text-content-muted hover:text-content"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <>
          {scorecard}
          {hazardTiles}
          {news(5)}
          <Section label={`Open markets (${b.markets.length})`}>
            {b.markets.length === 0 ? <Empty>no open markets yet</Empty> : marketCards}
            <div className="mt-2">{createButton}</div>
          </Section>
        </>
      )}
      {tab === "security" && (
        <>
          {security}
          {hazardTiles}
        </>
      )}
      {tab === "economy" && economy}
      {tab === "news" && (
        <>
          {news()}
          <a
            href={`/api/news?country=${b.country}&limit=40`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 font-data text-[11px] text-content-faint hover:text-content"
          >
            <ArrowSquareOut size={11} /> raw feed
          </a>
        </>
      )}
      {tab === "markets" && (
        <Section label="Open markets">
          {allMarkets === null ? (
            <Skeleton className="h-16" />
          ) : allMarkets.length === 0 ? (
            <Empty>no open markets yet</Empty>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {allMarkets.map((m) => (
                <li key={m.marketId}>
                  <button
                    onClick={() => onOpenMarket(m.marketId)}
                    className="w-full rounded-panel border border-hairline bg-surface-raised p-2 text-left text-[13px] text-content hover:border-content-faint"
                  >
                    {m.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2">{createButton}</div>
        </Section>
      )}

      <p className="font-data text-[10px] uppercase tracking-wider text-content-faint">
        {Object.entries(b.sources)
          .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`)
          .join(" · ")}
      </p>
    </div>
  );
}

/** UCDP's verified figures inside the conflict block (spec 0017 AC-30): no label of
 * their own; the sources footer names UCDP. */
function UcdpFigures({ u }: { u: BriefUcdp }) {
  const types: [keyof BriefUcdp["by_type"], string][] = [
    ["state_based", "State based"],
    ["non_state", "Non state"],
    ["one_sided", "One sided"],
  ];
  return (
    <div className="mt-2 flex flex-col gap-1.5 text-[12px]">
      <p className="text-content">
        Verified fatal events, 90 days: {u.events_90d} · {ucdpTrendLine(u)}
      </p>
      <StatTiles cols={3} className="gap-1.5">
        {types.map(([k, label]) => (
          <Card
            key={k}
            label={label}
            value={u.by_type[k].events}
            sub={`${u.by_type[k].deaths} deaths`}
            className="p-2"
          />
        ))}
      </StatTiles>
      {u.top_conflicts.length > 0 && (
        <p className="text-content-muted">
          Deadliest: {u.top_conflicts.map((c) => `${c.name} (${c.deaths})`).join(" · ")}
        </p>
      )}
      {u.latest.length > 0 && (
        <ul className="flex flex-col gap-1">
          {u.latest.map((e, i) => (
            <li key={i} className="rounded-control border border-hairline bg-ground p-1.5">
              <span className="text-content">
                {e.date} · {e.place ?? "place unknown"} · {e.deaths}{" "}
                {e.deaths === 1 ? "death" : "deaths"}
              </span>
              {e.sides && <span className="block text-content-muted">{e.sides}</span>}
              {e.headline && (
                <span className="block truncate text-content-faint">{e.headline}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
