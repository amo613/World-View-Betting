// The map budget follows the layer registry (spec 0020 AC-14, AC-27): the count is
// exactly what the map can fetch, so a new layer raises the budget by itself.
import { describe, expect, it } from "vitest";
import { MAP_MOVES_PER_MINUTE, MAP_TABS, classRules, mapBudget } from "@gev/domain/protection";
import { LAYERS } from "@/features/map/registry";
import { fetchableDynamicLayers } from "@/features/map/useLiveLayerData";
import { MAP_LAYER_COUNT } from "./map-count";

describe("map budget", () => {
  it("counts every fetchable layer plus track and instability", () => {
    const all = new Set(LAYERS.map((l) => l.id));
    expect(MAP_LAYER_COUNT).toBe(fetchableDynamicLayers(all).length + 2);
  });

  it("is count × moves × tabs for every subject, three times the load profile peak", () => {
    const budget = mapBudget(MAP_LAYER_COUNT);
    expect(budget).toBe(MAP_LAYER_COUNT * MAP_MOVES_PER_MINUTE * MAP_TABS);
    // The load profile's peak (487 per minute, 2026-09-27) times 3 fits.
    expect(budget).toBeGreaterThanOrEqual(3 * 487);
    const [rule] = classRules("map", MAP_LAYER_COUNT);
    expect(rule).toMatchObject({ perUser: budget, perVisitorIp: budget });
  });
});
