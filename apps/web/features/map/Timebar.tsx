"use client";
// Playback (spec 0019 AC-27): the last 24 hours of the event layers replayed at 1
// to 300 times speed, with the open market's chance at the playhead.
import { Pause, Play, X } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { fetchMarketTicks } from "@/features/trade/useMarketTicks";
import { PLAYBACK_SECS, SPEEDS, advance, chanceAt } from "./timeline";

export function Timebar({
  playhead,
  onPlayhead,
  onClose,
  marketId,
  marketTitle,
}: {
  playhead: number;
  onPlayhead: (t: number) => void;
  onClose: () => void;
  marketId: string | null;
  marketTitle: string | null;
}) {
  const [end] = useState(() => Math.floor(Date.now() / 1000));
  const start = end - PLAYBACK_SECS;
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(60);
  const [ticks, setTicks] = useState<{ t: number; pricesBps: number[] }[]>([]);
  const head = useRef(playhead);
  head.current = playhead;

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const r = advance(head.current, now - last, speed, end);
      last = now;
      onPlayhead(r.playhead);
      if (r.done) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, end, onPlayhead]);

  useEffect(() => {
    if (!marketId) return setTicks([]);
    fetchMarketTicks(marketId, 400, "24h")
      .then((r) => setTicks(r.ticks.map((k) => ({ t: k.t, pricesBps: k.pricesBps }))))
      .catch(() => setTicks([]));
  }, [marketId]);

  const chance = marketId ? chanceAt(ticks, playhead) : null;
  const when = new Date(playhead * 1000).toUTCString().slice(5, 22);
  return (
    <div className="pointer-events-auto flex w-[min(720px,94vw)] flex-col gap-1.5 rounded-panel border border-hairline bg-surface px-3 py-2 font-data text-[11px] text-content-muted shadow-xl">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={playing ? "Pause" : "Play"}
          onClick={() => {
            if (!playing && playhead >= end) onPlayhead(start);
            setPlaying((p) => !p);
          }}
          className="rounded-control border border-hairline p-1 text-content hover:bg-surface-raised"
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
        <span className="tabular-nums text-content">{when} UTC</span>
        <span className="flex-1" />
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={speed === s}
            onClick={() => setSpeed(s)}
            className={cn(
              "rounded-[2px] px-1.5 py-0.5",
              speed === s ? "bg-surface-raised text-content" : "hover:text-content",
            )}
          >
            {s}×
          </button>
        ))}
        <button
          type="button"
          aria-label="Back to live"
          onClick={onClose}
          className="rounded-control p-1 hover:bg-surface-raised hover:text-content"
        >
          <X size={14} />
        </button>
      </div>
      <input
        type="range"
        min={start}
        max={end}
        step={60}
        value={Math.round(playhead)}
        onChange={(e) => onPlayhead(Number(e.target.value))}
        aria-label="Playback time"
        className="w-full accent-[var(--color-primary)]"
      />
      {marketId && (
        <span className="truncate">
          {marketTitle ?? `Market ${marketId}`}:{" "}
          <span className="tabular-nums text-content">
            {chance === null ? "no trade yet" : `${Math.round(chance / 100)} % then`}
          </span>
        </span>
      )}
    </div>
  );
}
