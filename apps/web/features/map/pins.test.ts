import { describe, expect, it } from "vitest";
import { pinFeatures, pinRadius, quakeLabel } from "./pins";

describe("globe pins", () => {
  it("draws a market with its chance, a short title and how it resolves", () => {
    const fc = pinFeatures([
      {
        marketId: "7",
        latitude: 50.45,
        longitude: 30.52,
        title: "Will Russia strike Kyiv's power grid again before September 30?",
        chanceBps: 6_210,
        mode: 1,
        pool: 1_000,
      },
      { marketId: "8", latitude: 1, longitude: 2 },
    ]);
    expect(fc.features[0]?.geometry.coordinates).toEqual([30.52, 50.45]);
    expect(fc.features[0]?.properties).toMatchObject({
      _market: "7",
      _mode: 1,
      _label: "62% Will Russia strike Kyiv's…",
      _rank: -6_210,
      _chanceBps: 6_210,
      _size: 10,
    });
    expect(fc.features[1]?.properties).toMatchObject({
      _mode: 0,
      _label: "",
      _title: "Market #8",
      _chanceBps: 5_000,
      _size: 4,
    });
  });

  it("grows a pin with the log of its pool, capped", () => {
    expect(pinRadius(0)).toBe(4);
    expect(pinRadius(9)).toBe(6);
    expect(pinRadius(99)).toBe(8);
    expect(pinRadius(10_000_000)).toBe(14);
  });

  it("labels quakes of magnitude 5 or more with their town", () => {
    expect(quakeLabel(5.7, "180 km NW of Hihifo, Tonga")).toBe("M5.7 Hihifo");
    expect(quakeLabel(6, "Kermadec Islands region")).toBe("M6.0 Kermadec Islands region");
    expect(quakeLabel(4.9, "10 km E of Tokyo, Japan")).toBeNull();
    expect(quakeLabel(null, null)).toBeNull();
  });
});
