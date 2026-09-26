import { describe, expect, it } from "vitest";
import { LAYERS } from "@/features/map/registry";
import { PRESETS } from "@/features/map/layer-icons";
import { FILTERS, SORTS } from "@/features/markets/list";
import { KEYS, LAYER_DE, initialLang, layerName, raw, translate, type Key } from "./dict";

const slots = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("the interface in two languages (spec 0019 AC-31)", () => {
  it("has every string in both languages with the same values", () => {
    for (const key of KEYS) {
      const { en, de } = raw(key);
      expect(en.trim(), key).not.toBe("");
      expect(de.trim(), key).not.toBe("");
      expect(slots(de), key).toEqual(slots(en));
    }
  });

  it("names every layer, preset, filter and sort", () => {
    for (const l of LAYERS) expect(LAYER_DE[l.id], l.id).toBeTruthy();
    const keys = new Set<string>(KEYS);
    for (const p of PRESETS) expect(keys.has(`preset.${p.label}`), p.label).toBe(true);
    for (const f of FILTERS) expect(keys.has(`filter.${f.id}`), f.id).toBe(true);
    for (const s of SORTS) expect(keys.has(`sort.${s.id}`), s.id).toBe(true);
    expect(layerName({ id: "quakes", label: "Earthquakes" }, "de")).toBe("Erdbeben");
    expect(layerName({ id: "quakes", label: "Earthquakes" }, "en")).toBe("Earthquakes");
  });

  it("fills values and keeps unknown ones", () => {
    expect(translate("de", "status.feedsStale", { live: 11, stale: 1 })).toBe(
      "11 Feeds live · 1 veraltet",
    );
    expect(translate("en", "markets.open", {})).toBe("{n} open");
    expect(translate("en", "nav.markets" as Key)).toBe("Markets");
  });

  it("starts from the stored choice, else the browser", () => {
    expect(initialLang("de", "en-US")).toBe("de");
    expect(initialLang(null, "de-AT")).toBe("de");
    expect(initialLang("fr", "en-GB")).toBe("en");
    expect(initialLang(null, undefined)).toBe("en");
  });
});
