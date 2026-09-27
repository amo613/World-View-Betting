import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TILE_RETRY_DELAYS_MS,
  attachTileRetry,
  retryDelayMs,
  tileOf,
  type TileRetryMap,
} from "./tile-retry";

// The shape MapLibre gives a tile's events: the source id and the tile with its id.
const tileEvent = (x: number, y: number, z: number, sourceId = "openmaptiles") => ({
  sourceId,
  tile: { tileID: { canonical: { x, y, z } } },
});

/** A map with MapLibre's event surface and a spy for refreshTiles. */
function fakeMap() {
  const listeners = new Map<string, Set<(e: object) => void>>();
  const refreshTiles = vi.fn();
  const map = {
    on: (type: string, f: (e: object) => void) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(f));
      return map;
    },
    off: (type: string, f: (e: object) => void) => {
      listeners.get(type)?.delete(f);
      return map;
    },
    refreshTiles,
  };
  const fire = (type: string, e: object) => listeners.get(type)?.forEach((f) => f(e));
  const count = (type: string) => listeners.get(type)?.size ?? 0;
  return { map: map as unknown as TileRetryMap, fire, count, refreshTiles };
}

function fakeWindow() {
  const target = new EventTarget();
  return {
    win: target as unknown as Pick<Window, "addEventListener" | "removeEventListener">,
    goOnline: () => target.dispatchEvent(new Event("online")),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("transient tile failures are retried, never shown", () => {
  it("reads the failed tile from a MapLibre tile event and nothing else", () => {
    expect(tileOf(tileEvent(4, 5, 3))).toEqual({ sourceId: "openmaptiles", x: 4, y: 5, z: 3 });
    // A style or layer error carries no tile.
    expect(tileOf({ error: new Error("style failed") })).toBeNull();
    expect(
      tileOf({ sourceId: "s", tile: { tileID: { canonical: { x: 1, y: "2", z: 3 } } } }),
    ).toBeNull();
    expect(tileOf({ sourceId: "s", tile: null })).toBeNull();
  });

  it("backs off exponentially and stops after the last wait", () => {
    expect(TILE_RETRY_DELAYS_MS.map((_, i) => retryDelayMs(i + 1))).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000,
    ]);
    expect(retryDelayMs(TILE_RETRY_DELAYS_MS.length + 1)).toBeNull();
  });

  it("reloads exactly the failed tile after each wait through map.refreshTiles", () => {
    const { map, fire, refreshTiles } = fakeMap();
    attachTileRetry(map, fakeWindow().win);
    fire("error", tileEvent(4, 5, 3));
    vi.advanceTimersByTime(999);
    expect(refreshTiles).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refreshTiles).toHaveBeenCalledWith("openmaptiles", [{ x: 4, y: 5, z: 3 }]);
    // It fails again: the next wait is twice as long.
    fire("error", tileEvent(4, 5, 3));
    vi.advanceTimersByTime(1_999);
    expect(refreshTiles).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refreshTiles).toHaveBeenCalledTimes(2);
  });

  it("a tile out of attempts waits for the browser to come back online, once", () => {
    const { map, fire, refreshTiles } = fakeMap();
    const { win, goOnline } = fakeWindow();
    attachTileRetry(map, win);
    TILE_RETRY_DELAYS_MS.forEach(() => {
      fire("error", tileEvent(1, 1, 2));
      vi.runOnlyPendingTimers();
    });
    expect(refreshTiles).toHaveBeenCalledTimes(TILE_RETRY_DELAYS_MS.length);
    fire("error", tileEvent(1, 1, 2)); // attempts spent: no more timers
    vi.runAllTimers();
    expect(refreshTiles).toHaveBeenCalledTimes(TILE_RETRY_DELAYS_MS.length);
    goOnline();
    expect(refreshTiles).toHaveBeenCalledTimes(TILE_RETRY_DELAYS_MS.length + 1);
    goOnline();
    expect(refreshTiles).toHaveBeenCalledTimes(TILE_RETRY_DELAYS_MS.length + 1);
  });

  it("a tile that loads starts over at the shortest wait", () => {
    const { map, fire, refreshTiles } = fakeMap();
    attachTileRetry(map, fakeWindow().win);
    fire("error", tileEvent(2, 2, 2));
    vi.runOnlyPendingTimers();
    fire("sourcedata", tileEvent(2, 2, 2));
    fire("error", tileEvent(2, 2, 2));
    vi.advanceTimersByTime(1_000);
    expect(refreshTiles).toHaveBeenCalledTimes(2);
  });

  it("ignores errors without a tile and a source that is gone", () => {
    const { map, fire, refreshTiles } = fakeMap();
    attachTileRetry(map, fakeWindow().win);
    fire("error", { error: new Error("style failed") });
    vi.runAllTimers();
    expect(refreshTiles).not.toHaveBeenCalled();
    refreshTiles.mockImplementation(() => {
      throw new Error('There is no tile manager with ID "gone"');
    });
    fire("error", tileEvent(0, 0, 0, "gone"));
    expect(() => vi.runAllTimers()).not.toThrow();
  });

  it("detaching removes every listener and every pending retry", () => {
    const { map, fire, count, refreshTiles } = fakeMap();
    const detach = attachTileRetry(map, fakeWindow().win);
    fire("error", tileEvent(3, 3, 3));
    detach();
    vi.runAllTimers();
    expect(refreshTiles).not.toHaveBeenCalled();
    expect([count("error"), count("sourcedata")]).toEqual([0, 0]);
  });
});
