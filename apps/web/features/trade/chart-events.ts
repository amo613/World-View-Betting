// Map events on a market's chart (spec 0019 AC-12): quakes, conflict, disaster
// alerts and related headlines near the market during the chart window, picked by
// weight and labeled short, so a jump in the chance sits next to its likely cause.
// Pure, no I/O; the route (/api/markets/[id]/events) reads the rows.

export type EventLayer = "quakes" | "conflict" | "disasters";

export interface EventRow {
  layer: EventLayer;
  name: string;
  /** Unix seconds. */
  at: number;
  latitude: number;
  longitude: number;
  props: Record<string, unknown>;
}

export interface ChartEvent {
  t: number;
  layer: EventLayer | "news";
  label: string;
}

/** How far from the market each layer counts (km). */
export const EVENT_RADIUS_KM: Record<EventLayer, number> = {
  quakes: 500,
  conflict: 150,
  disasters: 300,
};

/** At most this many marks per layer, and in all. */
const PER_LAYER = 8;
export const MAX_EVENTS = 24;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Great circle distance in km. */
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * r) / 2) ** 2 +
    Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A row's weight (higher shows first) and label, or null when it is too minor
 * to mark: quakes from M4, UCDP events with deaths, GDELT material conflict with
 * 5+ articles, every disaster alert. */
export function weigh(r: EventRow): { weight: number; label: string } | null {
  const p = r.props;
  switch (r.layer) {
    case "quakes": {
      const mag = num(p.mag);
      if (mag === null || mag < 4) return null;
      return { weight: mag * 10, label: `M${mag.toFixed(1)} quake` };
    }
    case "conflict": {
      const deaths = num(p.deaths_best) ?? num(p.deaths);
      if (deaths !== null && deaths > 0)
        return {
          weight: 50 + Math.min(deaths, 500) / 10,
          label: `${deaths} killed${str(p.dyad) ? `: ${short(str(p.dyad)!, 28)}` : ""}`,
        };
      const articles = num(p.articles) ?? 0;
      if (p.event_type !== "Material conflict" || articles < 5) return null;
      return {
        weight: articles,
        label: `Conflict${str(p.actors) ? `: ${short(str(p.actors)!, 28)}` : ""}`,
      };
    }
    case "disasters": {
      const alert = str(p.alert) ?? "green";
      const w = alert === "red" ? 90 : alert === "orange" ? 70 : 30;
      return { weight: w, label: `${alert.toUpperCase()} ${str(p.event) ?? "alert"}` };
    }
  }
}

/** The marks for a chart window [from, to]: rows within their layer's radius of
 * the market, the heaviest per layer, plus the related headlines, in time order. */
export function pickChartEvents(
  rows: EventRow[],
  at: { latitude: number; longitude: number } | null,
  headlines: { at: number; headline: string }[],
  from: number,
  to: number,
): ChartEvent[] {
  const inWindow = (t: number) => t >= from && t <= to;
  const picked: ChartEvent[] = [];
  for (const layer of Object.keys(EVENT_RADIUS_KM) as EventLayer[]) {
    const scored = rows
      .filter(
        (r) =>
          r.layer === layer &&
          inWindow(r.at) &&
          at !== null &&
          distanceKm(at.latitude, at.longitude, r.latitude, r.longitude) <= EVENT_RADIUS_KM[layer],
      )
      .flatMap((r) => {
        const w = weigh(r);
        return w ? [{ ...w, t: r.at }] : [];
      })
      .sort((a, b) => b.weight - a.weight)
      .slice(0, PER_LAYER);
    picked.push(...scored.map((s) => ({ t: s.t, layer, label: s.label })));
  }
  for (const h of headlines.filter((h) => inWindow(h.at)).slice(0, 6))
    picked.push({ t: h.at, layer: "news", label: short(h.headline, 60) });
  return picked.sort((a, b) => a.t - b.t).slice(-MAX_EVENTS);
}
