"use client";
// The leaderboard (spec 0019 AC-16): this week (from Monday 00:00 UTC) or all time,
// realized P&L on final, paid out markets, markets counted and the streak. A
// trader who opted in shows their name and links to their creator profile.
import { useEffect, useState } from "react";
import { fromE6 } from "@gev/domain/program";
import { cn } from "@/lib/cn";
import type { LeaderRow } from "./db";
import { backgroundFetch } from "@/features/protection/backoff";

const pnl = (e6: string) => {
  const v = fromE6(BigInt(e6));
  return `${v >= 0 ? "+" : ""}${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
};
const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;

export function LeaderboardPanel({ wallet }: { wallet: string | null }) {
  const [period, setPeriod] = useState<"week" | "all">("week");
  const [data, setData] = useState<{ rows: LeaderRow[]; me: LeaderRow | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    backgroundFetch(`/api/leaderboard?period=${period}${wallet ? `&wallet=${wallet}` : ""}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then(
        (d: { rows: LeaderRow[]; me: LeaderRow | null }) => alive && (setData(d), setError(null)),
      )
      .catch(() => alive && setError("The leaderboard is unavailable right now."));
    return () => {
      alive = false;
    };
  }, [period, wallet]);

  return (
    <div className="flex flex-col gap-3 font-sans text-[13px]">
      <div
        role="group"
        aria-label="Period"
        className="flex rounded-control border border-hairline p-0.5"
      >
        {(["week", "all"] as const).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={period === p}
            onClick={() => setPeriod(p)}
            className={cn(
              "flex-1 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-[12px]",
              period === p
                ? "bg-surface-raised text-content"
                : "text-content-muted hover:text-content",
            )}
          >
            {p === "week" ? "This week" : "All time"}
          </button>
        ))}
      </div>
      <p className="text-[12px] text-content-faint">
        Realized P&L on final markets once every payout is claimed. The week starts Monday 00:00
        UTC.
      </p>
      {data?.me && (
        <div className="flex items-center justify-between rounded-control border border-primary px-3 py-2 font-data text-[12px]">
          <span className="text-content">You · #{data.me.rank}</span>
          <span className={BigInt(data.me.realizedE6) >= 0n ? "text-yes" : "text-no"}>
            {pnl(data.me.realizedE6)} tUSDC
          </span>
        </div>
      )}
      {error && <p className="text-[12px] text-no">{error}</p>}
      {!data && !error && <p className="font-data text-[12px] text-content-faint">Loading…</p>}
      {data && data.rows.length === 0 && (
        <p className="py-4 text-center font-data text-[12px] text-content-faint">
          No final markets with payouts in this period yet.
        </p>
      )}
      {data && data.rows.length > 0 && (
        <table className="w-full font-data text-[12px] tabular-nums">
          <thead>
            <tr className="text-left text-[10px] uppercase tracking-[0.08em] text-content-faint">
              <th className="py-1 pr-2 font-normal">#</th>
              <th className="py-1 pr-2 font-normal">Trader</th>
              <th className="py-1 pr-2 text-right font-normal">P&L</th>
              <th className="py-1 pr-2 text-right font-normal">Mkts</th>
              <th className="py-1 text-right font-normal">Streak</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr
                key={r.wallet}
                className={cn(
                  "border-t border-hairline",
                  r.wallet === wallet && "bg-surface-raised",
                )}
              >
                <td className="py-1.5 pr-2 text-content-muted">{r.rank}</td>
                <td className="max-w-[120px] truncate py-1.5 pr-2 text-content">
                  {r.isPublic ? (
                    <a href={`/creator/${r.wallet}`} className="hover:text-primary hover:underline">
                      {r.name ?? short(r.wallet)}
                    </a>
                  ) : (
                    short(r.wallet)
                  )}
                </td>
                <td
                  className={cn(
                    "py-1.5 pr-2 text-right",
                    BigInt(r.realizedE6) >= 0n ? "text-yes" : "text-no",
                  )}
                >
                  {pnl(r.realizedE6)}
                </td>
                <td className="py-1.5 pr-2 text-right text-content-muted">{r.markets}</td>
                <td
                  className={cn(
                    "py-1.5 text-right",
                    r.streak > 0 ? "text-yes" : r.streak < 0 ? "text-no" : "text-content-muted",
                  )}
                >
                  {r.streak > 0 ? `W${r.streak}` : r.streak < 0 ? `L${-r.streak}` : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
