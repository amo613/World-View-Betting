// Price markets from a quote pin (spec 0016 market sources): the draft binds to
// the `quotes` source by symbol and its threshold sits around the live price.
import { describe, expect, it } from "vitest";
import { canCreateMarket, draftFromEvent, priceThreshold, renderTitle } from "./prefill";
import type { ClickedFeature } from "../map/fusion";

describe("priceThreshold", () => {
  it("keeps the threshold within 5 % of the live price, stepped by magnitude", () => {
    expect(priceThreshold(227.4)).toEqual({ min: 217, max: 238, step: 1, default: 227, unit: "$" });
    expect(priceThreshold(86_310.66)).toEqual({
      min: 82_000,
      max: 90_600,
      step: 100,
      default: 86_300,
      unit: "$",
    });
    const small = priceThreshold(0.42);
    expect(small.step).toBe(0.001);
    expect(small.default).toBeCloseTo(0.42);
  });
});

describe("a quote pin drafts a price market", () => {
  const pin: ClickedFeature = {
    layerId: "quotes",
    name: "NVDA 227.4",
    longitude: -73.98,
    latitude: 40.75,
    isBin: false,
    meta: { symbol: "NVDA", name: "NVIDIA", price: 227.4, kind: "stock", instrument_id: "12" },
  };

  it("binds to the quotes source by symbol with the price as the threshold", () => {
    expect(canCreateMarket("quotes")).toBe(true);
    const draft = draftFromEvent(pin);
    expect(draft.feedSource).toBe("quotes");
    expect(draft.bindingKey).toBe("NVDA");
    expect(draft.sourceEventName).toBe("NVDA");
    expect(draft.metric).toBe("price");
    expect(draft.params[0]).toMatchObject({
      key: "threshold",
      value: 227,
      min: 217,
      max: 238,
      unit: "$",
    });
    expect(draft.sourceLabel).toBe("NVIDIA");
    const title = renderTitle(draft, { threshold: 230 }, draft.horizonOptionsSecs[1]!);
    expect(title).toContain("NVDA");
    expect(title).toContain("$230");
  });
});
