// What a user may ask of the alerts (spec 0019 AC-23 to AC-25), checked before any
// row is written: a watched market's lines, a watch area's shape and layers, and
// the follow target. Pure, no I/O; the routes use these and nothing else.

/** The layers an area may follow (apps/engine/src/alerts/rules.rs AREA_LAYERS). */
export const AREA_LAYERS = [
  "quakes",
  "conflict",
  "fires",
  "disasters",
  "cyclones",
  "volcanoes",
  "storms",
  "outbreaks",
  "ground_stops",
  "gps_jam",
  "launches",
  "sanctions",
  // One alert per confirmed OSINT event (spec 0021 AC-15).
  "osint",
] as const;
export type AreaLayer = (typeof AREA_LAYERS)[number];
export const MAX_AREAS = 10;

export interface Watch {
  marketId: string;
  on: boolean;
  /** Chance lines in bps (1 % to 99 %). */
  aboveBps: number | null;
  belowBps: number | null;
  notifyClose: boolean;
  notifyResolved: boolean;
}

export type Shape =
  | { kind: "rect"; bbox: [number, number, number, number] }
  | { kind: "circle"; center: [number, number]; radius_km: number };

export interface AreaInput {
  name: string;
  shape: Shape;
  layers: AreaLayer[];
  markets: boolean;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const pctLine = (v: unknown): number | null | "bad" => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n * 100 : "bad";
};

export function parseWatch(b: Record<string, unknown>): Result<Watch> {
  const marketId = typeof b.marketId === "string" ? b.marketId : "";
  if (!/^\d{1,20}$/.test(marketId)) return { ok: false, error: "market id required" };
  const above = pctLine(b.chanceAbove);
  const below = pctLine(b.chanceBelow);
  if (above === "bad" || below === "bad")
    return { ok: false, error: "A chance line is a whole percent from 1 to 99." };
  if (above !== null && below !== null && below >= above)
    return { ok: false, error: "The lower line must be under the upper one." };
  return {
    ok: true,
    value: {
      marketId,
      on: b.on !== false,
      aboveBps: above,
      belowBps: below,
      notifyClose: b.notifyClose !== false,
      notifyResolved: b.notifyResolved !== false,
    },
  };
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function parseShape(v: unknown): Shape | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  if (s.kind === "rect" && Array.isArray(s.bbox) && s.bbox.length === 4 && s.bbox.every(finite)) {
    const [w, south, e, n] = s.bbox as [number, number, number, number];
    const lonOk = (x: number) => x >= -180 && x <= 180;
    if (!lonOk(w) || !lonOk(e) || south < -90 || n > 90 || south >= n) return null;
    return { kind: "rect", bbox: [w, south, e, n] };
  }
  if (
    s.kind === "circle" &&
    Array.isArray(s.center) &&
    s.center.length === 2 &&
    s.center.every(finite) &&
    finite(s.radius_km)
  ) {
    const [lon, lat] = s.center as [number, number];
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    if (s.radius_km < 1 || s.radius_km > 2_000) return null;
    return { kind: "circle", center: [lon, lat], radius_km: s.radius_km };
  }
  return null;
}

export function parseArea(b: Record<string, unknown>): Result<AreaInput> {
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 40)
    return { ok: false, error: "Name the area (at most 40 characters)." };
  const shape = parseShape(b.shape);
  if (!shape) return { ok: false, error: "The area needs a valid rectangle or circle." };
  const layers = Array.isArray(b.layers) ? b.layers : [];
  if (!layers.every((l) => (AREA_LAYERS as readonly unknown[]).includes(l)))
    return { ok: false, error: "Unknown layer." };
  const markets = b.markets !== false;
  if (layers.length === 0 && !markets)
    return { ok: false, error: "Pick at least one layer or new markets." };
  return { ok: true, value: { name, shape, layers: layers as AreaLayer[], markets } };
}

export const isWallet = (w: unknown): w is string =>
  typeof w === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w);
