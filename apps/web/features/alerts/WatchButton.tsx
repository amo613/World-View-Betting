"use client";
// Star a market and set its alerts (spec 0019 AC-23): a chance line above and
// below, closing within the hour, and the result. Signed out, the star signs in.
import { Bell, Star } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { authedFetch } from "@/features/account/useAuth";
import { cn } from "@/lib/cn";

interface Settings {
  above: string;
  below: string;
  notifyClose: boolean;
  notifyResolved: boolean;
}

export function WatchButton({
  marketId,
  authenticated,
  onSignIn,
}: {
  marketId: string;
  authenticated: boolean;
  onSignIn: () => void;
}) {
  const [watching, setWatching] = useState(false);
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<Settings>({
    above: "",
    below: "",
    notifyClose: true,
    notifyResolved: true,
  });
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!authenticated) return;
    let alive = true;
    authedFetch("/api/watchlist")
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then(
        (d: {
          items: {
            marketId: string;
            aboveBps: number | null;
            belowBps: number | null;
            notifyClose: boolean;
            notifyResolved: boolean;
          }[];
        }) => {
          const w = d.items.find((i) => i.marketId === marketId);
          if (!alive) return;
          setWatching(!!w);
          if (w)
            setS({
              above: w.aboveBps === null ? "" : String(w.aboveBps / 100),
              below: w.belowBps === null ? "" : String(w.belowBps / 100),
              notifyClose: w.notifyClose,
              notifyResolved: w.notifyResolved,
            });
        },
      )
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [authenticated, marketId]);

  const save = async (on: boolean, next = s) => {
    setNote(null);
    const res = await authedFetch("/api/watchlist", {
      marketId,
      on,
      chanceAbove: next.above === "" ? null : Number(next.above),
      chanceBelow: next.below === "" ? null : Number(next.below),
      notifyClose: next.notifyClose,
      notifyResolved: next.notifyResolved,
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) return setNote(j.error ?? `Not saved (${res.status})`);
    setWatching(on);
    setNote(on ? "Alerts saved." : null);
  };

  const field =
    "w-16 rounded-control border border-hairline bg-ground px-2 py-1 font-data text-[12px] text-content outline-none focus:border-primary";
  return (
    <div className="relative flex items-center gap-1">
      <button
        type="button"
        aria-pressed={watching}
        title={watching ? "Stop watching" : "Watch this market"}
        onClick={() => (authenticated ? void save(!watching) : onSignIn())}
        className={cn(
          "rounded-control border p-1.5 transition-colors",
          watching
            ? "border-primary text-primary"
            : "border-hairline text-content-muted hover:text-content",
        )}
      >
        <Star size={14} weight={watching ? "fill" : "regular"} />
      </button>
      {watching && (
        <button
          type="button"
          title="Alert settings"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="rounded-control border border-hairline p-1.5 text-content-muted hover:text-content"
        >
          <Bell size={14} />
        </button>
      )}
      {open && watching && (
        <div className="absolute right-0 top-9 z-10 flex w-64 flex-col gap-2 rounded-panel border border-hairline bg-surface p-3 text-[12px] shadow-xl">
          <span className="font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
            Alert me when
          </span>
          <label className="flex items-center justify-between gap-2 text-content-muted">
            the chance rises to (%)
            <input
              className={field}
              inputMode="numeric"
              value={s.above}
              onChange={(e) => setS({ ...s, above: e.target.value })}
              placeholder="60"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-content-muted">
            the chance falls to (%)
            <input
              className={field}
              inputMode="numeric"
              value={s.below}
              onChange={(e) => setS({ ...s, below: e.target.value })}
              placeholder="30"
            />
          </label>
          <label className="flex items-center gap-2 text-content-muted">
            <input
              type="checkbox"
              checked={s.notifyClose}
              onChange={(e) => setS({ ...s, notifyClose: e.target.checked })}
            />
            it closes within the hour
          </label>
          <label className="flex items-center gap-2 text-content-muted">
            <input
              type="checkbox"
              checked={s.notifyResolved}
              onChange={(e) => setS({ ...s, notifyResolved: e.target.checked })}
            />
            it resolves
          </label>
          <button
            type="button"
            onClick={() => void save(true)}
            className="rounded-control bg-primary px-3 py-1.5 font-semibold text-primary-fg hover:brightness-110"
          >
            Save alerts
          </button>
          {note && <span className="text-content-muted">{note}</span>}
        </div>
      )}
    </div>
  );
}
