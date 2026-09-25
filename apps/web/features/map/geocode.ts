// Geocode result shape and the Photon/Nominatim normalizer (spec 0005 AC-11).
// Pure so it is unit tested; the route (app/api/geocode) proxies, caches and sets
// a User Agent, and the client debounces input.
export interface GeocodeResult {
  name: string;
  longitude: number;
  latitude: number;
}

/** Shared by the route and the search box so "too short to search" is one rule
 * (AC-11: no per keystroke autocomplete). */
export const MIN_QUERY_LENGTH = 2;
export const isQueryTooShort = (q: string): boolean => q.trim().length < MIN_QUERY_LENGTH;

interface PhotonFeature {
  geometry?: { coordinates?: number[] };
  properties?: Record<string, unknown>;
}

/** Photon returns GeoJSON; take coordinates and a readable label. */
export function normalizePhoton(raw: unknown): GeocodeResult[] {
  const features = (raw as { features?: PhotonFeature[] }).features ?? [];
  return features.flatMap((f) => {
    const c = f.geometry?.coordinates;
    if (!c || c.length < 2 || typeof c[0] !== "number" || typeof c[1] !== "number") return [];
    const p = f.properties ?? {};
    const label = [p.name, p.city, p.state, p.country].filter(
      (x): x is string => typeof x === "string" && x.length > 0,
    );
    return [{ name: label.join(", ") || "Unknown place", longitude: c[0], latitude: c[1] }];
  });
}
