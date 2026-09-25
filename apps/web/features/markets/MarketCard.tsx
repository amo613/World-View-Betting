"use client";
// One market in the list (the UI overhaul): how it resolves, where and when, the
// question, the chance bar with a 24 hour line, and the pool, volume and traders.
import { fromE6, MARKET_STATUS } from "@gev/domain/program";
import { OddsBar, Sparkline } from "@/components/ui/Card";
import { isYesNo, toneBg, toneText } from "@/components/trade/palette";
import { cn } from "@/lib/cn";
import type { MarketView } from "@/features/trade/types";
import { ModeBadge, ProposalChip } from "./ModeBadge";
import { isTradable, pricesOf, timeLeft } from "./list";

const amount = (e6: bigint) =>
  fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: fromE6(e6) >= 1000 ? 0 : 2 });
const pct = (bps: number) => `${Math.round(bps / 100)}%`;

function stateLine(m: MarketView, now: number): string {
  if (m.status === MARKET_STATUS.RESOLVED)
    return `resolved · ${m.outcomeLabels[m.winningOutcome ?? 0] ?? ""}`;
  if (m.status === MARKET_STATUS.VOID) return "voided · refund";
  return timeLeft(m.tradingClosesAt, now) ?? "resolving";
}

export function MarketCard({
  market: m,
  now,
  selected,
  onOpen,
}: {
  market: MarketView;
  now: number;
  selected: boolean;
  onOpen: (id: string) => void;
}) {
  const prices = pricesOf(m);
  const labels = m.outcomeLabels;
  const leader = prices.reduce((best, p, i) => (p > (prices[best] ?? 0) ? i : best), 0);
  const where = [m.info?.category, m.info?.country].filter(Boolean).join(" · ");
  const spark = m.info?.spark ?? [];
  const tradable = isTradable(m, now);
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
        <span className="ml-auto shrink-0 font-data text-[11px] tabular-nums text-content-muted">
          {stateLine(m, now)}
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
        <span>pool {amount(m.poolAmount + m.bonusAmount)}</span>
        {m.info && m.info.volume24h > 0n && <span>24h {amount(m.info.volume24h)}</span>}
        {m.info && m.info.traders > 0 && (
          <span>
            {m.info.traders} trader{m.info.traders === 1 ? "" : "s"}
          </span>
        )}
      </span>
    </button>
  );
}
