import { describe, expect, it } from "vitest";
import type { EventInfo } from "@/features/events/types";
import {
  EVENT_TEMPLATES,
  berlinDate,
  berlinTime,
  placeOf,
  sportsQuery,
  teams,
  validateEvent,
} from "./events";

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
    expect(Object.keys(EVENT_TEMPLATES)).toHaveLength(18);
  });
});

describe("the resolvable feeds of the map (spec 0019 AC-18)", () => {
  it("knows Central European wall clock time", () => {
    expect(berlinTime("2026-09-24", 11, 30)).toBe(1_790_242_200); // 09:30 UTC in summer time
    expect(berlinTime("2026-12-05", 0)).toBe(Date.UTC(2026, 11, 4, 23) / 1000);
    expect(berlinDate(NOW, 1)).toBe("2026-09-24");
  });

  it("a negative price market reads its delivery day and closes before the auction", () => {
    const v = validateEvent(
      { template: "energy_negative", values: { zone: "DE-LU", ahead: "1" } },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params.query).toBe("neg:DE-LU:2026-09-24");
    expect(v.tradingClosesAt).toBe(berlinTime("2026-09-23", 11, 30));
    expect(v.resolveAt).toBe(berlinTime("2026-09-23", 13, 30));
    expect(v.event?.kind).toBe("energy_price");
    // After the auction of today, tomorrow is closed.
    const late = validateEvent(
      { template: "energy_negative", values: { zone: "DE-LU", ahead: "1" } },
      berlinTime("2026-09-23", 12, 0),
      null,
    );
    expect(late.ok).toBe(false);
    expect(placeOf(EVENT_TEMPLATES.energy_negative, null, { zone: "FR" })).toEqual({
      latitude: 48.86,
      longitude: 2.35,
    });
  });

  it("a launch market needs a launch picked on the map and closes 30 minutes before", () => {
    const net = NOW + 2 * 86_400;
    const v = validateEvent(
      {
        template: "launch_liftoff",
        values: {
          launch: "9e24bef7-c44b-4fdc-ba52-68545ce9457e",
          name: "Electron | StriX Launch 13",
          net: String(net),
          lat: "-39.26",
          lon: "177.86",
        },
        horizonDays: 1,
      },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params.query).toBe(
      `launch:9e24bef7-c44b-4fdc-ba52-68545ce9457e:${net + 86_400}`,
    );
    expect(v.tradingClosesAt).toBe(net - 1_800);
    expect(validateEvent({ template: "launch_liftoff", values: {} }, NOW, null).ok).toBe(false);
    expect(placeOf(EVENT_TEMPLATES.launch_liftoff, null, { lat: "-39.26", lon: "177.86" })).toEqual(
      { latitude: -39.26, longitude: 177.86 },
    );
  });

  it("WHO, OFAC, UN and ground stop markets bind their queries", () => {
    const who = validateEvent(
      { template: "who_outbreak", values: { keyword: "Ebola" }, horizonDays: 14 },
      NOW,
      null,
    );
    if (!who.ok) throw new Error(who.error);
    expect(who.binding.params.query).toMatch(/^who:Ebola:\d+\.\.\d+$/);
    expect(
      validateEvent({ template: "who_outbreak", values: { keyword: "x" } }, NOW, null).ok,
    ).toBe(false);
    const ofac = validateEvent(
      { template: "ofac_designations", values: { program: "Russia-related" }, horizonDays: 7 },
      NOW,
      null,
    );
    if (!ofac.ok) throw new Error(ofac.error);
    expect(ofac.binding.params.query).toMatch(/^ofac:Russia-related:\d+\.\.\d+$/);
    const un = validateEvent(
      { template: "un_listings", values: { count: "3" }, horizonDays: 30 },
      NOW,
      null,
    );
    if (!un.ok) throw new Error(un.error);
    expect(un.binding.params).toMatchObject({ comparator: "gte", threshold: 3 });
    const gs = validateEvent(
      { template: "ground_stop", values: { airport: "SFO" }, horizonDays: 3 },
      NOW,
      null,
    );
    if (!gs.ok) throw new Error(gs.error);
    expect(gs.binding.params.query).toMatch(/^gs:SFO:\d+\.\.\d+$/);
    expect(placeOf(EVENT_TEMPLATES.ground_stop, null, { airport: "SFO" })?.latitude).toBeCloseTo(
      37.62,
    );
  });
});

describe("markets on several sources (spec 0019 AC-19)", () => {
  it("a temperature market reads the median at noon UTC and closes an hour before", () => {
    const v = validateEvent(
      { template: "weather_temp", values: { city: "berlin", above: "18" }, horizonDays: 1 },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding).toMatchObject({
      feed_source: "weather",
      params: { query: "temp:52.52,13.405", comparator: "gt", threshold: 1_800 },
    });
    expect(v.resolveAt).toBe(Date.UTC(2026, 8, 24, 12) / 1000);
    expect(v.tradingClosesAt).toBe(v.resolveAt - 3_600);
    expect(
      validateEvent(
        { template: "weather_temp", values: { city: "berlin", above: "99" } },
        NOW,
        null,
      ).ok,
    ).toBe(false);
  });

  it("a conflict days market needs GDELT and UCDP within a day and resolves after UCDP publishes", () => {
    const v = validateEvent(
      { template: "conflict_days", values: { country: "UA", days: "5" }, horizonDays: 7 },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params.query).toMatch(/^days:UA:\d+\.\.\d+:1$/);
    expect(v.binding.params.threshold).toBe(5);
    expect(v.resolveAt - v.tradingClosesAt).toBe(21 * 86_400);
    expect(v.event?.kind).toBe("conflict_count");
  });
});

describe("GPS interference markets (spec 0019 AC-21)", () => {
  it("bind a cell and a share in bps", () => {
    const v = validateEvent(
      {
        template: "gps_jam",
        values: { cell_lat: "33", cell_lon: "35", share: "35" },
        horizonDays: 3,
      },
      NOW,
      null,
    );
    if (!v.ok) throw new Error(v.error);
    expect(v.binding.params.query).toMatch(/^jam:33,35:\d+\.\.\d+$/);
    expect(v.binding.params.threshold).toBe(3_500);
    expect(placeOf(EVENT_TEMPLATES.gps_jam, null, { cell_lat: "33", cell_lon: "35" })).toEqual({
      latitude: 33.5,
      longitude: 35.5,
    });
    expect(
      validateEvent(
        { template: "gps_jam", values: { cell_lat: "33", cell_lon: "35", share: "12" } },
        NOW,
        null,
      ).ok,
    ).toBe(false);
  });
});
