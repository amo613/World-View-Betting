// A moving feature's recent positions (flights, ships), read from the engine's
// Redis track list `track:{layer}:{key}` (engine layers/track.rs): `t,lon,lat`
// strings, oldest first. Postgres keeps no position history.

/** How far back a track reaches (the engine's TRAIL_SECS). */
export const TRAIL_MINUTES = 30;

export interface TrackPoint {
  t: number;
  longitude: number;
  latitude: number;
}

export function trackKey(layer: string, key: string): string {
  return `track:${layer}:${key}`;
}

/** The points newer than `sinceTs`, oldest first; malformed entries are skipped. */
export function parseTrack(raw: string[], sinceTs: number): TrackPoint[] {
  const out: TrackPoint[] = [];
  for (const entry of raw) {
    const [t = NaN, lon = NaN, lat = NaN] = entry.split(",").map(Number);
    if (![t, lon, lat].every(Number.isFinite) || t <= sinceTs) continue;
    out.push({ t, longitude: lon, latitude: lat });
  }
  return out.sort((a, b) => a.t - b.t);
}
