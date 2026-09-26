import { describe, expect, it } from "vitest";
import { advance, chanceAt, historySecs, timeFilter } from "./timeline";

describe("time on the map (spec 0019 AC-27, AC-31)", () => {
  it("asks for history only when a window or playback needs it", () => {
    expect(historySecs("live", false)).toBeNull();
    expect(historySecs("1h", false)).toBe(3_600);
    expect(historySecs("7d", false)).toBe(604_800);
    expect(historySecs("live", true)).toBe(86_400);
    expect(historySecs("7d", true)).toBe(604_800);
  });

  it("filters points by their time and never shows bins with a time", () => {
    expect(timeFilter(null, null)).toEqual(["!=", ["get", "_bin"], 1]);
    expect(timeFilter(100, 200)).toEqual([
      "all",
      ["!=", ["get", "_bin"], 1],
      [">=", ["to-number", ["get", "_observedAt"]], 100],
      ["<=", ["to-number", ["get", "_observedAt"]], 200],
    ]);
  });

  it("moves the playhead at its speed and stops at the end", () => {
    expect(advance(1_000, 500, 60, 5_000)).toEqual({ playhead: 1_030, done: false });
    expect(advance(4_990, 1_000, 300, 5_000)).toEqual({ playhead: 5_000, done: true });
  });

  it("reads the chance at a moment from the ticks", () => {
    const ticks = [
      { t: 10, pricesBps: [5_000, 5_000] },
      { t: 20, pricesBps: [6_200, 3_800] },
    ];
    expect(chanceAt(ticks, 5)).toBeNull();
    expect(chanceAt(ticks, 15)).toBe(5_000);
    expect(chanceAt(ticks, 99)).toBe(6_200);
  });
});
