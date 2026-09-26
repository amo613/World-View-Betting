// The country brief (spec 0016 click model child, AC-14): the `country_briefs.brief`
// row shape the engine writes, plus the pure presentation rules the panel needs
// (section freshness from each section's own observed_at, the brief's build age,
// and the "no data yet" rule), unit tested without React.

export interface BriefInstability {
  score: number | null;
  trend: "rising" | "falling" | "steady" | null;
  sub: {
    unrest: number | null;
    conflict: number | null;
    security: number | null;
    information: number | null;
  };
  observed_at: string | null;
  /** cii-v4 (spec 0019 AC-20): the named band, the US travel advisory level and the
   * change against about a day ago. Absent in a brief built before v4. */
  band?: "Low" | "Guarded" | "Elevated" | "High" | "Severe" | null;
  advisory_level?: number | null;
  change_24h?: number | null;
}

/** "Level 4: do not travel" for a US travel advisory level. */
export function advisoryLabel(level: number | null | undefined): string | null {
  switch (level) {
    case 4:
      return "US advisory level 4: do not travel";
    case 3:
      return "US advisory level 3: reconsider travel";
    case 2:
      return "US advisory level 2: increased caution";
    case 1:
      return "US advisory level 1: normal precautions";
    default:
      return null;
  }
}

/** "+19 in 24 h" (null without a day ago). */
export function changeLabel(change: number | null | undefined): string | null {
  if (change === null || change === undefined) return null;
  return `${change > 0 ? "+" : ""}${change} in 24 h`;
}
export interface BriefScore {
  factor: string;
  value: number | null;
}
export interface BriefEconomy {
  population: number | null;
  gdp_md: number | null;
  income_group: string | null;
  economy: string | null;
  continent: string | null;
  subregion: string | null;
  observed_at: string | null;
}
/** UCDP's verified conflict figures of the last 90 days (spec 0017 AC-30). */
export interface BriefUcdp {
  events_90d: number;
  deaths_90d: number;
  by_type: Record<"state_based" | "non_state" | "one_sided", { events: number; deaths: number }>;
  deaths_prev_90d: number;
  change_pct: number | null;
  trend: "rising" | "falling" | "steady" | "new";
  top_conflicts: { name: string; deaths: number }[];
  latest: {
    date: string | null;
    place: string | null;
    deaths: number;
    sides: string | null;
    headline: string | null;
  }[];
  observed_at: string | null;
}
export interface BriefSecurity {
  conflict_events_7d: number;
  conflict_events_24h: number;
  bases: number;
  nuclear: number;
  chokepoints_nearby: number;
  observed_at: string | null;
  /** Absent in briefs built before UCDP joined. */
  ucdp?: BriefUcdp | null;
}
export interface BriefHazards {
  quakes_7d: number;
  fires_24h: number;
  volcanoes_active: number;
  storms_active: number;
  air_quality_worst: number | null;
  observed_at: string | null;
}
export interface BriefNews {
  id: number;
  headline: string;
  source: string | null;
  site: string | null;
  published_at: string | null;
  sentiment_label: string | null;
  url: string;
}
export interface BriefMarket {
  market_id: string;
  question: string;
  prices_bps: number[];
  resolve_at: string | null;
}
export interface CountryBrief {
  country: string;
  name: string;
  flag: string;
  /** [lon, lat] of the country's bounding box centre (the create market anchor). */
  center: [number, number];
  computed_at: string;
  instability: BriefInstability;
  scorecard: BriefScore[];
  economy: BriefEconomy;
  security: BriefSecurity;
  hazards: BriefHazards;
  news: BriefNews[];
  news_observed_at: string | null;
  markets: BriefMarket[];
  sources: Record<string, string | string[]>;
}

/** "updated 3 min ago", "updated 3 h ago", "updated 2 d ago"; null means the
 * section has no observation at all. */
export function updatedLabel(observedAt: string | null, nowMs: number): string | null {
  const t = observedAt ? Date.parse(observedAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (s < 90) return "updated just now";
  if (s < 3_600) return `updated ${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `updated ${Math.floor(s / 3_600)} h ago`;
  return `updated ${Math.floor(s / 86_400)} d ago`;
}

/** "brief built 2 min ago" from computed_at (the header line, separate from sections). */
export function builtLabel(computedAt: string, nowMs: number): string {
  const l = updatedLabel(computedAt, nowMs);
  return l ? l.replace("updated", "brief built") : "brief build time unknown";
}

/** A section with nothing to show says "no data yet" (AC-14). */
export function isEmptyHazards(h: BriefHazards): boolean {
  return (
    h.quakes_7d === 0 &&
    h.fires_24h === 0 &&
    h.volcanoes_active === 0 &&
    h.storms_active === 0 &&
    h.air_quality_worst === null
  );
}
export function isEmptySecurity(s: BriefSecurity): boolean {
  return (
    s.conflict_events_7d === 0 &&
    s.conflict_events_24h === 0 &&
    s.bases === 0 &&
    s.nuclear === 0 &&
    s.chokepoints_nearby === 0 &&
    !s.ucdp
  );
}
export function isEmptyEconomy(e: BriefEconomy): boolean {
  return (
    e.population === null &&
    e.gdp_md === null &&
    !e.income_group &&
    !e.economy &&
    !e.continent &&
    !e.subregion
  );
}

/** The UCDP deaths trend as one line: "340 deaths (up 20 % on the 90 days before)". */
export function ucdpTrendLine(u: BriefUcdp): string {
  const deaths = `${u.deaths_90d.toLocaleString("en-US")} ${u.deaths_90d === 1 ? "death" : "deaths"}`;
  if (u.change_pct === null)
    return u.trend === "new" ? `${deaths} (none in the 90 days before)` : deaths;
  if (u.change_pct === 0) return `${deaths} (as many as the 90 days before)`;
  return `${deaths} (${u.change_pct > 0 ? "up" : "down"} ${Math.abs(u.change_pct)} % on the 90 days before)`;
}

export const scoreTone = (s: number | null): "no" | "signal" | "yes" | null =>
  s === null ? null : s >= 66 ? "no" : s >= 33 ? "signal" : "yes";

/** The share link for a brief: the page with the country deep link. */
export function briefShareUrl(origin: string, iso: string): string {
  return `${origin}/?country=${encodeURIComponent(iso)}`;
}
