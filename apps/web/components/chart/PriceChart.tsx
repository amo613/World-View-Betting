"use client";
import { toneHex } from "@/components/trade/palette";
import type { PriceTick } from "@/features/trade/ticks";
import { sampleIndices, toPolylinePoints } from "./scale";

const WIDTH = 600;
const HEIGHT = 160;

const formatClock = (t: number) =>
  new Date(t * 1_000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** A dependency-free per-outcome probability-over-time chart (spec 0010): plain
 * SVG, no chart library, so it costs nothing to bundle. One polyline per
 * outcome, colored with the same palette as the trade ticket's odds bar. */
export function PriceChart({
  ticks,
  outcomeLabels,
}: {
  ticks: PriceTick[];
  outcomeLabels: string[];
}) {
  const last = ticks.at(-1);
  if (!last) {
    return <p className="font-data text-[12px] text-content-muted">No price history yet.</p>;
  }
  const labelIdx = sampleIndices(ticks.length, 4);

  return (
    <div className="flex flex-col gap-1.5">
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
