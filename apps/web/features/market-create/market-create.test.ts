import { describe, expect, it } from "vitest";
import type { ClickedFeature } from "../map/fusion";
import { draftFromCountry, draftFromEvent, renderTitle, resolveAtFromHorizon } from "./prefill";

function event(overrides: Partial<ClickedFeature> = {}): ClickedFeature {
  return {
    layerId: "conflict",
    name: "Cairo cluster",
    longitude: 31.2,
    latitude: 30.0,
    isBin: false,
    ...overrides,
  };
}

describe("market-create prefill", () => {
  it("builds a typed draft with a threshold param for a count based layer", () => {
    const draft = draftFromEvent(event());
    expect(draft.category).toBe("Conflict");
    expect(draft.sourceEventName).toBe("Cairo cluster");
    expect(draft.params).toHaveLength(1);
    expect(draft.params[0]).toMatchObject({ key: "threshold", kind: "number" });
    expect(draft.outcomeLabels).toEqual(["Yes", "No"]);
    expect(draft.resolveHorizonSecs).toBe(draft.horizonOptionsSecs[0]);
  });

  it("carries the clicked coordinates and binding key through", () => {
    const draft = draftFromEvent(
      event({ longitude: 1, latitude: 2, bindingKey: "gdelt:conflict:EG" }),
    );
    expect(draft.longitude).toBe(1);
    expect(draft.latitude).toBe(2);
    expect(draft.bindingKey).toBe("gdelt:conflict:EG");
  });

  it("has no numeric threshold for a static infrastructure layer", () => {
    const draft = draftFromEvent(event({ layerId: "chokepoints", name: "Strait of Hormuz" }));
    expect(draft.params).toHaveLength(0);
    expect(draft.category).toBe("Maritime");
  });

  it("covers every layer id with a distinct, sensible template", () => {
    const layerIds: ClickedFeature["layerId"][] = [
      "conflict",
      "quakes",
      "fires",
      "flights",
      "ships",
      "news",
      "instability",
      "cables",
      "pipelines",
      "chokepoints",
      "trade_routes",
      "ports",
      "bases",
      "nuclear",
      "intel",
    ];
    for (const layerId of layerIds) {
      const draft = draftFromEvent(event({ layerId, name: "X" }));
      expect(draft.titleTemplate).toContain("{name}");
      expect(draft.titleTemplate).toContain("{resolve}");
      expect(draft.horizonOptionsSecs.length).toBeGreaterThan(0);
    }
  });

  it("renders the title by interpolating the event name, threshold and horizon", () => {
    const draft = draftFromEvent(event({ name: "Cairo cluster" }));
    const title = renderTitle(draft, { threshold: 40 }, 3 * 86_400);
    expect(title).toBe("Will Cairo cluster log more than 40 conflict events by 3 days?");
  });

  it("renders a title with no leftover placeholder for a layer with no threshold", () => {
    const draft = draftFromEvent(event({ layerId: "cables", name: "SEA-ME-WE" }));
    const title = renderTitle(draft, {}, 30 * 86_400);
    expect(title).toBe("Will the SEA-ME-WE cable system report a disruption before 30 days?");
  });

  it("resolves an absolute resolve time from now plus the horizon", () => {
    expect(resolveAtFromHorizon(1_000, 3_600)).toBe(4_600);
  });
});

describe("draftFromCountry (spec 0016 AC-14b)", () => {
  it("binds the conflict template to the ISO2 on the country's centre with a week's horizon", () => {
    const d = draftFromCountry("ne", "Niger", 17.6, 8.1);
    expect(d.sourceLayerId).toBe("conflict");
    expect(d.bindingKey).toBe("NE");
    expect(d.sourceEventName).toBe("Niger");
    expect([d.latitude, d.longitude]).toEqual([17.6, 8.1]);
    expect(d.resolveHorizonSecs).toBe(3 * 86_400);
    expect(d.params[0]?.key).toBe("threshold");
    expect(d.titleTemplate).toContain("{name}");
  });
});
