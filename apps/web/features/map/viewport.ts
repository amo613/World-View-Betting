// Approximate viewport + motion helpers for the map shell (spec 0005 AC-3,
// AC-10, AC-11). Pure so the bbox math and reduced-motion timing are unit
// tested; MapShell wires them to MapLibre/deck.gl events.
//
// The globe has no `getBounds()` like MapLibre, so `approxBboxForView`
// estimates one from the center and zoom. deck.gl's GlobeView uses the same
// tile-pyramid zoom convention as MapLibre (that is why the shared TileLayer
// basemap works under both), so the same registry zoom thresholds apply to
// both modes (AC-10 parity) even though this bbox is an approximation, not a
// pixel perfect viewport, good enough to bound a query.
import type { BBox } from "./query";
import type { LayerConfig } from "./registry";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function approxBboxForView(longitude: number, latitude: number, zoom: number): BBox {
  const spanLon = 360 / Math.pow(2, Math.max(0, zoom));
  const latRad = (clamp(latitude, -85, 85) * Math.PI) / 180;
  const aspectCorrection = Math.max(0.2, Math.cos(latRad));
  const spanLat = Math.min(170, spanLon * aspectCorrection);
  return {
    minLon: clamp(longitude - spanLon / 2, -180, 180),
    maxLon: clamp(longitude + spanLon / 2, -180, 180),
    minLat: clamp(latitude - spanLat / 2, -85, 85),
    maxLat: clamp(latitude + spanLat / 2, -85, 85),
  };
}

/** False outside a browser (SSR, tests) so callers get a safe default. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** The eased fly-to duration (AC-11: "honoring reduced motion"). */
export function flyToDurationMs(reducedMotion: boolean, baseMs = 1_500): number {
  return reducedMotion ? 0 : baseMs;
}

/** Target zoom for expanding a clicked aggregated bin (AC-4): far enough past
 * the layer's aggregation switch that the next fetch returns individual
 * points, capped at the layer's own max zoom. */
export function zoomForBinExpand(currentZoom: number, config: LayerConfig): number {
  const threshold = config.aggregation?.switchZoomBelow ?? currentZoom;
  const target = Math.max(currentZoom + 3, threshold + 2);
  return Math.min(config.zoom[1], target);
}

/** The initial camera for a full bleed globe (spec 0016 AC-18): the zoom at which
 * MapLibre's globe spans about `fraction` of the viewport height. The globe's
 * circumference equals the mercator world width (512 px at zoom 0, doubling per
 * zoom), so its diameter is 512 * 2^z / pi pixels. Clamped to a sane range. */
export function globeZoomForHeight(viewportHeightPx: number, fraction = 0.9): number {
  const diameter = Math.max(200, viewportHeightPx) * fraction;
  const z = Math.log2((diameter * Math.PI) / 512);
  return clamp(Number(z.toFixed(2)), 1.2, 3.2);
}
