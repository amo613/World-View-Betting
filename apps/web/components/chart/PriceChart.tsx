"use client";
import { toneHex } from "@/components/trade/palette";
import type { PriceTick } from "@/features/trade/ticks";
import { sampleIndices, toPolylinePoints } from "./scale";

const WIDTH = 600;
const HEIGHT = 160;

const formatClock = (t: number) =>
  new Date(t * 1_000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** A mark on the chart at time `t`: the viewer's own trade (spec 0019 AC-5) or a
 * map event near the market (AC-12). */
export interface ChartMark {
  t: number;
  kind: "buy" | "sell" | "event";
  /** The outcome whose line the mark sits on (events sit on outcome 0). */
  outcome: number;
  label: string;
}

/** The tick index closest to time `t`. */
export function nearestTick(ticks: PriceTick[], t: number): number {
  let best = 0;
  for (let i = 1; i < ticks.length; i++) {
    const tick = ticks[i];
    const cur = ticks[best];
    if (tick && cur && Math.abs(tick.t - t) < Math.abs(cur.t - t)) best = i;
  }
  return best;
}

/** A dependency-free per-outcome probability-over-time chart (spec 0010): plain
 * SVG, no chart library, so it costs nothing to bundle. One polyline per
 * outcome, colored with the same palette as the trade ticket's odds bar; marks
 * for the viewer's trades and nearby map events. */
export function PriceChart({
  ticks,
  outcomeLabels,
  marks = [],
}: {
  ticks: PriceTick[];
  outcomeLabels: string[];
  marks?: ChartMark[];
}) {
  const last = ticks.at(-1);
  if (!last) {
    return <p className="font-data text-[12px] text-content-muted">No price history yet.</p>;
  }
  const labelIdx = sampleIndices(ticks.length, 4);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="h-40 w-full"
          preserveAspectRatio="none"
          role="img"
          aria-label="Price history"
        >
          <line
            x1={0}
            y1={HEIGHT / 2}
            x2={WIDTH}
            y2={HEIGHT / 2}
            stroke="var(--color-border)"
            strokeWidth={1}
          />
          {outcomeLabels.map((label, i) => (
            <polyline
              key={label}
              points={toPolylinePoints(
                ticks.map((t) => t.pricesBps[i] ?? 0),
                WIDTH,
                HEIGHT,
                0,
                10_000,
              )}
              fill="none"
              stroke={toneHex(outcomeLabels, i)}
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {marks
          .filter((m) => ticks.length > 0 && m.t >= (ticks[0]?.t ?? 0) - 60)
          .map((m, i) => {
            const idx = nearestTick(ticks, m.t);
            const left = ticks.length > 1 ? (idx / (ticks.length - 1)) * 100 : 0;
            const p = ticks[idx]?.pricesBps[m.outcome] ?? 5_000;
            const top = 100 - p / 100;
            if (m.kind === "event")
              return (
                <span
                  key={`e-${m.t}-${i}`}
                  title={m.label}
                  className="absolute bottom-0 top-0 w-3 -translate-x-1/2 cursor-help"
                  style={{ left: `${left}%` }}
                >
                  <span className="absolute bottom-0 left-1/2 top-1.5 border-l border-dashed border-signal/70" />
                  <span className="absolute left-1/2 top-0 h-1.5 w-1.5 -translate-x-1/2 rotate-45 bg-signal" />
                </span>
              );
            return (
              <span
                key={`t-${m.t}-${i}`}
                title={m.label}
                className={`absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-ground ${m.kind === "buy" ? "border-yes" : "border-no"}`}
                style={{ left: `${left}%`, top: `${top}%` }}
              />
            );
          })}
      </div>
      <div className="flex justify-between font-data text-[10px] text-content-faint">
        {labelIdx.map((idx) => {
          const tick = ticks[idx];
          return tick ? <span key={idx}>{formatClock(tick.t)}</span> : null;
        })}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-data text-[11px] text-content-muted">
        {outcomeLabels.map((label, i) => (
          <span key={label} className="inline-flex items-center gap-1.5">
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: toneHex(outcomeLabels, i) }}
            />
            {label} {((last.pricesBps[i] ?? 0) / 100).toFixed(1)}%
          </span>
        ))}
      </div>
    </div>
  );
}
