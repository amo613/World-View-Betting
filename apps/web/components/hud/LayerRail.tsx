"use client";
// The layer list in the left column (spec 0016 UI direction): every layer with its
// icon in the layer's map color, its row count in view (from the layer response)
// and the ingest freshness badge (spec 0016 AC-7, from feed_jobs, never request
// timing). Keyboard operable.
import type { Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/cn";
import type { LayerFreshness } from "@/features/map/aggregation";
import { LAYER_ICONS as ICONS, PRESETS, layerRgb } from "@/features/map/layer-icons";
import { railLayers, type LayerId } from "@/features/map/registry";
import { layerName, type Key } from "@/features/i18n/dict";
import { useT, type T } from "@/features/i18n/useT";

/** "3 min ago" style age of a unix second timestamp. */
function ageLabel(secs: number | null, nowSecs: number, t: T): string {
  if (secs === null) return t("age.none");
  const age = Math.max(0, nowSecs - secs);
  if (age < 90) return t("age.now");
  if (age < 5_400) return t("age.min", { n: Math.round(age / 60) });
  return t("age.h", { n: Math.round(age / 3_600) });
}

const compact = (n: number) =>
  n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export function LayerRail({
  active,
  onToggle,
  onPreset,
  freshness = {},
  counts = {},
}: {
  active: Set<LayerId>;
  onToggle: (id: LayerId) => void;
  /** Replace the active layers with a preset (spec 0019 AC-7). */
  onPreset: (layers: LayerId[]) => void;
  freshness?: Partial<Record<LayerId, LayerFreshness>>;
  /** Rows in view per layer (the layer response length). */
  counts?: Partial<Record<LayerId, number>>;
}) {
  const { lang, t } = useT();
  const nowSecs = Math.floor(Date.now() / 1_000);
  return (
    <section aria-label={t("nav.layers")} className="flex h-full min-h-0 flex-col gap-2 p-3.5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-[16px] font-semibold text-content">{t("nav.layers")}</h1>
        <span className="font-data text-[12px] text-content-muted">
          {t("layers.on", { n: active.size })}
        </span>
      </div>
      <div role="group" aria-label={t("layers.presets")} className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            onClick={() => onPreset(p.layers)}
            className="h-7 rounded-control border border-hairline px-2.5 text-[12px] text-content-muted transition-colors ease-station hover:bg-surface-raised hover:text-content"
          >
            {t(`preset.${p.label}` as Key)}
          </button>
        ))}
      </div>
      <div className="hud-scroll -mr-1.5 min-h-0 flex-1 overflow-y-auto pr-1.5">
        {railLayers().map((layer) => {
          const on = active.has(layer.id);
          const f = freshness[layer.id];
          const stale = on && f?.stale === true;
          const n = counts[layer.id];
          const title = f
            ? f.lastError
              ? t("layers.failed", {
                  error: f.lastError,
                  age: ageLabel(f.lastSuccessAt, nowSecs, t),
                })
              : t("layers.updated", { age: ageLabel(f.lastSuccessAt, nowSecs, t) })
            : layer.source.attribution;
          return (
            <button
              key={layer.id}
              type="button"
              onClick={() => onToggle(layer.id)}
              aria-pressed={on}
              title={title}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-left text-[13px] transition-colors ease-station",
                on
                  ? "text-content"
                  : "text-content-muted hover:bg-surface-raised hover:text-content",
              )}
            >
              <Glyph
                icon={ICONS[layer.id]}
                color={stale ? "var(--color-no)" : on ? layerRgb(layer.color) : undefined}
              />
              <span className="flex-1 truncate">{layerName(layer, lang)}</span>
              {stale ? (
                <span
                  className="rounded-control border border-no/50 px-1 font-data text-[9px] uppercase tracking-wider text-no"
                  aria-label={t("layers.staleLabel")}
                >
                  {t("layers.stale")}
                </span>
              ) : (
                on &&
                typeof n === "number" && (
                  <span className="font-data text-[11px] tabular-nums text-content-faint">
                    {compact(n)}
                  </span>
                )
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** The layer's icon: its map color when on, faint when off. */
function Glyph({ icon: I, color }: { icon: Icon; color?: string }) {
  return (
    <I
      size={16}
      weight={color ? "fill" : "regular"}
      aria-hidden
      className={cn("shrink-0", !color && "text-content-faint")}
      style={color ? { color } : undefined}
    />
  );
}
