"use client";
// The market's trade tape (the market popup): the latest 30 trades from the rows,
// fetched again on every trade the engine announces on `market:{id}:trades`.
import { fromE6 } from "@gev/domain/program";
import { useEffect, useState } from "react";
import { toneText } from "@/components/trade/palette";
import { cn } from "@/lib/cn";
import { useRealtimeChannel } from "@/features/realtime/useMarketChannel";
import { tradeFromDto, type TradeItem, type TradeItemDto } from "./activity";
import { backgroundFetch } from "@/features/protection/backoff";

const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-3)}`;
const amount = (e6: bigint) => fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: 2 });
function age(ts: number, now: number): string {
  const s = Math.max(0, now - ts);
  if (s < 60) return `${s}s`;
  if (s < 3_600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

export function LiveTrades({
  marketId,
  outcomeLabels,
  onTrade,
}: {
  marketId: string;
  outcomeLabels: string[];
  /** Called on each announced trade (the chart refetches its line). */
  onTrade?: () => void;
}) {
  const [trades, setTrades] = useState<TradeItem[] | null>(null);
  const live = useRealtimeChannel<unknown>({ kind: "marketTrades", marketId });
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let ok = true;
    backgroundFetch(`/api/markets/${marketId}/trades`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ trades: TradeItemDto[] }>) : { trades: [] }))
      .then((j) => ok && setTrades(j.trades.map(tradeFromDto)))
      .catch(() => ok && setTrades([]));
    setNow(Math.floor(Date.now() / 1000));
    return () => {
      ok = false;
    };
  }, [marketId, live.version]);
  useEffect(() => {
    if (live.version > 0) onTrade?.();
  }, [live.version, onTrade]);

  return (
    <section
      aria-label="Live trades"
      className="flex min-h-0 flex-col rounded-panel border border-hairline bg-ground"
    >
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
          Live trades
        </span>
        <span className="h-1.5 w-1.5 rounded-full bg-yes" aria-hidden />
        <span className="ml-auto font-data text-[11px] text-content-faint">
          {trades ? `${trades.length} latest` : ""}
        </span>
      </div>
      {trades === null ? (
        <p className="px-3 py-4 font-data text-[12px] text-content-faint">Loading trades…</p>
      ) : trades.length === 0 ? (
        <p className="px-3 py-4 font-data text-[12px] text-content-faint">
          No trades yet. The first trade sets the price.
        </p>
      ) : (
        <div className="hud-scroll max-h-56 overflow-y-auto">
          <table className="w-full border-collapse font-data text-[12px] tabular-nums">
            <tbody>
              {trades.map((t) => (
                <tr key={t.txSig} className="border-b border-surface-raised last:border-0">
                  <td className="px-3 py-1.5 text-content-muted">
                    <a
                      href={`https://solscan.io/tx/${t.txSig}?cluster=devnet`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-content"
                    >
                      {short(t.wallet)}
                    </a>
                  </td>
                  <td
                    className={cn(
                      "px-1 py-1.5 font-semibold uppercase",
                      t.side === "sell" ? "text-content-muted" : toneText(outcomeLabels, t.outcome),
                    )}
                  >
                    {t.side} {outcomeLabels[t.outcome] ?? `#${t.outcome + 1}`}
                  </td>
                  <td className="px-1 py-1.5 text-right text-content">{amount(t.amount)}</td>
                  <td className="px-1 py-1.5 text-right text-content-muted">
                    {t.chanceAfterBps === null ? "" : `→ ${Math.round(t.chanceAfterBps / 100)}%`}
                  </td>
                  <td className="px-3 py-1.5 text-right text-[11px] text-content-faint">
                    {age(t.at, now)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
