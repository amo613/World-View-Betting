// Stale badges are data (spec 0016 AC-7): the layer's feed_jobs row decides.
import { describe, expect, it } from "vitest";
import { freshnessOf, metaOf } from "./aggregation";

describe("freshnessOf", () => {
  const now = 10_000;
  it("is fresh within two intervals and stale beyond them", () => {
    expect(
      freshnessOf({ lastSuccessAt: now - 100, lastError: null, intervalSecs: 300 }, now)?.stale,
    ).toBe(false);
    expect(
      freshnessOf({ lastSuccessAt: now - 650, lastError: null, intervalSecs: 300 }, now)?.stale,
    ).toBe(false); // 2 intervals + grace
    expect(
      freshnessOf({ lastSuccessAt: now - 700, lastError: null, intervalSecs: 300 }, now)?.stale,
    ).toBe(true);
  });

  it("a transient error with fresh rows is not stale; an error with old rows is", () => {
    expect(
      freshnessOf({ lastSuccessAt: now - 30, lastError: "http 429", intervalSecs: 60 }, now)?.stale,
    ).toBe(false);
    expect(
      freshnessOf({ lastSuccessAt: now - 90, lastError: "http 429", intervalSecs: 60 }, now)?.stale,
    ).toBe(true);
    expect(
      freshnessOf({ lastSuccessAt: null, lastError: "empty result", intervalSecs: 300 }, now)
        ?.stale,
    ).toBe(true);
    expect(freshnessOf(null, now)).toBeUndefined();
  });
});

describe("metaOf", () => {
  it("flattens scalars, maps booleans to 0/1 and serializes nested values as text", () => {
    const m = metaOf("k1", "DE", {
      mag: 4.7,
      place: "x",
      military: true,
      none: null,
      omm: { EPOCH: "e" },
      list: [1, 2],
    });
    expect(m).toEqual({
      _key: "k1",
      _country: "DE",
      mag: 4.7,
      place: "x",
      military: 1,
      none: null,
      omm: '{"EPOCH":"e"}',
      list: "[1,2]",
    });
  });
});
