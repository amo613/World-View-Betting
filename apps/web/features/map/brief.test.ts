import { describe, expect, it } from "vitest";
import {
  briefShareUrl,
  builtLabel,
  isEmptyEconomy,
  isEmptyHazards,
  isEmptySecurity,
  ucdpTrendLine,
  updatedLabel,
  type BriefUcdp,
} from "./brief";

const NOW = Date.parse("2026-09-22T16:00:00Z");
const UCDP: BriefUcdp = {
  events_90d: 5,
  deaths_90d: 100,
  by_type: {
    state_based: { events: 3, deaths: 65 },
    non_state: { events: 1, deaths: 5 },
    one_sided: { events: 1, deaths: 30 },
  },
  deaths_prev_90d: 50,
  change_pct: 100,
  trend: "rising",
  top_conflicts: [{ name: "Sudan: Government", deaths: 65 }],
  latest: [],
  observed_at: null,
};
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();

describe("country brief presentation rules (spec 0016 AC-14, AC-14a)", () => {
  it("each section's freshness comes from its own observed_at; the header from computed_at", () => {
    expect(updatedLabel(ago(3 * 3600), NOW), "fires job three hours stale").toBe("updated 3 h ago");
    expect(builtLabel(ago(120), NOW)).toBe("brief built 2 min ago");
    expect(updatedLabel(ago(30), NOW)).toBe("updated just now");
    expect(updatedLabel(ago(2 * 86_400 + 5), NOW)).toBe("updated 2 d ago");
    expect(updatedLabel(null, NOW), "no observation at all").toBeNull();
    expect(updatedLabel("garbage", NOW)).toBeNull();
  });

  it("empty sections are detected so the panel can say 'no data yet'", () => {
    expect(
      isEmptyHazards({
        quakes_7d: 0,
        fires_24h: 0,
        volcanoes_active: 0,
        storms_active: 0,
        air_quality_worst: null,
        observed_at: null,
      }),
    ).toBe(true);
    expect(
      isEmptyHazards({
        quakes_7d: 0,
        fires_24h: 118,
        volcanoes_active: 0,
        storms_active: 0,
        air_quality_worst: null,
        observed_at: null,
      }),
    ).toBe(false);
    expect(
      isEmptySecurity({
        conflict_events_7d: 0,
        conflict_events_24h: 0,
        bases: 0,
        nuclear: 0,
        chokepoints_nearby: 0,
        observed_at: null,
      }),
    ).toBe(true);
    expect(
      isEmptySecurity({
        conflict_events_7d: 41,
        conflict_events_24h: 3,
        bases: 2,
        nuclear: 0,
        chokepoints_nearby: 0,
        observed_at: null,
      }),
    ).toBe(false);
    // UCDP figures alone make the conflict block worth showing (spec 0017 AC-30).
    expect(
      isEmptySecurity({
        conflict_events_7d: 0,
        conflict_events_24h: 0,
        bases: 0,
        nuclear: 0,
        chokepoints_nearby: 0,
        observed_at: null,
        ucdp: UCDP,
      }),
    ).toBe(false);
    expect(
      isEmptySecurity({
        conflict_events_7d: 0,
        conflict_events_24h: 0,
        bases: 0,
        nuclear: 0,
        chokepoints_nearby: 0,
        observed_at: null,
        ucdp: null,
      }),
    ).toBe(true);
    expect(
      isEmptyEconomy({
        population: null,
        gdp_md: null,
        income_group: null,
        economy: null,
        continent: null,
        subregion: null,
        observed_at: null,
      }),
    ).toBe(true);
  });

  it("the share link deep links the country", () => {
    expect(briefShareUrl("https://gev.example", "NE")).toBe("https://gev.example/?country=NE");
  });

  it("the UCDP deaths trend reads as one plain line", () => {
    expect(ucdpTrendLine(UCDP)).toBe("100 deaths (up 100 % on the 90 days before)");
    expect(ucdpTrendLine({ ...UCDP, deaths_90d: 1, change_pct: -50, trend: "falling" })).toBe(
      "1 death (down 50 % on the 90 days before)",
    );
    expect(ucdpTrendLine({ ...UCDP, change_pct: null, trend: "new" })).toBe(
      "100 deaths (none in the 90 days before)",
    );
    expect(ucdpTrendLine({ ...UCDP, deaths_90d: 1200, change_pct: 0, trend: "steady" })).toBe(
      "1,200 deaths (as many as the 90 days before)",
    );
  });
});
