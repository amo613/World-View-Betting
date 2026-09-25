// Near-here geo search and map-layer clustering (spec 0014 AC-1, AC-3). The
// distance function and nearest-first selection mirror
// `apps/engine/src/radio/mod.rs` (`haversine_km`, `near_here`) — reference
// only; the engine's Redis `GEOSEARCH` is the deployed version of the same
// selection this pure function proves.
import { isPlayableStation } from "./guard";
import type { Station, StationCluster } from "./types";

const EARTH_RADIUS_KM = 6_371;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** The nearest playable stations to a point within a radius, closest first
 * (AC-3). Non-playable stations (http, no geo, empty stream) never appear. */
export function nearHere(
  stations: readonly Station[],
  lat: number,
  lon: number,
  radiusKm: number,
  limit: number,
) {
  return stations
    .filter(isPlayableStation)
    .map((station) => ({ station, distanceKm: haversineKm(lat, lon, station.lat, station.lon) }))
    .filter((entry) => entry.distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
}

/** Server-computed grid clusters for the map layer above the zoom/count switch
 * (AC-1): a count and a centroid (the mean of member coordinates) per cell. */
export function clusterStations(
  stations: readonly Station[],
  cellSizeDeg: number,
): StationCluster[] {
  const playable = stations.filter(isPlayableStation);
  const cells = new Map<string, { latSum: number; lonSum: number; count: number }>();
  for (const s of playable) {
    const gx = Math.floor(s.lon / cellSizeDeg);
    const gy = Math.floor(s.lat / cellSizeDeg);
    const key = `${gx}:${gy}`;
    const cell = cells.get(key) ?? { latSum: 0, lonSum: 0, count: 0 };
    cell.latSum += s.lat;
    cell.lonSum += s.lon;
    cell.count += 1;
    cells.set(key, cell);
  }
  return [...cells.values()].map((c) => ({
    lat: c.latSum / c.count,
    lon: c.lonSum / c.count,
    count: c.count,
  }));
}
