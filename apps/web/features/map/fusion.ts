// The click side of the map-to-market fusion (spec 0005 AC-4, AC-5): classifies
// a deck.gl pick into a normalized event, independent of deck.gl types so it is
// unit tested with plain objects, then resolves its linked markets via
// linking.ts's geospatial rule. MapShell calls this on every layer click.
import { linkedMarkets, type LinkableMarket, type MapEvent } from "./linking";
import { layerById, type LayerConfig, type LayerId } from "./registry";

export interface ClickedFeature {
  layerId: LayerId;
  name: string;
  longitude: number;
  latitude: number;
  bindingKey?: string;
  /** True when this is a server aggregated bin (AC-3), not a single event. */
  isBin: boolean;
  binCount?: number;
  /** Unix seconds the event was observed (for the detail panel's time). */
  observedAt?: number;
  /** Real per-event metadata for the detail panel (magnitude, source, url, ...). */
  meta?: Record<string, string | number | null>;
}

export interface FusionResult {
  event: ClickedFeature;
  config: LayerConfig;
  linkedMarkets: LinkableMarket[];
}

/** Fallback when a registry entry has no per layer link radius yet. */
export const DEFAULT_LINK_RADIUS_M = 100_000;

function firstElement(value: unknown): unknown {
  return Array.isArray(value) ? (value as unknown[])[0] : undefined;
}

function numberAt(value: unknown, index: number): number | null {
  if (!Array.isArray(value)) return null;
  const v: unknown = (value as unknown[])[index];
  return typeof v === "number" ? v : null;
}

/**
 * Normalize a deck.gl pick (`info.layer.id`, `info.object`, `info.coordinate`)
 * into a plain event. Every archetype's picked object has a different shape —
 * a bin `{ position, count }`, a point `{ position, name }`, a path
 * `{ path, name }`, an arc `{ source, target, name }`, or a GeoJSON feature for
 * the choropleth — so this takes loosely typed inputs on purpose and stays
 * testable without deck.gl itself.
 */
export function classifyClick(
  layerId: string | undefined,
  object: unknown,
  coordinate: readonly number[] | undefined,
): ClickedFeature | null {
  const config = layerById((layerId ?? "") as LayerId);
  if (!config) return null;
  const clickLon = numberAt(coordinate, 0);
  const clickLat = numberAt(coordinate, 1);

  if (object && typeof object === "object") {
    const o = object as Record<string, unknown>;

    // Aggregated bin (dense archetype, low zoom): { position, count }.
    const posLon = numberAt(o.position, 0);
    const posLat = numberAt(o.position, 1);
    if (posLon !== null && posLat !== null && typeof o.count === "number") {
      return {
        layerId: config.id,
        name: `${o.count} events`,
        longitude: posLon,
        latitude: posLat,
        isBin: true,
        binCount: o.count,
      };
    }
    // Point (point archetype, or dense once zoomed in): { position, name }.
    if (posLon !== null && posLat !== null) {
      return {
        layerId: config.id,
        name: typeof o.name === "string" ? o.name : config.label,
        longitude: posLon,
        latitude: posLat,
        isBin: false,
      };
    }
    // Path (cables, pipelines): { path, name } — locate at the path's start.
    const pathStart = firstElement(o.path);
    const pathLon = numberAt(pathStart, 0);
    const pathLat = numberAt(pathStart, 1);
    if (pathLon !== null && pathLat !== null) {
      return {
        layerId: config.id,
        name: typeof o.name === "string" ? o.name : config.label,
        longitude: pathLon,
        latitude: pathLat,
        isBin: false,
      };
    }
    // Arc (trade routes): { source, target, name } — locate at the source.
    const srcLon = numberAt(o.source, 0);
    const srcLat = numberAt(o.source, 1);
    if (srcLon !== null && srcLat !== null) {
      return {
        layerId: config.id,
        name: typeof o.name === "string" ? o.name : config.label,
        longitude: srcLon,
        latitude: srcLat,
        isBin: false,
      };
    }
    // Choropleth (GeoJSON feature): { properties }, located by the click point.
    // Carry the country's iso, instability score and event count into meta so the
    // country briefing panel can render without a second lookup.
    const props = o.properties;
    if (props && typeof props === "object" && clickLon !== null && clickLat !== null) {
      const p = props as Record<string, unknown>;
      const name =
        typeof p.name === "string" ? p.name : typeof p._name === "string" ? p._name : config.label;
      const meta: Record<string, string | number | null> = {};
      if (typeof p._country === "string") meta.country = p._country;
      if (typeof p._score === "number") meta.instabilityScore = p._score;
      if (typeof p._events === "number") meta.conflictEvents = p._events;
      return {
        layerId: config.id,
        name,
        longitude: clickLon,
        latitude: clickLat,
        isBin: false,
        meta,
      };
    }
  }

  // No recognizable object shape, but the click itself has a coordinate.
  if (clickLon !== null && clickLat !== null) {
    return {
      layerId: config.id,
      name: config.label,
      longitude: clickLon,
      latitude: clickLat,
      isBin: false,
    };
  }
  return null;
}

/**
 * Markets linked to a clicked event, by the layer's link radius or a matching
 * oracle binding (AC-5). Bins never resolve to markets — they expand first
 * (AC-4): the fusion works at the event level only once zoomed in.
 */
export function resolveFusion(
  clicked: ClickedFeature,
  markets: readonly LinkableMarket[],
): FusionResult | null {
  if (clicked.isBin) return null;
  const config = layerById(clicked.layerId);
  if (!config) return null;
  const radius = config.linkRadiusM ?? DEFAULT_LINK_RADIUS_M;
  const event: MapEvent = {
    longitude: clicked.longitude,
    latitude: clicked.latitude,
    bindingKey: clicked.bindingKey,
  };
  return { event: clicked, config, linkedMarkets: linkedMarkets(event, markets, radius) };
}
