// The map card's field set per layer (spec 0016 click model child, AC-15): one
// table of the ingest `props` keys each layer shows, in order, with a label and a
// formatter. The keys are exactly what the engine writes into map_events_latest
// (the ingest contract), so a card never invents a field. Pure and unit tested.
import type { LayerId } from "./registry";

export type Meta = Record<string, string | number | null>;

export interface CardField {
  key: string;
  label: string;
  value: string;
}

type Format = (v: string | number) => string;

interface FieldSpec {
  key: string;
  label: string;
  format?: Format;
}

const num =
  (digits = 0): Format =>
  (v) =>
    typeof v === "number"
      ? v.toLocaleString(undefined, { maximumFractionDigits: digits })
      : String(v);
const whenUnix: Format = (v) =>
  typeof v === "number" ? new Date(v * 1000).toUTCString().replace(" GMT", " UTC") : String(v);
const whenIso: Format = (v) =>
  typeof v === "string"
    ? v
        .replace("T", " ")
        .replace(/\.\d+Z?$/, "")
        .replace("Z", " UTC")
    : String(v);
const yesNo: Format = (v) => (v === 1 || v === "true" || v === "1" ? "military" : "civil");
const pct: Format = (v) =>
  typeof v === "number" ? `${v >= 0 ? "+" : ""}${v.toFixed(2)}%` : String(v);
const price: Format = (v) =>
  typeof v === "number"
    ? v.toLocaleString("en-US", { maximumFractionDigits: v >= 100 ? 2 : 4 })
    : String(v);
const deg: Format = (v) => (typeof v === "number" ? `${Math.round(v)}°` : String(v));

export const CARD_FIELDS: Partial<Record<LayerId, FieldSpec[]>> = {
  flights: [
    { key: "callsign", label: "Callsign" },
    { key: "military", label: "Kind", format: yesNo },
    { key: "type", label: "Type" },
    { key: "reg", label: "Registration" },
    { key: "alt_ft", label: "Altitude", format: (v) => `${num(0)(v)} ft` },
    { key: "gs_kt", label: "Ground speed", format: (v) => `${num(0)(v)} kt` },
    { key: "heading", label: "Heading", format: deg },
  ],
  ships: [
    { key: "name", label: "Name" },
    { key: "ship_type", label: "Type" },
    { key: "flag", label: "Flag" },
    { key: "mmsi", label: "MMSI", format: (v) => String(v) },
    { key: "sog_kt", label: "Speed", format: (v) => `${num(1)(v)} kt` },
    { key: "cog", label: "Course", format: deg },
    { key: "destination", label: "Destination" },
    { key: "nearest_port", label: "Nearest port" },
    { key: "observed_at", label: "Observed", format: whenUnix },
  ],
  quakes: [
    { key: "mag", label: "Magnitude", format: (v) => `M ${num(1)(v)}` },
    { key: "depth_km", label: "Depth", format: (v) => `${num(1)(v)} km` },
    { key: "place", label: "Place" },
    { key: "time", label: "Time", format: whenUnix },
  ],
  fires: [
    {
      key: "confidence",
      label: "Confidence",
      format: (v) => (typeof v === "number" ? `${Math.round(v * 100)}%` : String(v)),
    },
    { key: "frp_mw", label: "Fire power", format: (v) => `${num(1)(v)} MW` },
    { key: "satellite", label: "Satellite" },
    { key: "acq_time", label: "Acquired", format: whenIso },
  ],
  volcanoes: [
    { key: "title", label: "Event" },
    { key: "category", label: "Category" },
    { key: "magnitude", label: "Magnitude", format: num(1) },
    { key: "magnitude_unit", label: "Unit" },
  ],
  storms: [
    { key: "title", label: "Event" },
    { key: "category", label: "Category" },
    { key: "magnitude", label: "Intensity", format: num(0) },
    { key: "magnitude_unit", label: "Unit" },
  ],
  cyclones: [
    { key: "class", label: "Class" },
    { key: "wind_kt", label: "Wind", format: (v) => `${num(0)(v)} kt` },
    { key: "category", label: "Category", format: (v) => `Cat ${v}` },
    { key: "pressure_mb", label: "Pressure", format: (v) => `${num(0)(v)} mb` },
    { key: "movement", label: "Moving" },
    { key: "basin", label: "Basin" },
    { key: "updated", label: "Advisory", format: whenIso },
  ],
  disasters: [
    { key: "alert", label: "Alert", format: (v) => String(v).toUpperCase() },
    { key: "event", label: "Event" },
    { key: "severity", label: "Severity" },
    { key: "country", label: "Country" },
    { key: "from", label: "From", format: whenIso },
    { key: "to", label: "Until", format: whenIso },
  ],
  aurora: [
    { key: "aurora_pct", label: "Aurora chance", format: (v) => `${num(0)(v)}%` },
    { key: "kp", label: "Kp index", format: num(2) },
    { key: "g_scale", label: "Storm level" },
    { key: "forecast_for", label: "Forecast for", format: whenIso },
  ],
  power_prices: [
    { key: "price_now", label: "Price now", format: (v) => `${num(2)(v)} EUR/MWh` },
    { key: "min_today", label: "Low today", format: (v) => `${num(2)(v)} EUR/MWh` },
    { key: "max_today", label: "High today", format: (v) => `${num(2)(v)} EUR/MWh` },
    { key: "negative_today", label: "Negative today", format: (v) => `${v} quarter hours` },
    { key: "negative_tomorrow", label: "Negative tomorrow", format: (v) => `${v} quarter hours` },
  ],
  launches: [
    { key: "net", label: "Planned lift off", format: whenIso },
    { key: "status", label: "Status" },
    { key: "provider", label: "Provider" },
    { key: "rocket", label: "Rocket" },
    { key: "mission", label: "Mission" },
    { key: "orbit", label: "Orbit" },
    { key: "pad", label: "Pad" },
    { key: "weather_go_pct", label: "Weather go", format: (v) => `${v}%` },
  ],
  outbreaks: [
    { key: "disease", label: "Disease" },
    { key: "place", label: "Where" },
    { key: "published", label: "Published", format: whenUnix },
  ],
  sanctions: [
    { key: "action", label: "Action" },
    { key: "day", label: "Announced", format: whenUnix },
    { key: "title", label: "Full notice" },
  ],
  ground_stops: [
    { key: "status", label: "Status" },
    { key: "reason", label: "Reason" },
    { key: "detail", label: "Detail" },
  ],
  gps_jam: [
    { key: "share_pct", label: "Degraded", format: (v) => `${num(1)(v)}%` },
    { key: "aircraft", label: "Aircraft", format: num(0) },
    { key: "degraded", label: "NACp 7 or below", format: num(0) },
    { key: "hour", label: "Hour", format: whenUnix },
  ],
  // Spec 0021: an event row (score first) or an unanalyzed raw post (channel first).
  osint: [
    { key: "score", label: "Score", format: num(2) },
    { key: "importance", label: "Importance", format: num(2) },
    { key: "channelCount", label: "Channels", format: num(0) },
    { key: "category", label: "Category" },
    { key: "eventType", label: "Type" },
    { key: "place", label: "Place" },
    { key: "channel", label: "Channel", format: (v) => `@${v}` },
    { key: "bloc", label: "Speaks for" },
    { key: "text", label: "Post" },
    { key: "posted", label: "Posted", format: whenUnix },
  ],
  airquality: [
    { key: "city", label: "City" },
    { key: "us_aqi", label: "US AQI", format: num(0) },
    { key: "category", label: "Category" },
    { key: "pm25", label: "PM2.5", format: (v) => `${num(1)(v)} µg/m³` },
  ],
  satellites: [
    { key: "name", label: "Name" },
    { key: "norad_id", label: "NORAD ID", format: (v) => String(v) },
    { key: "alt_km", label: "Altitude", format: (v) => `${num(0)(v)} km` },
    { key: "speed_km_s", label: "Speed", format: (v) => `${num(2)(v)} km/s` },
    { key: "period_min", label: "Period", format: (v) => `${num(1)(v)} min` },
    { key: "class", label: "Class" },
  ],
  cameras: [
    { key: "city", label: "City" },
    { key: "provider", label: "Provider" },
    { key: "terms", label: "Terms" },
  ],
  news: [
    { key: "source", label: "Source" },
    { key: "site", label: "Site" },
    { key: "published_at", label: "Published", format: whenUnix },
    { key: "sentiment_label", label: "Sentiment" },
  ],
  quotes: [
    { key: "symbol", label: "Symbol", format: (v) => String(v).toUpperCase() },
    { key: "name", label: "Name" },
    { key: "price", label: "Price", format: price },
    { key: "change_pct", label: "Change 24h", format: pct },
    { key: "sources_agreeing", label: "Sources agreeing", format: (v) => String(v) },
  ],
  conflict: [
    { key: "event_type", label: "Event" },
    { key: "actors", label: "Actors" },
    { key: "place", label: "Place" },
    { key: "articles", label: "Articles", format: num(0) },
    { key: "goldstein", label: "Goldstein", format: num(1) },
    // UCDP's verified events (spec 0017 AC-30): present only on its points.
    { key: "dyad", label: "Dyad" },
    { key: "deaths", label: "Deaths" },
    { key: "civilians", label: "Civilians killed", format: num(0) },
    { key: "location_precision", label: "Location precision" },
    { key: "dates", label: "Dates" },
    { key: "date_precision", label: "Date precision" },
    { key: "headline", label: "Source headline" },
    { key: "office", label: "Source office" },
    { key: "source_date", label: "Source date" },
    { key: "sources", label: "Sources", format: num(0) },
  ],
};

const STATIC: FieldSpec[] = [
  { key: "name", label: "Name" },
  { key: "kind", label: "Kind" },
  { key: "detail", label: "Notes" },
  { key: "notes", label: "Notes" },
];

const STATIC_LAYERS = new Set<LayerId>([
  "cables",
  "pipelines",
  "ports",
  "bases",
  "nuclear",
  "intel",
  "chokepoints",
  "trade_routes",
]);

/** The card rows for a clicked feature: only the layer's keys, only when present. */
export function cardFields(layerId: LayerId, meta: Meta | undefined): CardField[] {
  const specs = STATIC_LAYERS.has(layerId) ? STATIC : (CARD_FIELDS[layerId] ?? []);
  const m = meta ?? {};
  const out: CardField[] = [];
  for (const s of specs) {
    const v = m[s.key];
    if (v === null || v === undefined || v === "") continue;
    out.push({ key: s.key, label: s.label, value: s.format ? s.format(v) : String(v) });
  }
  return out;
}

/** Layers whose card carries a "track" toggle (spec 0016: flights from history, satellites propagated). */
export function trackKind(layerId: LayerId): "history" | "orbit" | null {
  if (layerId === "flights") return "history";
  if (layerId === "satellites") return "orbit";
  return null;
}
