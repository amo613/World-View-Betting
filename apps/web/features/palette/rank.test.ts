import { describe, expect, it } from "vitest";
import { COUNTRY_CODES, countryItems, rank, score, type Item } from "./rank";

const item = (kind: Item["kind"], label: string, keywords?: string): Item => ({
  kind,
  id: label,
  label,
  keywords,
});

describe("command palette ranking (spec 0019 AC-31)", () => {
  const items = [
    item("action", "Open Leaderboard"),
    item("market", "Will Kyiv lose power before Friday?"),
    item("market", "Kyiv grid outage over 6 hours?"),
    item("country", "Ukraine", "UA"),
    item("country", "Türkei", "Turkey TR"),
    item("layer", "Earthquakes"),
  ];

  it("needs every word and ignores accents and case", () => {
    expect(score(items[1]!, "kyiv friday")).toBeGreaterThan(0);
    expect(score(items[1]!, "kyiv monday")).toBe(0);
    expect(rank(items, "turkei").map((i) => i.label)).toEqual(["Türkei"]);
    expect(rank(items, "turkey").map((i) => i.label)).toEqual(["Türkei"]);
    expect(rank(items, "ua").map((i) => i.label)).toEqual(["Ukraine"]);
  });

  it("ranks a label start above a word inside", () => {
    expect(rank(items, "kyiv").map((i) => i.label)).toEqual([
      "Kyiv grid outage over 6 hours?",
      "Will Kyiv lose power before Friday?",
    ]);
    expect(rank(items, "quake").map((i) => i.label)).toEqual(["Earthquakes"]);
  });

  it("keeps the given order for an empty query, up to the limit", () => {
    expect(rank(items, "  ", 2).map((i) => i.kind)).toEqual(["action", "market"]);
  });

  it("lists the countries in the chosen language", () => {
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
    const de = countryItems("de");
    expect(de.find((c) => c.id === "DE")?.label).toBe("Deutschland");
    expect(rank(de, "germany").map((c) => c.id)).toEqual(["DE"]);
    expect(countryItems("en").find((c) => c.id === "UA")?.label).toBe("Ukraine");
  });
});
