// Satellite positions in the browser (spec 0016 ingest schedule: the engine
// stores CelesTrak element sets; the client propagates them with SGP4). Pure:
// an OMM element set plus a time gives a geodetic position, altitude and speed,
// so the layer moves in real time between the six hourly element updates.
import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  json2satrec,
  propagate,
} from "satellite.js";

export interface SatPosition {
  longitude: number;
  latitude: number;
  altKm: number;
  speedKmS: number;
}

type Omm = Parameters<typeof json2satrec>[0];

/** Position at `at` for an OMM element set (as the engine stored it), or null
 * when the set does not propagate (decayed, malformed). */
export function propagateOmm(omm: unknown, at: Date): SatPosition | null {
  if (!omm || typeof omm !== "object") return null;
  try {
    const satrec = json2satrec(omm as Omm);
    const pv = propagate(satrec, at);
    if (!pv || !pv.position || typeof pv.position === "boolean") return null;
    const geo = eciToGeodetic(pv.position, gstime(at));
    const latitude = degreesLat(geo.latitude);
    const longitude = degreesLong(geo.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    const v = pv.velocity && typeof pv.velocity !== "boolean" ? pv.velocity : { x: 0, y: 0, z: 0 };
    return {
      longitude,
      latitude,
      altKm: Math.round(geo.height),
      speedKmS: Math.round(Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) * 100) / 100,
    };
  } catch {
    return null;
  }
}

/** The element set from a feature's meta (the route serializes it as JSON text). */
export function ommFromMeta(meta: Record<string, string | number | null> | undefined): unknown {
  const raw = meta?.omm;
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
