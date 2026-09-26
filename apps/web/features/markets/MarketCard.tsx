"use client";
// One market in the list (the UI overhaul): how it resolves, where and when, the
// question, the chance bar with a 24 hour line, and the pool, volume and traders.
import { fromE6, MARKET_STATUS } from "@gev/domain/program";
import { OddsBar, Sparkline } from "@/components/ui/Card";
import { isYesNo, toneBg, toneText } from "@/components/trade/palette";
import { cn } from "@/lib/cn";
import { useT, type T } from "@/features/i18n/useT";
import type { MarketView } from "@/features/trade/types";
import { ModeBadge, ProposalChip } from "./ModeBadge";
import { change24h, isTradable, pricesOf, timeLeft } from "./list";
import { urgencyClass } from "./live";

const amount = (e6: bigint) =>
  fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: fromE6(e6) >= 1000 ? 0 : 2 });
const pct = (bps: number) => `${Math.round(bps / 100)}%`;

function stateLine(m: MarketView, now: number, t: T): string {
  if (m.status === MARKET_STATUS.RESOLVED)
    return t("card.resolved", { winner: m.outcomeLabels[m.winningOutcome ?? 0] ?? "" });
  if (m.status === MARKET_STATUS.VOID) return t("card.voided");
  return timeLeft(m.tradingClosesAt, now) ?? t("card.resolving");
}

export function MarketCard({
  market: m,
  now,
  selected,
  onOpen,
  viewers = 0,
}: {
  market: MarketView;
  now: number;
  selected: boolean;
  onOpen: (id: string) => void;
  /** Live viewers (spec 0019 AC-1); shown from 2. */
  viewers?: number;
}) {
  const { t } = useT();
  const prices = pricesOf(m);
  const labels = m.outcomeLabels;
  const leader = prices.reduce((best, p, i) => (p > (prices[best] ?? 0) ? i : best), 0);
  const where = [m.info?.category, m.info?.country].filter(Boolean).join(" · ");
  const spark = m.info?.spark ?? [];
  const tradable = isTradable(m, now);
  const move = Math.round(change24h(m) / 100);
  return (
    <button
      type="button"
      onClick={() => onOpen(m.marketId)}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex w-full flex-col gap-2 rounded-panel border px-3 py-2.5 text-left transition-colors ease-station",
        selected
          ? "border-primary bg-surface-raised"
          : "border-hairline bg-surface hover:border-content-faint hover:bg-surface-raised",
        !tradable && "opacity-80",
      )}
    >
      <span className="flex items-center gap-1.5">
        <ModeBadge mode={m.resolutionMode} />
        {m.info?.proposal && <ProposalChip proposal={m.info.proposal} now={now} />}
        {where && (
          <span className="truncate font-data text-[10px] uppercase tracking-[0.08em] text-content-muted">
            {where}
          </span>
        )}
        <span
          className={cn(
            "ml-auto shrink-0 font-data text-[11px] tabular-nums",
            tradable ? urgencyClass(m.tradingClosesAt, now) : "text-content-muted",
          )}
        >
          {stateLine(m, now, t)}
        </span>
      </span>
      <span className="line-clamp-2 text-[14px] font-medium leading-[19px] text-content">
        {m.title}
      </span>
      <OddsBar pricesBps={prices} classes={(i) => toneBg(labels, i)} />
      <span className="flex items-center justify-between gap-2">
        <span className="font-data text-[13px] font-semibold tabular-nums">
          {isYesNo(labels) ? (
            <>
              <span className="text-yes">Yes {pct(prices[0] ?? 0)}</span>
              <span className="text-content-faint"> · </span>
              <span className="text-no">No {pct(prices[1] ?? 0)}</span>
              {move !== 0 && (m.info?.volume24h ?? 0n) > 0n && (
                <span className={cn("ml-1.5 text-[11px]", move > 0 ? "text-yes" : "text-no")}>
                  {move > 0 ? "▲" : "▼"} {Math.abs(move)}
                </span>
              )}
            </>
          ) : (
            <span className={toneText(labels, leader)}>
              {labels[leader]} {pct(prices[leader] ?? 0)}
              <span className="font-normal text-content-faint"> · {labels.length} outcomes</span>
            </span>
          )}
        </span>
        {spark.length >= 2 && (
          <Sparkline
            values={spark}
            up={(spark.at(-1) ?? 0) >= (spark[0] ?? 0)}
            height={18}
            className="!w-[72px] shrink-0"
          />
        )}
      </span>
      <span className="flex gap-3 font-data text-[11px] tabular-nums text-content-muted">
        <span>{t("card.pool", { amount: amount(m.poolAmount + m.bonusAmount) })}</span>
        {m.info && m.info.volume24h > 0n && <span>24h {amount(m.info.volume24h)}</span>}
        {m.info && m.info.traders > 0 && (
          <span>
            {t(m.info.traders === 1 ? "card.trader" : "card.traders", { n: m.info.traders })}
          </span>
        )}
        {viewers >= 2 && (
          <span className="text-content">{t("market.watching", { n: viewers })}</span>
        )}
      </span>
    </button>
  );
}
