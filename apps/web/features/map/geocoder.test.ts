// The geocoder's cache key and global pace (spec 0020 AC-19).
import { describe, expect, it } from "vitest";
import { geoCacheKey, normalizeGeoQuery, takeSlot, type PaceDeps } from "./geocoder";

describe("geocoder cache key", () => {
  it("one entry per meaning", () => {
    expect(normalizeGeoQuery("  New   York ")).toBe("new york");
    expect(geoCacheKey("New York")).toBe(geoCacheKey(" new  york"));
    expect(geoCacheKey("New York")).not.toBe(geoCacheKey("York"));
    expect(geoCacheKey("x")).toMatch(/^geo:[0-9a-f]{32}$/);
  });
});

function pace(start: number, taken: Record<number, number> = {}) {
  let now = start;
  const slept: number[] = [];
  const deps: PaceDeps = {
    count: async (sec) => (taken[sec] = (taken[sec] ?? 0) + 1),
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
  };
  return { deps, slept, taken };
}

describe("global pace of 1 request per second", () => {
  it("a free second answers at once", async () => {
    const p = pace(10_250);
    expect(await takeSlot(p.deps)).toBe(true);
    expect(p.slept).toEqual([]);
  });

  it("a taken second waits for the next one", async () => {
    const p = pace(10_250, { 10: 1 });
    expect(await takeSlot(p.deps)).toBe(true);
    expect(p.slept).toEqual([750]);
    expect(p.taken[11]).toBe(1);
  });

  it("two taken seconds answer busy", async () => {
    const p = pace(10_250, { 10: 1, 11: 1 });
    expect(await takeSlot(p.deps)).toBe(false);
  });

  it("five calls in one second: one goes now, one next second, three are busy", async () => {
    const taken: Record<number, number> = {};
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await takeSlot(pace(10_000, taken).deps));
    expect(results).toEqual([true, true, false, false, false]);
  });
});
