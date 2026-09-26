"use client";
// The layer list in the left column (spec 0016 UI direction): every layer with its
// icon in the layer's map color, its row count in view (from the layer response)
// and the ingest freshness badge (spec 0016 AC-7, from feed_jobs, never request
// timing). Keyboard operable.
import {
  AirplaneTilt,
  Anchor,
  ArrowsInLineHorizontal,
  Boat,
  ChartLineUp,
  Crosshair,
  Eye,
  Fire,
  Hurricane,
  Mountains,
  Newspaper,
  Path,
  Pipe,
  Planet,
  PlugsConnected,
  Radioactive,
  ShieldStar,
  VideoCamera,
  WarningDiamond,
  Waveform,
  Wind,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "@/lib/cn";
import type { LayerFreshness } from "@/features/map/aggregation";
import { railLayers, type LayerId } from "@/features/map/registry";

/** One glyph per layer (Phosphor, design.md: no emoji). */
const ICONS: Record<LayerId, Icon> = {
  conflict: Crosshair,
  quakes: Waveform,
  fires: Fire,
  flights: AirplaneTilt,
  ships: Boat,
  news: Newspaper,
  instability: WarningDiamond,
  cables: PlugsConnected,
  pipelines: Pipe,
  trade_routes: Path,
  chokepoints: ArrowsInLineHorizontal,
  ports: Anchor,
  bases: ShieldStar,
  nuclear: Radioactive,
  intel: Eye,
  cameras: VideoCamera,
  volcanoes: Mountains,
  storms: Hurricane,
  airquality: Wind,
  satellites: Planet,
  quotes: ChartLineUp,
};

/** "3 min ago" style age of a unix second timestamp. */
function ageLabel(secs: number | null, nowSecs: number): string {
  if (secs === null) return "no data yet";
  const age = Math.max(0, nowSecs - secs);
  if (age < 90) return "just now";
  if (age < 5_400) return `${Math.round(age / 60)} min ago`;
  return `${Math.round(age / 3_600)} h ago`;
}

const compact = (n: number) =>
  n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export function LayerRail({
  active,
  onToggle,
  freshness = {},
  counts = {},
}: {
  active: Set<LayerId>;
  onToggle: (id: LayerId) => void;
  freshness?: Partial<Record<LayerId, LayerFreshness>>;
  /** Rows in view per layer (the layer response length). */
  counts?: Partial<Record<LayerId, number>>;
}) {
  const nowSecs = Math.floor(Date.now() / 1_000);
  return (
    <section aria-label="Layers" className="flex h-full min-h-0 flex-col gap-2 p-3.5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-[16px] font-semibold text-content">Layers</h1>
        <span className="font-data text-[12px] text-content-muted">{active.size} on</span>
      </div>
      <div className="hud-scroll -mr-1.5 min-h-0 flex-1 overflow-y-auto pr-1.5">
        {railLayers().map((layer) => {
          const on = active.has(layer.id);
          const f = freshness[layer.id];
          const stale = on && f?.stale === true;
          const n = counts[layer.id];
          const title = f
            ? f.lastError
              ? `Feed failed: ${f.lastError} (last data ${ageLabel(f.lastSuccessAt, nowSecs)})`
              : `Updated ${ageLabel(f.lastSuccessAt, nowSecs)}`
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
                color={stale ? "var(--color-no)" : on ? rgb(layer.color) : undefined}
              />
              <span className="flex-1 truncate">{layer.label}</span>
              {stale ? (
                <span
                  className="rounded-control border border-no/50 px-1 font-data text-[9px] uppercase tracking-wider text-no"
                  aria-label="stale data"
                >
                  stale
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

const rgb = (c: readonly number[]) => `rgb(${c.slice(0, 3).join(",")})`;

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
