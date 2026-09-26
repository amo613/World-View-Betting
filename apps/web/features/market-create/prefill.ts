// Pure prefill: turns a clicked map event into a typed MarketDraft (spec 0005
// AC-4's "create a market on this event" action). One config entry per layer —
// the same "config, not new plumbing" ethos as the layer registry itself.
//
// The actual guided, template bound creation flow (server validated
// threshold/direction/region, auto published, spec 0009) owns real settlement;
// this only hands off a draft shaped for that flow, using the layer's own
// label and coordinates since spec 0009's template catalog and API do not
// exist yet.
import type { ClickedFeature } from "../map/fusion";
import {
  ORACLE_TEMPLATES,
  isOracleTemplate,
  priceThreshold,
  type OracleTemplateId,
} from "./oracle";

export { priceThreshold };
import type { LayerId } from "../map/registry";
import type { DraftParam, MarketDraft } from "./types";

interface Threshold {
  min: number;
  max: number;
  step: number;
  default: number;
  unit?: string;
}

interface DraftTemplate {
  category: string;
  metric: string;
  titleTemplate: string;
  threshold?: Threshold;
  horizonOptionsSecs: number[];
}

const HOUR = 3_600;
const DAY = 24 * HOUR;

// One template per MARKET-ABLE layer. Some layers (e.g. cameras, spec 0006 AC-11)
// are display only and can never back a market, so they are absent here — Partial,
// and `canCreateMarket` gates the "create a market" action.
const TEMPLATES: Partial<Record<LayerId, DraftTemplate>> = {
  conflict: {
    category: "Conflict",
    metric: "event_count",
    titleTemplate: "Will {name} log more than {threshold} conflict events by {resolve}?",
    threshold: { min: 5, max: 200, step: 5, default: 25 },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY],
  },
  quakes: {
    category: "Earthquakes",
    metric: "magnitude",
    titleTemplate: "Will an earthquake of magnitude {threshold}+ strike near {name} by {resolve}?",
    threshold: { min: 3, max: 9, step: 0.1, default: 5 },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY, 30 * DAY],
  },
  fires: {
    category: "Wildfires",
    metric: "fire_count",
    titleTemplate: "Will {name} detect more than {threshold} active fires by {resolve}?",
    threshold: { min: 5, max: 500, step: 5, default: 50 },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY],
  },
  flights: {
    category: "Aviation",
    metric: "flight_count",
    titleTemplate: "Will more than {threshold} flights be tracked over {name} by {resolve}?",
    threshold: { min: 10, max: 2_000, step: 10, default: 200 },
    horizonOptionsSecs: [HOUR, 6 * HOUR, DAY],
  },
  ships: {
    category: "Maritime",
    metric: "ship_count",
    titleTemplate: "Will more than {threshold} vessels transit {name} by {resolve}?",
    threshold: { min: 5, max: 500, step: 5, default: 50 },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY],
  },
  news: {
    category: "News",
    metric: "mention_count",
    titleTemplate: "Will {name} get more than {threshold} news mentions by {resolve}?",
    threshold: { min: 1, max: 100, step: 1, default: 10 },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY],
  },
  volcanoes: {
    category: "Volcanoes",
    metric: "eruption",
    titleTemplate: "Will {name} stay in eruption/alert through {resolve}?",
    horizonOptionsSecs: [7 * DAY, 30 * DAY, 90 * DAY],
  },
  storms: {
    category: "Severe weather",
    metric: "max_wind_kts",
    titleTemplate: "Will {name} reach {threshold}+ kt winds by {resolve}?",
    threshold: { min: 34, max: 160, step: 1, default: 64, unit: "kt" },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY],
  },
  airquality: {
    category: "Air quality",
    metric: "us_aqi",
    titleTemplate: "Will {name}'s US AQI exceed {threshold} by {resolve}?",
    threshold: { min: 50, max: 500, step: 10, default: 150, unit: "AQI" },
    horizonOptionsSecs: [DAY, 3 * DAY, 7 * DAY],
  },
  satellites: {
    category: "Space",
    metric: "in_orbit",
    titleTemplate: "Will {name} remain in orbit through {resolve}?",
    horizonOptionsSecs: [30 * DAY, 90 * DAY, 180 * DAY],
  },
  // Stocks and crypto (spec 0016 market sources): the oracle binds to the `quotes`
  // source with the instrument symbol, quorum two; the threshold seeds from the
  // clicked pin's current price (see draftFromEvent).
  quotes: {
    category: "Markets",
    metric: "price",
    titleTemplate: "Will {name} close above ${threshold} by {resolve}?",
    threshold: { min: 1, max: 1_000_000, step: 1, default: 100, unit: "$" },
    horizonOptionsSecs: [DAY, 7 * DAY, 30 * DAY],
  },
  instability: {
    category: "Instability",
    metric: "instability_index",
    titleTemplate: "Will {name}'s instability index exceed {threshold} by {resolve}?",
    threshold: { min: 0, max: 1, step: 0.05, default: 0.6 },
    horizonOptionsSecs: [7 * DAY, 30 * DAY, 90 * DAY],
  },
  cables: {
    category: "Infrastructure",
    metric: "disruption",
    titleTemplate: "Will the {name} cable system report a disruption before {resolve}?",
    horizonOptionsSecs: [7 * DAY, 30 * DAY, 90 * DAY],
  },
  pipelines: {
    category: "Infrastructure",
    metric: "disruption",
    titleTemplate: "Will the {name} pipeline report a disruption before {resolve}?",
    horizonOptionsSecs: [7 * DAY, 30 * DAY, 90 * DAY],
  },
  chokepoints: {
    category: "Maritime",
    metric: "transit_disruption",
    titleTemplate: "Will transit through {name} be disrupted before {resolve}?",
    horizonOptionsSecs: [DAY, 7 * DAY, 30 * DAY],
  },
  trade_routes: {
    category: "Trade",
    metric: "disruption",
    titleTemplate: "Will the {name} route see a major disruption before {resolve}?",
    horizonOptionsSecs: [7 * DAY, 30 * DAY, 90 * DAY],
  },
  ports: {
    category: "Maritime",
    metric: "congestion",
    titleTemplate: "Will {name} report major congestion before {resolve}?",
    horizonOptionsSecs: [7 * DAY, 30 * DAY],
  },
  bases: {
    category: "Military",
    metric: "activity",
    titleTemplate: "Will notable military activity be reported at {name} before {resolve}?",
    horizonOptionsSecs: [7 * DAY, 30 * DAY, 90 * DAY],
  },
  nuclear: {
    category: "Nuclear",
    metric: "incident",
    titleTemplate: "Will an IAEA notable event be reported at {name} before {resolve}?",
    horizonOptionsSecs: [30 * DAY, 90 * DAY],
  },
  intel: {
    category: "Intel",
    metric: "activity",
    titleTemplate: "Will {name} see a flagged intel event before {resolve}?",
    horizonOptionsSecs: [DAY, 7 * DAY, 30 * DAY],
  },
};

function paramsFor(threshold: Threshold | undefined): DraftParam[] {
  if (!threshold) return [];
  return [
    {
      key: "threshold",
      kind: "number",
      label: "Threshold",
      value: threshold.default,
      min: threshold.min,
      max: threshold.max,
      step: threshold.step,
      unit: threshold.unit,
    },
  ];
}

/** The threshold field of an oracle template picked in the dialog (spec 0019 AC-11). */
export function templateParams(id: OracleTemplateId): DraftParam[] {
  const t = ORACLE_TEMPLATES[id];
  const b = t.bounds(null);
  return b ? paramsFor({ ...b, default: t.defaultThreshold }) : [];
}

/** Whether a layer can back a market: only when an engine data source resolves
 * exactly the question its template asks (features/market-create/oracle.ts). */
export function canCreateMarket(layerId: LayerId): boolean {
  return TEMPLATES[layerId] !== undefined && isOracleTemplate(layerId);
}

/** Build a typed market draft from a clicked map event (AC-4). Pure: no I/O.
 * Call `canCreateMarket(event.layerId)` first; a display-only layer has no template. */
export function draftFromEvent(event: ClickedFeature): MarketDraft {
  const template = TEMPLATES[event.layerId];
  if (!template) {
    throw new Error(`layer ${event.layerId} is display only and cannot back a market`);
  }
  const meta = event.meta ?? {};
  const symbol = typeof meta.symbol === "string" ? meta.symbol : undefined;
  const price = typeof meta.price === "number" && meta.price > 0 ? meta.price : undefined;
  // A creatable template takes its resolve times and threshold range from the same
  // ORACLE_TEMPLATES the server validates against; a quote pin centres on its live price.
  const oracle = isOracleTemplate(event.layerId) ? ORACLE_TEMPLATES[event.layerId] : null;
  const fixedBounds = oracle?.bounds(null);
  const threshold =
    event.layerId === "quotes" && price !== undefined
      ? priceThreshold(price)
      : oracle && fixedBounds
        ? { ...fixedBounds, default: oracle.defaultThreshold }
        : template.threshold;
  const horizons = oracle?.horizonsSecs ?? template.horizonOptionsSecs;
  return {
    sourceLayerId: event.layerId,
    sourceEventName: event.layerId === "quotes" && symbol ? symbol.toUpperCase() : event.name,
    sourceLabel:
      event.layerId === "quotes" && typeof meta.name === "string" ? meta.name : undefined,
    category: template.category,
    feedSource: event.layerId,
    metric: template.metric,
    latitude: event.latitude,
    longitude: event.longitude,
    bindingKey: event.bindingKey ?? (event.layerId === "quotes" ? symbol : undefined),
    titleTemplate: template.titleTemplate,
    outcomeLabels: ["Yes", "No"],
    resolveHorizonSecs: horizons[0] ?? DAY,
    horizonOptionsSecs: horizons,
    params: paramsFor(threshold),
  };
}

/** A market on a country from its brief (spec 0016 AC-14, AC-14b): the conflict
 * template on the country's centre, bound to the ISO2 so `markets.country` is set
 * at creation and the market appears in the next brief build. Pure. */
export function draftFromCountry(
  iso: string,
  name: string,
  latitude: number,
  longitude: number,
): MarketDraft {
  const template = TEMPLATES.conflict!;
  return {
    sourceLayerId: "conflict",
    sourceEventName: name,
    category: template.category,
    feedSource: "conflict",
    metric: template.metric,
    latitude,
    longitude,
    bindingKey: iso.toUpperCase(),
    titleTemplate: template.titleTemplate,
    outcomeLabels: ["Yes", "No"],
    resolveHorizonSecs: template.horizonOptionsSecs[1] ?? DAY,
    horizonOptionsSecs: template.horizonOptionsSecs,
    params: paramsFor(template.threshold),
  };
}

function horizonLabel(secs: number): string {
  if (secs % DAY === 0) {
    const days = secs / DAY;
    return days === 1 ? "1 day" : `${days} days`;
  }
  const hours = Math.round(secs / HOUR);
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/** Interpolate the draft's title template with the live param values (for the
 * form preview) — never free text, only values already constrained by the
 * draft's own typed params. */
export function renderTitle(
  draft: MarketDraft,
  paramValues: Record<string, number>,
  horizonSecs: number,
): string {
  const threshold = draft.params.find((p) => p.key === "threshold");
  const thresholdValue = paramValues.threshold ?? threshold?.value;
  return draft.titleTemplate
    .replace("{name}", draft.sourceEventName)
    .replace("{threshold}", thresholdValue !== undefined ? String(thresholdValue) : "")
    .replace("{resolve}", horizonLabel(horizonSecs));
}

export function resolveAtFromHorizon(nowSecs: number, horizonSecs: number): number {
  return nowSecs + horizonSecs;
}
