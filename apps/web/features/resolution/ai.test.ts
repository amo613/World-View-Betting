import { describe, expect, it } from "vitest";
import { brier, runLabel } from "./ai";

describe("AI track record (spec 0019 AC-14)", () => {
  it("scores priors against outcomes", () => {
    expect(brier([])).toBeNull();
    // A sure Yes that won and a sure No that lost score perfectly.
    expect(
      brier([
        { prior: 10_000, won: 0 },
        { prior: 0, won: 1 },
      ]),
    ).toEqual({ n: 2, score: 0 });
    // Even odds score a quarter whatever happens.
    expect(brier([{ prior: 5_000, won: 1 }])).toEqual({ n: 1, score: 0.25 });
    // 70 % on a Yes that lost: (0.7 - 0)^2 = 0.49.
    expect(
      brier([
        { prior: 7_000, won: 1 },
        { prior: 7_000, won: 0 },
      ]),
    ).toEqual({
      n: 2,
      score: 0.29,
    });
  });

  it("names the model and the prompt version", () => {
    expect(runLabel({ model: "m/x", promptVersion: "3f9a0c12" })).toBe("m/x · prompt 3f9a0c12");
    expect(runLabel({ model: "m/x", promptVersion: null })).toBe("m/x");
    expect(runLabel(null)).toBeNull();
  });
});
