"use client";
// The map legend (spec 0019 AC-7): the active layers with their icon, color and
// count in view, what the market pins mean, and the day and night shade.
import { CaretDown, CaretUp } from "@phosphor-icons/react";
import { useState } from "react";
import { ALERT_RGB } from "@/features/map/basemap";
import { LAYER_ICONS, layerRgb } from "@/features/map/layer-icons";
import { LAYERS, type LayerId } from "@/features/map/registry";

const compact = (n: number) =>
  n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export function Legend({
  active,
  counts,
  dayNight,
  onDayNight,
}: {
  active: Set<LayerId>;
  counts: Partial<Record<LayerId, number>>;
  dayNight: boolean;
  onDayNight: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(true);
  const shown = LAYERS.filter((l) => active.has(l.id) && !l.hidden);
  return (
    <section
      aria-label="Legend"
      className="pointer-events-auto w-56 rounded-panel border border-hairline bg-surface font-data text-[11px] text-content-muted"
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-1.5 uppercase tracking-[0.08em]"
      >
        Legend {open ? <CaretDown size={12} /> : <CaretUp size={12} />}
      </button>
      {open && (
        <div className="flex flex-col gap-1 border-t border-hairline px-3 py-2">
          {shown.map((l) => {
            const I = LAYER_ICONS[l.id];
            const n = counts[l.id];
            return (
              <span key={l.id} className="flex items-center gap-2">
                <I size={13} weight="fill" style={{ color: layerRgb(l.color) }} aria-hidden />
                <span className="flex-1 truncate text-content">{l.label}</span>
                {typeof n === "number" && <span className="tabular-nums">{compact(n)}</span>}
              </span>
            );
          })}
          {active.has("disasters") && (
            <span className="flex items-center gap-2 pl-5">
              {(
                [
                  ["green", layerRgb(LAYERS.find((l) => l.id === "disasters")?.color ?? [])],
                  ["orange", ALERT_RGB.orange],
                  ["red", ALERT_RGB.red],
                ] as const
              ).map(([level, color]) => (
                <span key={level} className="flex items-center gap-1">
                  <span
                    className="h-2 w-2 rounded-[1px]"
                    style={{ background: color }}
                    aria-hidden
                  />
                  {level}
                </span>
              ))}
            </span>
          )}
          <span className="mt-1 text-content">Market pins</span>
          <span className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-10 rounded-full"
              style={{ background: "linear-gradient(90deg, #e5484d, #f5a623, #3fb27f)" }}
              aria-hidden
            />
            chance No to Yes
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-viz-1" aria-hidden />
            data
            <span className="ml-1 h-2.5 w-2.5 rounded-full border-2 border-viz-3" aria-hidden />
            optimistic, size by pool
          </span>
          <label className="mt-1 flex items-center gap-2 text-content">
            <input
              type="checkbox"
              checked={dayNight}
              onChange={(e) => onDayNight(e.target.checked)}
              className="accent-[var(--color-primary)]"
            />
            Day and night
          </label>
        </div>
      )}
    </section>
  );
}
