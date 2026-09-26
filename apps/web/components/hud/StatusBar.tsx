"use client";
// Top status bar over the globe (spec 0003 AC-4, spec 0016 UI direction): the UTC
// clock, the live dot, the feed freshness summary (n layers live, m stale), the
// trading session (remaining time and spend from the sessions row, AC-13) and the
// RPC budget, which reads "rpc n/a" until the engine metrics land (never a fake
// number). All values are mono; nothing here is decorative.
import { Bell, MagnifyingGlass } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { LANGS } from "@/features/i18n/dict";
import { useT, type T } from "@/features/i18n/useT";
import { cn } from "@/lib/cn";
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
export function remaining(expiresTs: number, nowMs: number, expired = "expired"): string {
  const s = Math.floor(expiresTs - nowMs / 1000);
  if (s <= 0) return expired;
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

/** The feed line: "12 feeds live" or "11 feeds live · 1 stale". */
export function feedsLabel(f: FreshnessSummary | null, t: T): string {
  if (!f || f.live + f.stale === 0) return t("status.feedsWarming");
  return f.stale > 0 ? t("status.feedsStale", { ...f }) : t("status.feedsLive", { ...f });
}

export function StatusBar({
  connected = true,
  session = null,
  freshness = null,
  rank = null,
  inbox = null,
  onPalette,
  right,
}: {
  connected?: boolean;
  session?: StatusSession | null;
  freshness?: FreshnessSummary | null;
  /** The viewer's all time leaderboard rank and realized P&L (spec 0019 AC-16). */
  rank?: { rank: number; realizedE6: string } | null;
  /** The inbox bell (spec 0019 AC-23): unread count and what opening it does. */
  inbox?: { unread: number; onOpen: () => void } | null;
  /** Opens the command palette (spec 0019 AC-31). */
  onPalette?: () => void;
  /** The wallet chip (the only control at the top right). */
  right?: React.ReactNode;
}) {
  const { lang, t, setLang } = useT();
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
        <span aria-label={t("status.clock")} className="tabular-nums">
          {utc || "--:--:--"} UTC
        </span>
        <span className="hidden items-center gap-1.5 sm:flex">
          <LiveDot live={connected} />
          {connected ? t("status.live") : t("status.reconnecting")}
        </span>
        <span className="hidden md:inline" title={t("status.freshness")}>
          {feedsLabel(freshness, t)}
        </span>
        {onPalette && (
          <button
            type="button"
            onClick={onPalette}
            title={t("status.palette")}
            aria-label={t("status.palette")}
            className="flex items-center gap-1.5 rounded-control border border-hairline px-2 py-0.5 text-content-muted hover:text-content"
          >
            <MagnifyingGlass size={13} aria-hidden />
            <kbd className="hidden text-[10px] sm:inline">⌘K</kbd>
          </button>
        )}
      </div>
      <div className="flex items-center gap-4">
        {rank && (
          <span className="hidden tabular-nums sm:inline" title={t("status.rank")}>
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
            aria-label={t("status.alerts", { n: inbox.unread })}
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
        <span className="hidden lg:inline" title={t("status.rpc")}>
          rpc n/a
        </span>
        <span title={t("status.sessionTitle")} aria-live="polite" className="tabular-nums">
          {session && nowMs > 0 ? (
            <>
              <span className="text-signal">{t("status.session")}</span>{" "}
              {remaining(session.expiresTs, nowMs, t("status.expired"))} · {t("status.spent")}{" "}
              {(Number(session.spentE6) / 1e6).toFixed(2)}
            </>
          ) : (
            t("status.noSession")
          )}
        </span>
        <span role="group" aria-label={t("status.language")} className="flex">
          {LANGS.map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={lang === l}
              onClick={() => setLang(l)}
              className={cn(
                "px-1 uppercase",
                lang === l ? "text-content" : "text-content-faint hover:text-content",
              )}
            >
              {l}
            </button>
          ))}
        </span>
        {right}
      </div>
    </header>
  );
}
