// Time on the map (spec 0019 AC-27 playback, AC-31 time filter), pure: which layers
// are events in time, the windows, the playback speeds, how the playhead moves, and
// the MapLibre filter that shows a time range.
import type { FilterSpecification } from "maplibre-gl";
import type { LayerId } from "./registry";

/** Layers whose points are events at a time (not moving positions or places). */
export const EVENT_LAYERS: ReadonlySet<LayerId> = new Set<LayerId>([
  "quakes",
  "conflict",
  "fires",
  "news",
  "disasters",
  "cyclones",
  "outbreaks",
  "sanctions",
  "osint",
  "gps_jam",
  "ground_stops",
]);

export type TimeWindow = "live" | "1h" | "24h" | "7d";
export const WINDOWS: TimeWindow[] = ["live", "1h", "24h", "7d"];
export const WINDOW_SECS: Record<Exclude<TimeWindow, "live">, number> = {
  "1h": 3_600,
  "24h": 86_400,
  "7d": 7 * 86_400,
};
/** Playback covers the last day. */
export const PLAYBACK_SECS = 86_400;
export const SPEEDS = [1, 10, 60, 300] as const;

/** How far back the map asks for events (seconds), or null for the live window. */
export function historySecs(window: TimeWindow, playback: boolean): number | null {
  if (playback) return Math.max(PLAYBACK_SECS, window === "7d" ? WINDOW_SECS["7d"] : 0);
  return window === "live" ? null : WINDOW_SECS[window];
}

/** The event points shown between `from` and `to` (unix seconds), or no filter. */
export function timeFilter(from: number | null, to: number | null): FilterSpecification {
  const base: FilterSpecification = ["!=", ["get", "_bin"], 1];
  const parts: FilterSpecification[] = [base];
  if (from !== null) parts.push([">=", ["to-number", ["get", "_observedAt"]], from]);
  if (to !== null) parts.push(["<=", ["to-number", ["get", "_observedAt"]], to]);
  return parts.length === 1 ? base : (["all", ...parts] as FilterSpecification);
}

/** The playhead after `elapsedMs` of real time at `speed`, held at the end. */
export function advance(
  playhead: number,
  elapsedMs: number,
  speed: number,
  end: number,
): { playhead: number; done: boolean } {
  const next = playhead + (elapsedMs / 1000) * speed;
  return next >= end ? { playhead: end, done: true } : { playhead: next, done: false };
}

/** The chance (bps) at `t` from ticks in time order: the last one at or before it. */
export function chanceAt(ticks: { t: number; pricesBps: number[] }[], t: number): number | null {
  let out: number | null = null;
  for (const k of ticks) {
    if (k.t > t) break;
    out = k.pricesBps[0] ?? null;
  }
  return out;
}
