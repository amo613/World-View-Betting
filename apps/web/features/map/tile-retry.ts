// Transient tile failures. A tile request that fails on the network (a dropped
// connection, a network change, a laptop waking up) leaves that tile "errored", and
// MapLibre never requests it again by itself (its tile manager's reload() skips
// errored tiles), so the map keeps a hole. Each failed tile is retried with
// exponential backoff through the public `map.refreshTiles`, a tile out of attempts
// once more when the browser is back online, and a tile that loads clears its count.
// A failed tile is not a failed map: nothing here reaches the user (MapShell shows
// only a map that could not load at all).
import type { Map as MapLibreMap } from "maplibre-gl";

/** The waits before each retry of one tile, about half a minute in all. */
export const TILE_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000];

export interface TileRef {
  sourceId: string;
  x: number;
  y: number;
  z: number;
}

const isCoord = (v: unknown): v is { x: number; y: number; z: number } =>
  !!v &&
  typeof v === "object" &&
  ["x", "y", "z"].every((k) => Number.isInteger((v as Record<string, unknown>)[k]));

/** The tile a map event is about, or null. MapLibre adds `sourceId` and the tile
 * (typed `any` there) to the events of a tile's source; this is the typed edge. */
export function tileOf(e: object): TileRef | null {
  const { sourceId, tile } = e as { sourceId?: unknown; tile?: unknown };
  const canonical = (tile as { tileID?: { canonical?: unknown } } | null | undefined)?.tileID
    ?.canonical;
  if (typeof sourceId !== "string" || !isCoord(canonical)) return null;
  return { sourceId, x: canonical.x, y: canonical.y, z: canonical.z };
}

/** The wait before retry number `attempt` (1 based), or null once they are spent. */
export const retryDelayMs = (attempt: number): number | null =>
  TILE_RETRY_DELAYS_MS[attempt - 1] ?? null;

const keyOf = (t: TileRef) => `${t.sourceId}/${t.z}/${t.x}/${t.y}`;

export type TileRetryMap = Pick<MapLibreMap, "on" | "off" | "refreshTiles">;
type OnlineTarget = Pick<Window, "addEventListener" | "removeEventListener">;

/** Retry the map's failed tiles; returns the detach for the map's cleanup. */
export function attachTileRetry(map: TileRetryMap, online: OnlineTarget = window): () => void {
  const attempts = new Map<string, number>();
  const spent = new Map<string, TileRef>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const refresh = (t: TileRef) => {
    try {
      map.refreshTiles(t.sourceId, [{ x: t.x, y: t.y, z: t.z }]);
    } catch {
      // The source is gone (its layer was switched off): nothing left to retry.
    }
  };

  const onError = (e: object) => {
    const t = tileOf(e);
    if (!t) return;
    const key = keyOf(t);
    const attempt = (attempts.get(key) ?? 0) + 1;
    const delay = retryDelayMs(attempt);
    if (delay === null) {
      attempts.delete(key);
      spent.set(key, t);
      console.warn(
        `[map] tile ${key} failed ${TILE_RETRY_DELAYS_MS.length + 1} times; retried when back online`,
      );
      return;
    }
    attempts.set(key, attempt);
    const timer = setTimeout(() => {
      timers.delete(timer);
      refresh(t);
    }, delay);
    timers.add(timer);
  };

  const onLoaded = (e: object) => {
    const t = tileOf(e);
    if (!t) return;
    attempts.delete(keyOf(t));
    spent.delete(keyOf(t));
  };

  const onOnline = () => {
    const tiles = [...spent.values()];
    spent.clear();
    tiles.forEach(refresh);
  };

  map.on("error", onError);
  map.on("sourcedata", onLoaded);
  online.addEventListener("online", onOnline);
  return () => {
    map.off("error", onError);
    map.off("sourcedata", onLoaded);
    online.removeEventListener("online", onOnline);
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
