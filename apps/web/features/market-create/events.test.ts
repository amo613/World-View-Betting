import { describe, expect, it } from "vitest";
import type { EventInfo } from "@/features/events/types";
import { EVENT_TEMPLATES, sportsQuery, teams, validateEvent } from "./events";

const NOW = 1_790_150_400; // 2026-09-23T08:00:00Z (04:00 US Eastern)
const match = (over: Partial<EventInfo> = {}): EventInfo => ({
  id: "31",
  kind: "match",
  title: "FC Bayern München vs VfB Stuttgart",
  subject: "1. Fußball-Bundesliga",
  startsAt: NOW + 3 * 86_400,
  endsAt: null,
  latitude: null,
  longitude: null,
  country: "DE",
  status: "scheduled",
  source: "openligadb",
  externalRef: "83160",
  ...over,
});

describe("event templates (spec 0017 AC-1, AC-2, AC-28)", () => {
  it("counts executive orders over Eastern days, early Yes when reached", () => {
    const v = validateEvent(
      { template: "executive_orders", values: { count: "3" }, horizonDays: 3 },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding).toMatchObject({
      feed_source: "executive_orders",
      params: { query: "2026-09-23..2026-09-26", comparator: "gte", threshold: 3 },
    });
    expect(v.tradingClosesAt).toBe(v.resolveAt);
    expect(v.event?.kind).toBe("executive_orders");
    expect(v.event?.deadlineKind).toBe("by_date");
    expect(
      validateEvent(
        { template: "executive_orders", values: { count: "0" }, horizonDays: 3 },
        NOW,
        null,
      ).ok,
    ).toBe(false);
    expect(
      validateEvent(
        { template: "executive_orders", values: { count: "3" }, horizonDays: 2 },
        NOW,
        null,
      ).ok,
    ).toBe(false);
  });

  it("binds a bill to its chamber on Congress.gov", () => {
    const v = validateEvent(
      {
        template: "vote_result",
        values: { bill: "119/HR/3424", chamber: "senate" },
        horizonDays: 30,
      },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params.query).toBe("119/hr/3424:senate");
    expect(v.question).toContain("Will the Senate pass HR 3424 (119th Congress)");
    expect(
      validateEvent(
        { template: "vote_result", values: { bill: "hr 3424", chamber: "house" }, horizonDays: 30 },
        NOW,
        null,
      ).ok,
    ).toBe(false);
  });

  it("takes the first poll after today in tenths of a percent", () => {
    const v = validateEvent(
      {
        template: "poll_threshold",
        values: { institute: "5", party: "7", share: "30" },
        horizonDays: 14,
      },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params).toMatchObject({
      query: "parliament=0;institute=5;party=7;after=2026-09-23;until=2026-10-07",
      threshold: 300,
    });
    expect(v.question).toBe("Will the next INSA Bundestag poll show AfD at 30.0 % or more?");
    expect(v.event?.rulesText).toContain("published");
    expect(
      validateEvent(
        {
          template: "poll_threshold",
          values: { institute: "5", party: "7", share: "30.3" },
          horizonDays: 14,
        },
        NOW,
        null,
      ).ok,
    ).toBe(false);
  });

  it("a Bundesliga match has three outcomes on the goal difference and closes 5 minutes before kickoff", () => {
    const e = match();
    const v = validateEvent({ template: "sports_result", values: {}, eventId: e.id }, NOW, e);
    if (!v.ok) throw new Error(v.error);
    expect(v.outcomes).toEqual(["VfB Stuttgart win", "Draw", "FC Bayern München win"]);
    expect(v.binding.params).toMatchObject({
      query: "openligadb:83160",
      buckets: [{ hi: 0 }, { lo: 0, hi: 1 }, { lo: 1 }],
    });
    expect(v.tradingClosesAt).toBe(e.startsAt - 300);
    expect(v.resolveAt).toBe(e.startsAt + 7_200);
    expect(v.event?.cancelRule).toBe("void");
    // Baseball has no draws: two outcomes.
    const mlb = validateEvent(
      { template: "sports_result", values: {}, eventId: "32" },
      NOW,
      match({
        source: "mlb",
        externalRef: "824223",
        title: "Washington Nationals at Detroit Tigers",
      }),
    );
    expect(mlb.ok && mlb.outcomes).toEqual(["Washington Nationals win", "Detroit Tigers win"]);
    expect(validateEvent({ template: "sports_result", values: {} }, NOW, null).ok).toBe(false);
    expect(
      validateEvent({ template: "sports_result", values: {} }, NOW, match({ startsAt: NOW + 600 }))
        .ok,
    ).toBe(false);
  });

  it("a CPI market reads the month before its release", () => {
    const release = match({
      kind: "data_release",
      title: "US CPI release",
      source: "fred",
      externalRef: "10:2026-10-14",
      startsAt: 1_791_981_000,
    });
    const v = validateEvent(
      { template: "econ_release", values: { yoy: "3.0" }, eventId: "40" },
      NOW,
      release,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params).toMatchObject({ query: "CUUR0000SA0:yoy:2026-09", threshold: 30 });
    expect(v.question).toBe("Will US CPI for September 2026 be 3.0 % or higher year over year?");
    expect(v.resolveAt).toBe(release.startsAt);
  });

  it("storms, Kp and attention marks bind their queries; stars count once first observed", () => {
    const storm = validateEvent(
      { template: "hazard_storm", values: { storm: "Polo", category: "5" }, horizonDays: 7 },
      NOW,
      null,
    );
    expect(storm.ok && storm.binding.params.query).toBe("storm:polo");
    const kp = validateEvent(
      { template: "hazard_kp", values: { kp: "7" }, horizonDays: 7 },
      NOW,
      null,
    );
    expect(kp.ok && kp.binding.params.threshold).toBe(700);
    const stars = validateEvent(
      {
        template: "attention_stars",
        values: { repo: "rust-lang/rust", stars: "130000" },
        horizonDays: 30,
      },
      NOW,
      null,
    );
    expect(stars.ok && stars.binding.params).toMatchObject({
      query: "github:rust-lang/rust",
      first_observed: true,
    });
    const views = validateEvent(
      {
        template: "attention_views",
        values: { article: "Donald Trump", views: "50000" },
        horizonDays: 1,
      },
      NOW,
      null,
    );
    expect(views.ok && views.binding.params.query).toBe("wiki:en.wikipedia/Donald_Trump:20260924");
    expect(
      validateEvent(
        { template: "hazard_storm", values: { storm: "x;drop", category: "3" }, horizonDays: 7 },
        NOW,
        null,
      ).ok,
    ).toBe(false);
  });

  it("reads team names and match queries from each source", () => {
    expect(teams("Atlanta Falcons at Green Bay Packers")).toEqual([
      "Atlanta Falcons",
      "Green Bay Packers",
    ]);
    expect(teams("FC Bayern München vs VfB Stuttgart")).toEqual([
      "VfB Stuttgart",
      "FC Bayern München",
    ]);
    expect(
      sportsQuery({
        startsAt: 1_790_294_400,
        source: "espn",
        externalRef: "football/nfl:401872948",
      })?.query,
    ).toBe("espn:football/nfl:401872948:20260925");
    expect(sportsQuery({ startsAt: 1_790_294_400, source: "admin", externalRef: "x" })).toBeNull();
    expect(Object.keys(EVENT_TEMPLATES)).toHaveLength(9);
  });
});
