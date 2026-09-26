"use client";
// Top status bar over the globe (spec 0003 AC-4, spec 0016 UI direction): the UTC
// clock, the live dot, the feed freshness summary (n layers live, m stale), the
// trading session (remaining time and spend from the sessions row, AC-13) and the
// RPC budget, which reads "rpc n/a" until the engine metrics land (never a fake
// number). All values are mono; nothing here is decorative.
import { Bell } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { LiveDot } from "./states";

export interface StatusSession {
  /** Unix seconds when the session expires. */
  expiresTs: number;
  /** tUSDC spent through the session, e6. */
  spentE6: bigint;
}

export interface FreshnessSummary {
  live: number;
  stale: number;
}

/** "23h 12m" style countdown; "expired" once past. */
export function remaining(expiresTs: number, nowMs: number): string {
  const s = Math.floor(expiresTs - nowMs / 1000);
  if (s <= 0) return "expired";
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** The feed line: "12 feeds live" or "11 feeds live · 1 stale". */
export function feedsLabel(f: FreshnessSummary | null): string {
  if (!f || f.live + f.stale === 0) return "feeds warming up";
  return f.stale > 0 ? `${f.live} feeds live · ${f.stale} stale` : `${f.live} feeds live`;
}

export function StatusBar({
  connected = true,
  session = null,
  freshness = null,
  rank = null,
  inbox = null,
  right,
}: {
  connected?: boolean;
  session?: StatusSession | null;
  freshness?: FreshnessSummary | null;
  /** The viewer's all time leaderboard rank and realized P&L (spec 0019 AC-16). */
  rank?: { rank: number; realizedE6: string } | null;
  /** The inbox bell (spec 0019 AC-23): unread count and what opening it does. */
  inbox?: { unread: number; onOpen: () => void } | null;
  /** The wallet chip (the only control at the top right). */
  right?: React.ReactNode;
}) {
  const [utc, setUtc] = useState<string>("");
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    const tick = () => {
      setUtc(new Date().toISOString().slice(11, 19));
      setNowMs(Date.now());
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <header className="pointer-events-auto flex h-10 items-center justify-between border-b border-hairline bg-surface px-4 font-data text-[12px] text-content-muted">
      <div className="flex items-center gap-4">
        <span className="font-semibold uppercase tracking-[0.2em] text-content">GEV</span>
        <span aria-label="UTC clock" className="tabular-nums">
          {utc || "--:--:--"} UTC
        </span>
        <span className="hidden items-center gap-1.5 sm:flex">
          <LiveDot live={connected} />
          {connected ? "live" : "reconnecting"}
        </span>
        <span className="hidden md:inline" title="ingest freshness from feed_jobs">
          {feedsLabel(freshness)}
        </span>
      </div>
      <div className="flex items-center gap-4">
        {rank && (
          <span className="hidden tabular-nums sm:inline" title="your leaderboard rank, all time">
            #{rank.rank} ·{" "}
            <span className={BigInt(rank.realizedE6) >= 0n ? "text-yes" : "text-no"}>
              {BigInt(rank.realizedE6) >= 0n ? "+" : ""}
              {(Number(rank.realizedE6) / 1e6).toFixed(2)}
            </span>
          </span>
        )}
        {inbox && (
          <button
            type="button"
            onClick={inbox.onOpen}
            aria-label={`Alerts, ${inbox.unread} unread`}
            className="relative flex items-center text-content-muted hover:text-content"
          >
            <Bell size={16} weight={inbox.unread > 0 ? "fill" : "regular"} />
            {inbox.unread > 0 && (
              <span className="absolute -right-2 -top-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-[9px] font-semibold leading-4 text-primary-fg">
                {inbox.unread > 99 ? "99+" : inbox.unread}
              </span>
            )}
          </button>
        )}
        <span className="hidden lg:inline" title="RPC lane budget (engine metrics, slice 12)">
          rpc n/a
        </span>
        <span title="trading session" aria-live="polite" className="tabular-nums">
          {session && nowMs > 0 ? (
            <>
              <span className="text-signal">session</span> {remaining(session.expiresTs, nowMs)} ·
              spent {(Number(session.spentE6) / 1e6).toFixed(2)}
            </>
          ) : (
            "no session"
          )}
        </span>
        {right}
      </div>
    </header>
  );
}
