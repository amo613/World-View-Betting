"use client";
// The map legend (spec 0019 AC-7): the active layers with their icon, color and
// count in view, what the market pins mean, and the day and night shade.
import { CaretDown, CaretUp } from "@phosphor-icons/react";
import { useState } from "react";
import { ALERT_RGB } from "@/features/map/basemap";
import { LAYER_ICONS, layerRgb } from "@/features/map/layer-icons";
import { WINDOWS, type TimeWindow } from "@/features/map/timeline";
import { cn } from "@/lib/cn";
import { layerName } from "@/features/i18n/dict";
import { useT } from "@/features/i18n/useT";
import { LAYERS, type LayerId } from "@/features/map/registry";

const compact = (n: number) =>
  n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export function Legend({
  active,
  counts,
  dayNight,
  onDayNight,
  timeWindow = "live",
  onTimeWindow,
  onPlayback,
}: {
  active: Set<LayerId>;
  counts: Partial<Record<LayerId, number>>;
  dayNight: boolean;
  onDayNight: (on: boolean) => void;
  /** Event layers' time window and playback (spec 0019 AC-27, AC-31). */
  timeWindow?: TimeWindow;
  onTimeWindow?: (w: TimeWindow) => void;
  onPlayback?: () => void;
}) {
  const { lang, t } = useT();
  const [open, setOpen] = useState(true);
  const shown = LAYERS.filter((l) => active.has(l.id) && !l.hidden);
  return (
    // Capped below the status bar (40 px), above the corner's bottom offset and the
    // view buttons: the header stays in view to fold it, the rows scroll.
    <section
      aria-label={t("legend.title")}
      className="pointer-events-auto flex max-h-[calc(100dvh-8.5rem)] w-56 flex-col rounded-panel border border-hairline bg-surface font-data text-[11px] text-content-muted"
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full shrink-0 items-center justify-between px-3 py-1.5 uppercase tracking-[0.08em]"
      >
        {t("legend.title")} {open ? <CaretDown size={12} /> : <CaretUp size={12} />}
      </button>
      {open && (
        <div className="hud-scroll flex min-h-0 flex-col gap-1 overflow-y-auto border-t border-hairline px-3 py-2">
          {shown.map((l) => {
            const I = LAYER_ICONS[l.id];
            const n = counts[l.id];
            return (
              <span key={l.id} className="flex items-center gap-2">
                <I size={13} weight="fill" style={{ color: layerRgb(l.color) }} aria-hidden />
                <span className="flex-1 truncate text-content">{layerName(l, lang)}</span>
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
                  {t(`legend.${level}`)}
                </span>
              ))}
            </span>
          )}
          <span className="mt-1 text-content">{t("legend.pins")}</span>
          <span className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-10 rounded-full"
              style={{ background: "linear-gradient(90deg, #e5484d, #f5a623, #3fb27f)" }}
              aria-hidden
            />
            {t("legend.chance")}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-viz-1" aria-hidden />
            {t("legend.data")}
            <span className="ml-1 h-2.5 w-2.5 rounded-full border-2 border-viz-3" aria-hidden />
            {t("legend.optimistic")}
          </span>
          {onTimeWindow && (
            <span className="mt-1 flex flex-wrap items-center gap-1">
              <span className="mr-1">{t("legend.events")}</span>
              {WINDOWS.map((w) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={timeWindow === w}
                  onClick={() => onTimeWindow(w)}
                  className={cn(
                    "rounded-[2px] px-1.5 py-0.5",
                    timeWindow === w ? "bg-surface-raised text-content" : "hover:text-content",
                  )}
                >
                  {w}
                </button>
              ))}
            </span>
          )}
          {onPlayback && (
            <button
              type="button"
              onClick={onPlayback}
              className="mt-0.5 self-start text-primary hover:underline"
            >
              {t("legend.replay")}
            </button>
          )}
          <label className="mt-1 flex items-center gap-2 text-content">
            <input
              type="checkbox"
              checked={dayNight}
              onChange={(e) => onDayNight(e.target.checked)}
              className="accent-[var(--color-primary)]"
            />
            {t("legend.dayNight")}
          </label>
        </div>
      )}
    </section>
  );
}
