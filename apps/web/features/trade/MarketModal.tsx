"use client";
// The market popup (the UI overhaul, the engineer chose a large centered popup over
// a page): the question with how it resolves, the key numbers, the chance chart,
// the live trade tape, the headlines that fit, the resolution steps, and on the
// right the order ticket and the market's own chat. Esc or the backdrop closes it.
import { fromE6, MARKET_STATUS } from "@gev/domain/program";
import { Check, Copy, MapPin, X } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PriceChart, type ChartMark } from "@/components/chart/PriceChart";
import { isYesNo, toneText } from "@/components/trade/palette";
import { cn } from "@/lib/cn";
import { MarketChat } from "@/features/chat/MarketChat";
import { ModeBadge, ProposalChip } from "@/features/markets/ModeBadge";
import { pricesOf, timeLeft } from "@/features/markets/list";
import { flashClass, urgencyClass, useFlash } from "@/features/markets/live";
import { useRealtimeChannel } from "@/features/realtime/useMarketChannel";
import { ResolutionPanel } from "@/features/resolution/ResolutionPanel";
import { LiveTrades } from "./LiveTrades";
import type { FeeRates } from "./quote";
import { RelatedNews } from "./RelatedNews";
import { TradeTicket } from "./TradeTicket";
import type { ExitControls } from "./ExitOrders";
import type { MarketView, TradeIntent } from "./types";
import { WatchButton } from "@/features/alerts/WatchButton";
import { MovedBefore } from "@/features/analysis/MovedBefore";
import { useChartEvents } from "./useChartEvents";
import { useT } from "@/features/i18n/useT";
import { useMarketTicks, type TickRange } from "./useMarketTicks";

const RANGES: { id: TickRange; label: string }[] = [
  { id: "1h", label: "1H" },
  { id: "24h", label: "24H" },
  { id: "7d", label: "7D" },
  { id: "30d", label: "30D" },
];

const amount = (e6: bigint) =>
  fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: fromE6(e6) >= 1000 ? 0 : 2 });
const day = (ts: number) =>
  ts > 0
    ? new Date(ts * 1000).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "unknown";
const nowSecs = () => Math.floor(Date.now() / 1000);

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-hairline px-4 py-3 md:border-r md:px-6 md:last:border-r-0">
      <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
        {label}
      </span>
      <span className="truncate font-data text-[20px] font-semibold tabular-nums text-content">
        {children}
      </span>
    </div>
  );
}

export function MarketModal({
  market,
  fees,
  connected,
  onConnect,
  currentUserId,
  onTrade,
  onClaim,
  onDispute,
  session,
  onClose,
  onShowOnMap,
  exit = null,
  myTrades = [],
}: {
  market: MarketView;
  fees: FeeRates;
  connected: boolean;
  onConnect: () => void;
  /** The signed in viewer's Privy id (the market chat's own messages). */
  currentUserId: string | null;
  onTrade: (intent: TradeIntent) => Promise<void>;
  onClaim: (marketId: string) => void;
  onDispute: (marketId: string, reason: string) => Promise<void>;
  session: { until: number | null; fallbackReason: string | null };
  onClose: () => void;
  onShowOnMap?: (lat: number, lon: number) => void;
  /** The viewer's own trades in this market, marked on the chart (spec 0019 AC-5). */
  myTrades?: ChartMark[];
  /** Exit orders in the ticket (spec 0019 AC-32), when signed in. */
  exit?: ExitControls | null;
}) {
  const { t } = useT();
  const [range, setRange] = useState<TickRange>("24h");
  const [tradeTick, setTradeTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(nowSecs);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const { ticks, loading } = useMarketTicks(
    market.marketId,
    market.outcomeLabels,
    range,
    tradeTick,
  );
  const onLiveTrade = useCallback(() => setTradeTick((n) => n + 1), []);
  const eventMarks = useChartEvents(market.marketId, range);
  const marks = useMemo(() => [...myTrades, ...eventMarks], [myTrades, eventMarks]);
  const viewersLive = useRealtimeChannel<{ count?: number }>({
    kind: "marketViewers",
    marketId: market.marketId,
  });
  const viewers = viewersLive.latest?.count ?? 0;

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const id = setInterval(() => setNow(nowSecs()), 15_000);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearInterval(id);
    };
  }, [onClose]);

  const labels = market.outcomeLabels;
  const prices = pricesOf(market);
  const leader = prices.reduce((best, p, i) => (p > (prices[best] ?? 0) ? i : best), 0);
  const headline = isYesNo(labels) ? 0 : leader;
  const spark = market.info?.spark ?? [];
  const change = spark.length >= 2 ? Math.round(((spark.at(-1) ?? 0) - (spark[0] ?? 0)) / 100) : 0;
  const flash = useFlash(prices[headline]);
  const crumbs = [t("nav.markets"), market.info?.category, market.info?.country].filter(Boolean);
  const hasPlace = typeof market.latitude === "number" && typeof market.longitude === "number";
  const closes =
    market.status === MARKET_STATUS.RESOLVED
      ? t("market.resolved")
      : market.status === MARKET_STATUS.VOID
        ? t("market.voided")
        : (timeLeft(market.tradingClosesAt, now) ?? t("market.resolving"));

  const copyLink = () => {
    const url = `${window.location.origin}/?market=${market.marketId}`;
    void navigator.clipboard
      ?.writeText(url)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1_500);
      })
      .catch(() => {});
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-stretch justify-center bg-[rgba(6,8,12,0.74)] p-0 md:items-center md:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="market-question"
        className="flex h-full w-full max-w-[1248px] flex-col overflow-hidden border border-hairline bg-surface shadow-[0_24px_64px_rgba(0,0,0,0.6),inset_0_0_0_1px_rgba(245,166,35,0.08)] md:h-[min(860px,100%)] md:rounded-panel"
      >
        <header className="flex flex-col gap-3 border-b border-hairline px-4 pb-4 pt-4 md:px-6">
          <div className="flex items-center gap-2">
            <span className="truncate font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
              {crumbs.join(" / ")}
            </span>
            <span className="flex-1" />
            {hasPlace && onShowOnMap && (
              <button
                type="button"
                onClick={() => onShowOnMap(market.latitude as number, market.longitude as number)}
                aria-label={t("market.showOnMap")}
                className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-control border border-hairline px-2.5 text-[12px] text-content-muted hover:text-content"
              >
                <MapPin size={14} /> <span className="hidden sm:inline">{t("filter.map")}</span>
              </button>
            )}
            <WatchButton
              marketId={market.marketId}
              authenticated={connected}
              onSignIn={onConnect}
            />
            <button
              type="button"
              onClick={copyLink}
              aria-label={t("market.copyLink")}
              title={t("market.copy")}
              className="flex h-8 w-8 items-center justify-center rounded-control border border-hairline text-content-muted hover:text-content"
            >
              {copied ? <Check size={14} className="text-yes" /> : <Copy size={14} />}
            </button>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label={t("market.close")}
              className="flex h-8 w-8 items-center justify-center rounded-control border border-hairline text-content hover:bg-surface-raised"
            >
              <X size={14} />
            </button>
          </div>
          <h1
            id="market-question"
            className="text-[20px] font-semibold leading-[26px] text-content md:text-[24px] md:leading-[30px]"
          >
            {market.title}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            <ModeBadge mode={market.resolutionMode} long />
            {market.info?.proposal && <ProposalChip proposal={market.info.proposal} now={now} />}
            {market.info?.isAi && (
              <span className="rounded-[2px] border border-hairline px-1.5 py-px font-data text-[10px] text-content-muted">
                {t("market.ai")}
              </span>
            )}
            {market.info?.creator && (
              <a
                href={`/creator/${market.info.creator}`}
                className="rounded-[2px] border border-hairline px-1.5 py-px font-data text-[10px] text-content-muted hover:text-content"
              >
                {t("market.by", {
                  who: `${market.info.creator.slice(0, 4)}…${market.info.creator.slice(-4)}`,
                })}
              </a>
            )}
            {market.info?.country && (
              <span className="rounded-[2px] border border-hairline px-1.5 py-px font-data text-[10px] text-content-muted">
                {market.info.country}
              </span>
            )}
            <span className="text-[12px] text-content-faint">
              {t("market.dates", {
                opened: day(market.openedTs),
                closes: day(market.tradingClosesAt),
              })}
            </span>
          </div>
        </header>

        <div className="grid grid-cols-2 border-b border-hairline md:grid-cols-5">
          <Stat
            label={
              isYesNo(labels) ? t("market.yesChance") : (labels[headline] ?? t("market.leader"))
            }
          >
            <span
              className={cn("rounded-[2px] px-0.5", toneText(labels, headline), flashClass(flash))}
            >
              {Math.round((prices[headline] ?? 0) / 100)}%
            </span>
            {change !== 0 && (
              <span className={cn("ml-1.5 text-[12px]", change > 0 ? "text-yes" : "text-no")}>
                {change > 0 ? "▲" : "▼"} {Math.abs(change)} · 24h
              </span>
            )}
          </Stat>
          <Stat label={t("market.pool")}>
            {amount(market.poolAmount + market.bonusAmount)}
            <span className="text-[12px] font-normal text-content-muted"> tUSDC</span>
          </Stat>
          <Stat label={t("market.volume")}>{amount(market.info?.volume24h ?? 0n)}</Stat>
          <Stat label={t("market.traders")}>
            {market.info?.traders ?? 0}
            {viewers >= 2 && (
              <span className="text-[12px] font-normal text-content-muted">
                {" "}
                · {t("market.watching", { n: viewers })}
              </span>
            )}
          </Stat>
          <Stat label={t("market.closesIn")}>
            <span
              className={
                market.status === MARKET_STATUS.OPEN && market.tradingClosesAt - now < 3_600
                  ? urgencyClass(market.tradingClosesAt, now)
                  : ""
              }
            >
              {closes}
            </span>
          </Stat>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          <div className="hud-scroll flex min-w-0 flex-1 flex-col gap-3.5 p-4 md:overflow-y-auto md:py-4 md:pl-6 md:pr-3">
            <section
              aria-label={t("market.chart")}
              className="flex flex-col gap-2 rounded-panel border border-hairline bg-ground px-3.5 py-3"
            >
              <div className="flex items-center gap-3">
                <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
                  {t("market.chance")}
                </span>
                <span className="flex-1" />
                <div role="group" aria-label={t("market.range")} className="flex gap-0.5">
                  {RANGES.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={range === r.id}
                      onClick={() => setRange(r.id)}
                      className={cn(
                        "h-6 rounded-[2px] px-2 font-data text-[11px]",
                        range === r.id
                          ? "border border-hairline bg-surface-raised text-content"
                          : "text-content-faint hover:text-content",
                      )}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>
              {loading && ticks.length === 0 ? (
                <div className="h-40 animate-pulse rounded-panel bg-surface" aria-hidden />
              ) : (
                <PriceChart ticks={ticks} outcomeLabels={labels} marks={marks} />
              )}
              <MovedBefore marketId={market.marketId} />
            </section>

            <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
              <LiveTrades marketId={market.marketId} outcomeLabels={labels} onTrade={onLiveTrade} />
              <RelatedNews marketId={market.marketId} />
            </div>

            <ResolutionPanel
              market={market}
              connected={connected}
              onConnect={onConnect}
              onDispute={onDispute}
            />
          </div>

          <aside className="flex w-full shrink-0 flex-col gap-3.5 p-4 md:w-[392px] md:overflow-y-auto md:py-4 md:pl-1 md:pr-6">
            <section
              aria-label={t("market.trade")}
              className="rounded-panel border border-hairline bg-surface-raised p-3.5"
            >
              <TradeTicket
                market={market}
                fees={fees}
                connected={connected}
                onConnect={onConnect}
                onTrade={onTrade}
                onClaim={onClaim}
                session={session}
                exit={exit}
              />
            </section>
            <MarketChat
              marketId={market.marketId}
              connected={connected}
              onConnect={onConnect}
              currentUserId={currentUserId}
            />
          </aside>
        </div>
      </div>
    </div>
  );
}
