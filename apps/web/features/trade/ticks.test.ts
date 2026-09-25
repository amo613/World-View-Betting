import { describe, expect, it } from "vitest";
import { openingPricesBps } from "./ticks";

describe("openingPricesBps (the chart seed, spec 0018 AC-5)", () => {
  it("is the equal chance of an evenly seeded pool, floored like the Traded event", () => {
    expect(openingPricesBps(2)).toEqual([5_000, 5_000]);
    expect(openingPricesBps(3)).toEqual([3_333, 3_333, 3_333]);
    expect(openingPricesBps(8)).toEqual(new Array(8).fill(1_250));
  });
});
