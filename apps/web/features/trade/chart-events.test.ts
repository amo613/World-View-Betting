import { describe, expect, it } from "vitest";
import { distanceKm, pickChartEvents, weigh, type EventRow } from "./chart-events";

const tokyo = { latitude: 35.68, longitude: 139.69 };
const row = (over: Partial<EventRow>): EventRow => ({
  layer: "quakes",
  name: "x",
  at: 1_000,
  latitude: 35.7,
  longitude: 139.7,
  props: {},
  ...over,
});

describe("map events on the chart (spec 0019 AC-12)", () => {
  it("weighs and labels what is worth a mark", () => {
    expect(weigh(row({ props: { mag: 5.2 } }))).toEqual({ weight: 52, label: "M5.2 quake" });
    expect(weigh(row({ props: { mag: 3.9 } }))).toBeNull();
    expect(
      weigh(row({ layer: "conflict", props: { deaths_best: 12, dyad: "Government of X - IS" } }))
        ?.label,
    ).toBe("12 killed: Government of X - IS");
    expect(
      weigh(row({ layer: "conflict", props: { event_type: "Verbal conflict", articles: 40 } })),
    ).toBeNull();
    expect(
      weigh(
        row({
          layer: "conflict",
          props: { event_type: "Material conflict", articles: 10, actors: "POLICE / GANG" },
        }),
      )?.label,
    ).toBe("Conflict: POLICE / GANG");
    expect(weigh(row({ layer: "disasters", props: { alert: "red", event: "Flood" } }))).toEqual({
      weight: 90,
      label: "RED Flood",
    });
  });

  it("keeps rows near the market inside the window, in time order, with headlines", () => {
    const rows = [
      row({ at: 500, props: { mag: 6 } }), // before the window
      row({ at: 1_500, props: { mag: 4.5 } }),
      row({ at: 1_200, latitude: 43.06, longitude: 141.35, props: { mag: 7 } }), // Sapporo, 833 km
      row({ at: 1_100, layer: "disasters", props: { alert: "orange", event: "Tropical cyclone" } }),
    ];
    const out = pickChartEvents(
      rows,
      tokyo,
      [{ at: 1_300, headline: "Tokyo braces" }],
      1_000,
      2_000,
    );
    expect(out).toEqual([
      { t: 1_100, layer: "disasters", label: "ORANGE Tropical cyclone" },
      { t: 1_300, layer: "news", label: "Tokyo braces" },
      { t: 1_500, layer: "quakes", label: "M4.5 quake" },
    ]);
    // A market without a place marks only its headlines.
    expect(pickChartEvents(rows, null, [], 0, 9_999)).toEqual([]);
    expect(Math.round(distanceKm(35.68, 139.69, 43.06, 141.35))).toBe(833);
  });
});
