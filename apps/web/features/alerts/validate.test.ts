import { describe, expect, it } from "vitest";
import { isWallet, parseArea, parseShape, parseWatch } from "./validate";

describe("alert requests (spec 0019 AC-23 to AC-25)", () => {
  it("reads a watch with its chance lines in bps", () => {
    expect(parseWatch({ marketId: "7", chanceAbove: 60, chanceBelow: 30 })).toEqual({
      ok: true,
      value: {
        marketId: "7",
        on: true,
        aboveBps: 6_000,
        belowBps: 3_000,
        notifyClose: true,
        notifyResolved: true,
      },
    });
    expect(parseWatch({ marketId: "7", chanceAbove: 100 }).ok).toBe(false);
    expect(parseWatch({ marketId: "7", chanceAbove: 40, chanceBelow: 50 }).ok).toBe(false);
    expect(parseWatch({ marketId: "x" }).ok).toBe(false);
    expect(parseWatch({ marketId: "7", on: false, notifyClose: false })).toMatchObject({
      ok: true,
      value: { on: false, notifyClose: false, aboveBps: null },
    });
  });

  it("reads rectangles and circles, and refuses the rest", () => {
    expect(parseShape({ kind: "rect", bbox: [20, 44, 40, 53] })).toEqual({
      kind: "rect",
      bbox: [20, 44, 40, 53],
    });
    expect(parseShape({ kind: "rect", bbox: [20, 53, 40, 44] })).toBeNull();
    expect(parseShape({ kind: "circle", center: [13.4, 52.5], radius_km: 300 })).toMatchObject({
      radius_km: 300,
    });
    expect(parseShape({ kind: "circle", center: [13.4, 52.5], radius_km: 5_000 })).toBeNull();
    expect(parseShape({ kind: "polygon" })).toBeNull();
  });

  it("needs a name and at least one thing to follow", () => {
    const shape = { kind: "rect", bbox: [20, 44, 40, 53] };
    expect(parseArea({ name: "Ukraine", shape, layers: ["conflict", "quakes"] }).ok).toBe(true);
    expect(parseArea({ name: "", shape, layers: ["conflict"] }).ok).toBe(false);
    expect(parseArea({ name: "x", shape, layers: ["flights"] }).ok).toBe(false);
    expect(parseArea({ name: "x", shape, layers: [], markets: false }).ok).toBe(false);
    expect(isWallet("9DYrkGF1siHb4MyzTrzHgx2xyMT6p3UsyZ3ocj7PdbBa")).toBe(true);
    expect(isWallet("0xabc")).toBe(false);
  });
});
