"use client";
import { fromE6, MARKET_STATUS } from "@gev/domain/program";
import { useMemo } from "react";
import { Button } from "@/components/ui/Button";
import { Card, StatTiles } from "@/components/ui/Card";
import type { FeeRates } from "@/features/trade/quote";
import { summarize, withValue } from "./calc";
import type { PortfolioView } from "./types";

// A real, empty portfolio — the honest default until /api/portfolio reads this
// wallet's on-chain positions. No sample data ever renders to a user.
const EMPTY_PORTFOLIO: PortfolioView = { positions: [], trades: [], settlements: [] };

const usd = (e6: bigint) =>
  `$${fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const pnlClass = (v: bigint) => (v >= 0n ? "text-yes" : "text-no");
const signed = (v: bigint) => `${v >= 0n ? "+" : "-"}${usd(v < 0n ? -v : v)}`;
const isFinalized = (status: number) =>
  status === MARKET_STATUS.RESOLVED || status === MARKET_STATUS.VOID;

const STATUS_LABEL: Record<number, string> = {
  [MARKET_STATUS.OPEN]: "Open",
  [MARKET_STATUS.SUSPENDED]: "Suspended",
  [MARKET_STATUS.CLOSED]: "Closed",
  [MARKET_STATUS.RESOLVED]: "Resolved",
  [MARKET_STATUS.VOID]: "Void",
};

/** This wallet's positions across every market, its LP position, and read-time
 * P&L (spec 0010 AC-10, AC-11; LP value spec 0011). Self-contained: it defaults
 * to sample data, so the parent can drop it in with no wiring, and pass a real
 * `portfolio` (from /api/portfolio) once it is live. */
export function PortfolioPanel({
  portfolio = EMPTY_PORTFOLIO,
  fees,
  onClaim,
  wallet = null,
}: {
  portfolio?: PortfolioView;
  /** The viewer's wallet, for the share link of a win (spec 0019 AC-17). */
  wallet?: string | null;
  /** The Config fee rates: a live position is worth its sale value after the fee. */
  fees: FeeRates;
  onClaim?: (marketId: string) => void;
}) {
  const summary = useMemo(() => summarize(portfolio, fees), [portfolio, fees]);
  const rows = useMemo(() => withValue(portfolio.positions, fees), [portfolio.positions, fees]);
  const history = useMemo(
    () => [...portfolio.trades].sort((a, b) => b.timestamp - a.timestamp),
    [portfolio.trades],
  );

  const claimAll = () => {
    if (!onClaim) return;
    const ids = new Set(rows.filter((r) => isFinalized(r.status)).map((r) => r.marketId));
    for (const id of ids) onClaim(id);
  };

  return (
    <div className="flex flex-col gap-3 font-data text-[13px]">
      <StatTiles cols={2}>
        <Card label="Portfolio value" value={usd(summary.totalValue)} />
        <Card
          label="Unrealized P&L"
          value={signed(summary.totalUnrealizedPnl)}
          tone={summary.totalUnrealizedPnl >= 0n ? "yes" : "no"}
        />
        <Card
          label="Realized P&L"
          value={signed(summary.totalRealizedPnl)}
          tone={summary.totalRealizedPnl >= 0n ? "yes" : "no"}
        />
        <Card label="Win rate" value={`${Math.round(summary.winRate * 100)}%`} />
      </StatTiles>

      {summary.totalClaimable > 0n && (
        <div className="flex items-center justify-between rounded-control border border-primary/40 bg-surface-raised p-2">
          <span className="text-content">Unclaimed: {usd(summary.totalClaimable)}</span>
          {onClaim && (
            <Button variant="primary" onClick={claimAll}>
              Claim all
            </Button>
          )}
        </div>
      )}

      <section className="flex flex-col gap-2">
        <h3 className="text-[12px] uppercase tracking-wider text-content-muted">Positions</h3>
        {rows.length === 0 && <p className="text-content-muted">No open positions yet.</p>}
        {rows.map((r) => (
          <div
            key={`${r.marketId}:${r.outcome}`}
            className="flex flex-col gap-1 rounded-control border border-hairline bg-ground p-2"
          >
            <div className="flex items-center justify-between">
              <span className="text-content">{r.marketTitle}</span>
              <span className="text-content-faint">{STATUS_LABEL[r.status] ?? "Unknown"}</span>
            </div>
            <div className="flex items-center justify-between text-content-muted">
              <span>
                {r.outcomeLabel} · {fromE6(r.shares)} shares
              </span>
              <span className="text-content">{usd(r.value)}</span>
              <span className={pnlClass(r.unrealizedPnl)}>{signed(r.unrealizedPnl)}</span>
            </div>
            {r.status === 0 && (
              <div className="text-[11px] text-content-faint">
                pays {usd(r.payoutIfWins)} if it wins and ended now
              </div>
            )}
            {wallet && r.status === MARKET_STATUS.RESOLVED && r.winningOutcome === r.outcome && (
              <a
                href={`/share/${r.marketId}/${wallet}`}
                target="_blank"
                rel="noreferrer"
                className="self-start text-[11px] text-primary hover:underline"
              >
                Share this win
              </a>
            )}
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="text-[12px] uppercase tracking-wider text-content-muted">History</h3>
        {history.length === 0 && <p className="text-content-muted">No trades yet.</p>}
        {history.map((t, i) => (
          <div
            key={`${t.marketId}:${t.timestamp}:${i}`}
            className="flex items-center justify-between text-content-muted"
          >
            <span className={t.kind === "buy" ? "text-yes" : "text-no"}>
              {t.kind === "buy" ? "Buy" : "Sell"}
            </span>
            <span className="text-content">
              {t.marketTitle} · {t.outcomeLabel}
            </span>
            <span>{pct(t.priceBps)}</span>
            <span className="text-content">{usd(t.amount)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
