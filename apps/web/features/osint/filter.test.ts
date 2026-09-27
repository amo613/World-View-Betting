import { describe, expect, it } from "vitest";
import { DEFAULT_LIMIT, parseEventFilter } from "./filter";

describe("the OSINT event filter (spec 0021 API surface)", () => {
  it("defaults to everything, fifty at a time", () => {
    const f = parseEventFilter({});
    expect(f).toEqual({
      ok: true,
      value: {
        category: null,
        camp: null,
        status: null,
        minScore: null,
        minImportance: null,
        country: null,
        sinceHours: null,
        limit: DEFAULT_LIMIT,
        before: null,
      },
    });
  });

  it("reads query strings and MCP numbers alike", () => {
    const f = parseEventFilter({
      category: "finance",
      camp: "us_government",
      status: "confirmed",
      minScore: "0.5",
      minImportance: 0.5,
      country: "ua",
      sinceHours: "24",
      limit: 20,
      before: "1790000000.123456:77",
    });
    expect(f.ok && f.value).toEqual({
      category: "finance",
      camp: "us_government",
      status: "confirmed",
      minScore: 0.5,
      minImportance: 0.5,
      country: "UA",
      sinceHours: 24,
      limit: 20,
      before: { at: "1790000000.123456", id: "77" },
    });
  });

  it("refuses values outside the enums and ranges", () => {
    for (const bad of [
      { category: "sports" },
      { camp: "martians" },
      { status: "rumour" },
      { minScore: "2" },
      { minImportance: "-0.1" },
      { country: "Ukraine" },
      { sinceHours: "0" },
      { sinceHours: "721" },
      { limit: "101" },
      { limit: "2.5" },
      { before: "yesterday" },
      { before: "17:ab" },
    ])
      expect(parseEventFilter(bad).ok, JSON.stringify(bad)).toBe(false);
  });
});
