import { describe, expect, it } from "vitest";
import { sampleIndices, toPolylinePoints } from "./scale";

describe("toPolylinePoints", () => {
  it("maps the min to the bottom and the max to the top", () => {
    const points = toPolylinePoints([0, 10_000], 100, 50, 0, 10_000);
    expect(points).toBe("0.00,50.00 100.00,0.00");
  });

  it("spaces points evenly across the width", () => {
    const points = toPolylinePoints([0, 0, 0], 100, 50, 0, 10_000);
    expect(points).toBe("0.00,50.00 50.00,50.00 100.00,50.00");
  });

  it("a single point sits at x = 0 and never divides by zero", () => {
    expect(toPolylinePoints([5_000], 100, 50, 0, 10_000)).toBe("0.00,25.00");
  });

  it("a flat series (minV === maxV) never divides by zero", () => {
    expect(() => toPolylinePoints([7, 7], 100, 50, 7, 7)).not.toThrow();
  });
});

describe("sampleIndices", () => {
  it("always includes the first and last index", () => {
    const idx = sampleIndices(180, 4);
    expect(idx[0]).toBe(0);
    expect(idx.at(-1)).toBe(179);
  });

  it("deduplicates when count exceeds length", () => {
    const idx = sampleIndices(2, 5);
    expect(idx).toEqual([0, 1]);
  });

  it("handles an empty series", () => {
    expect(sampleIndices(0, 4)).toEqual([]);
  });
});
