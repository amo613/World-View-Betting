// The map to market fusion (spec 0005 AC-5), pure so it is tested and reusable as
// a client fallback. The server does the same match with PostGIS ST_DWithin on the
// markets spatial index plus an oracle binding match; this is the identical rule.
export interface GeoPoint {
  longitude: number;
  latitude: number;
}

const EARTH_RADIUS_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great circle distance in meters (haversine). */
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function withinRadius(a: GeoPoint, b: GeoPoint, radiusM: number): boolean {
  return haversineMeters(a, b) <= radiusM;
}

export interface LinkableMarket extends GeoPoint {
  marketId: string;
  /** The oracle binding key; a market also links when its binding matches the event. */
  bindingKey?: string;
  /** For the globe pin and the card's list: the question, outcome 0's chance, the mode. */
  title?: string;
  chanceBps?: number;
  mode?: number;
  /** Pool plus bonus in tUSDC: the pin's size (spec 0019 AC-10). */
  pool?: number;
}

export interface MapEvent extends GeoPoint {
  bindingKey?: string;
}

/** Markets within `radiusM` of the event, plus any whose binding matches it. */
export function linkedMarkets(
  event: MapEvent,
  markets: readonly LinkableMarket[],
  radiusM: number,
): LinkableMarket[] {
  return markets.filter(
    (m) =>
      withinRadius(event, m, radiusM) ||
      (event.bindingKey !== undefined && m.bindingKey === event.bindingKey),
  );
}
