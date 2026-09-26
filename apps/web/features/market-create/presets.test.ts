import { describe, expect, it } from "vitest";
import type { ClickedFeature } from "../map/fusion";
import { eventPreset } from "./presets";

const at = (layerId: ClickedFeature["layerId"], meta: Record<string, string | number | null>) =>
  ({ layerId, name: "x", latitude: 10, longitude: 20, meta }) as unknown as ClickedFeature;

describe("map points open their event template (spec 0019 AC-18)", () => {
  it("asks one step past the current state", () => {
    expect(eventPreset(at("cyclones", { storm: "Polo", category: 4 }))).toEqual({
      template: "hazard_storm",
      values: { storm: "Polo", category: "5" },
    });
    expect(eventPreset(at("cyclones", { storm: "Fay", category: null }))?.values.category).toBe(
      "1",
    );
    expect(eventPreset(at("aurora", { kp: 2.33 }))?.values.kp).toBe("4");
    expect(eventPreset(at("aurora", { kp: 8.7 }))?.values.kp).toBe("9");
  });

  it("carries the subject of each feed", () => {
    expect(eventPreset(at("power_prices", { zone: "DE-LU" }))?.values).toEqual({
      zone: "DE-LU",
      ahead: "1",
    });
    expect(
      eventPreset(
        at("launches", {
          launch_id: "9e24bef7-c44b-4fdc-ba52-68545ce9457e",
          net: "2026-09-28T00:00:00Z",
        }),
      )?.values,
    ).toMatchObject({
      launch: "9e24bef7-c44b-4fdc-ba52-68545ce9457e",
      net: "1790553600",
      lat: "10.0000",
    });
    expect(
      eventPreset(at("outbreaks", { place: "Uganda", disease: "Ebola" }))?.values.keyword,
    ).toBe("Uganda");
    expect(
      eventPreset(at("sanctions", { action: "Iran-related Designations" }))?.values.program,
    ).toBe("Iran-related");
    expect(eventPreset(at("ground_stops", { airport: "SFO" }))?.template).toBe("ground_stop");
    expect(eventPreset(at("gps_jam", { cell: "33,35", share_pct: 30 }))?.values).toEqual({
      cell_lat: "33",
      cell_lon: "35",
      share: "35",
    });
    expect(eventPreset(at("quakes", { mag: 5 }))).toBeNull();
  });
});
