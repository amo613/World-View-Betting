// The event market templates beyond Truth Social and speeches (spec 0017 AC-1): each
// is bound to a live engine adapter (apps/engine/src/sources) by a query in the
// adapter's own grammar, and resolves by proposal under the rules stored with it.
// Typed fields only; the server validates again (features/market-create/db.ts).
// Pure, no I/O.
//
// Adapter queries:
//   executive_orders  "YYYY-MM-DD..YYYY-MM-DD"            orders signed in the range
//   congress_gov      "119/hr/3424:house"                  1 once passed in the chamber
//   dawum             "parliament=0;institute=5;party=7;after=YYYY-MM-DD;until=YYYY-MM-DD"  share in tenths
//   sports            "openligadb:<id>", "espn:<path>:<id>:<YYYYMMDD>", "mlb:<id>:<day>", "nhl:<id>:<day>"
//   bls               "CUUR0000SA0:yoy:YYYY-MM"            CPI change in tenths of a percent
//   hazards           "storm:<name>" (category), "kp:<start>..<end>" (Kp in hundredths)
//   attention         "wiki:<project>/<Article>:<YYYYMMDD>", "github:<owner>/<repo>"
//   energy_price      "neg:<zone>:<YYYY-MM-DD>"            negative quarter hours of a delivery day
//   launch            "launch:<id>:<deadline>"              1 once it lifted off by the deadline
//   outbreak          "who:<keyword>:<start>..<end>"       WHO outbreak reports naming it
//   sanctions         "ofac:<program>:<start>..<end>", "un:<start>..<end>"  designations, UN entries
//   ground_stop       "gs:<airport>:<start>..<end>"        logged hours with an FAA ground stop
//   weather           "temp:<lat>,<lon>"                   centi °C, the median of three sources
//   conflict_days     "days:<ISO2>:<start>..<end>:<tol>"   conflict days GDELT and UCDP agree on
//   gps_jam           "jam:<lat>,<lon>:<start>..<end>"     the highest hourly degraded share (bps)
import { EVENT_CLOSE_BUFFER_SECS, type EventInfo } from "@/features/events/types";
import {
  easternDay,
  easternDayLabel,
  type Binding,
  type Bucket,
  type EventRules,
  type Validation,
} from "./oracle";

const DAY = 86_400;
/** The engine opens a market only with at least 10 minutes of trading left. */
const MIN_TRADING_SECS = 600;

export type EventTemplateId =
  | "executive_orders"
  | "vote_result"
  | "poll_threshold"
  | "sports_result"
  | "econ_release"
  | "hazard_storm"
  | "hazard_kp"
  | "attention_views"
  | "attention_stars"
  | "energy_negative"
  | "launch_liftoff"
  | "who_outbreak"
  | "ofac_designations"
  | "un_listings"
  | "ground_stop"
  | "weather_temp"
  | "conflict_days"
  | "gps_jam";

export type EventKind =
  | "executive_orders"
  | "vote_result"
  | "poll_threshold"
  | "sports_result"
  | "econ_release"
  | "hazard"
  | "attention"
  | "energy_price"
  | "launch"
  | "outbreak"
  | "sanctions"
  | "ground_stop"
  | "weather"
  | "conflict_count"
  | "gps_jam";

export interface Field {
  key: string;
  label: string;
  /** hidden: set by a map preset (a launch id), never typed. */
  type: "text" | "number" | "choice" | "hidden";
  /** choice: value and label. */
  options?: { value: string; label: string }[];
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface EventInput {
  template: EventTemplateId;
  values: Record<string, string>;
  /** When the market is decided (by_date templates): 1, 3, 7, 14, 30 or 60 days. */
  horizonDays?: number;
  eventId?: string;
}

export interface EventTemplate {
  title: string;
  category: string;
  kind: EventKind;
  fields: Field[];
  /** A template on a scheduled event of this kind (a match, a data release). */
  eventKind?: "match" | "data_release";
  horizonsDays?: number[];
  /** Where the market sits on the map without an event place: a capital, or none (the world list). */
  place: { latitude: number; longitude: number } | null;
  /** A place from the typed values (a zone, an airport, a clicked map point). */
  placeOf?: (v: Record<string, string>) => { latitude: number; longitude: number } | null;
  build: (
    v: Record<string, string>,
    nowS: number,
    horizonDays: number,
    event: EventInfo | null,
  ) => Validation;
}

const WASHINGTON = { latitude: 38.8977, longitude: -77.0365 };
const BERLIN = { latitude: 52.5186, longitude: 13.3762 };
/** A country's capital for an event without its own place. */
export const CAPITALS: Record<string, { latitude: number; longitude: number }> = {
  US: WASHINGTON,
  DE: BERLIN,
};

// The polling institutes and parties of DAWUM's catalog (the ids its surveys use).
export const INSTITUTES = [
  { value: "5", label: "INSA" },
  { value: "2", label: "Forsa" },
  { value: "6", label: "Forschungsgruppe Wahlen" },
  { value: "9", label: "Allensbach" },
  { value: "16", label: "Civey" },
];
export const PARTIES = [
  { value: "7", label: "AfD" },
  { value: "1", label: "CDU/CSU" },
  { value: "2", label: "SPD" },
  { value: "4", label: "Grüne" },
  { value: "5", label: "Die Linke" },
  { value: "3", label: "FDP" },
  { value: "23", label: "BSW" },
];

const pct1 = (tenths: number) => `${(tenths / 10).toFixed(1)} %`;
const fail = (error: string): Validation => ({ ok: false, error });
const eventRules = (
  kind: EventKind,
  rulesText: string,
  deadlineKind: "by_date" | "scheduled_event",
  cancelRule: "resolve_no" | "void",
): EventRules => ({
  kind,
  deadlineKind,
  cancelRule,
  rulesText,
});
const CHALLENGE =
  "The result is proposed with its evidence, and a 2 hour challenge window follows in which position holders can dispute it; the admin decides disputes.";

const BERLIN_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Berlin",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** The UTC instant of a Central European wall clock time (summer time included). */
export function berlinTime(day: string, hour: number, minute = 0): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, hour, minute) / 1000;
  const offset = (t: number) => {
    const p = BERLIN_CLOCK.formatToParts(new Date(t * 1000));
    const g = (k: Intl.DateTimeFormatPartTypes) => Number(p.find((x) => x.type === k)?.value ?? 0);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) / 1000 - t;
  };
  return guess - offset(guess - offset(guess));
}

/** The Central European date (YYYY-MM-DD) `days` after the one holding `ts`. */
export function berlinDate(ts: number, days = 0): string {
  const p = BERLIN_CLOCK.formatToParts(new Date(ts * 1000));
  const g = (k: Intl.DateTimeFormatPartTypes) => Number(p.find((x) => x.type === k)?.value ?? 0);
  return new Date(Date.UTC(g("year"), g("month") - 1, g("day") + days)).toISOString().slice(0, 10);
}

/** The day ahead bidding zones with a market (apps/engine/src/sources/energy.rs ZONES). */
export const POWER_ZONES: { value: string; label: string; latitude: number; longitude: number }[] =
  [
    { value: "DE-LU", label: "Germany and Luxembourg", latitude: 50.11, longitude: 8.68 },
    { value: "FR", label: "France", latitude: 48.86, longitude: 2.35 },
    { value: "NL", label: "Netherlands", latitude: 52.37, longitude: 4.9 },
    { value: "BE", label: "Belgium", latitude: 50.85, longitude: 4.35 },
    { value: "AT", label: "Austria", latitude: 48.21, longitude: 16.37 },
    { value: "CH", label: "Switzerland", latitude: 47.38, longitude: 8.54 },
    { value: "PL", label: "Poland", latitude: 52.23, longitude: 21.01 },
    { value: "CZ", label: "Czechia", latitude: 50.08, longitude: 14.44 },
    { value: "DK1", label: "West Denmark", latitude: 56.16, longitude: 10.2 },
    { value: "ES", label: "Spain", latitude: 40.42, longitude: -3.7 },
    { value: "IT-North", label: "North Italy", latitude: 45.46, longitude: 9.19 },
    { value: "HU", label: "Hungary", latitude: 47.5, longitude: 19.04 },
  ];

/** The airports the ground stop layer draws (apps/engine/src/sources/ground_stops.rs). */
export const AIRPORTS: { value: string; label: string; latitude: number; longitude: number }[] = [
  ["ATL", "Atlanta", 33.6407, -84.4277],
  ["LAX", "Los Angeles", 33.9416, -118.4085],
  ["ORD", "Chicago O'Hare", 41.9742, -87.9073],
  ["DFW", "Dallas Fort Worth", 32.8998, -97.0403],
  ["DEN", "Denver", 39.8561, -104.6737],
  ["JFK", "New York JFK", 40.6413, -73.7781],
  ["SFO", "San Francisco", 37.6213, -122.379],
  ["SEA", "Seattle Tacoma", 47.4502, -122.3088],
  ["LAS", "Las Vegas", 36.084, -115.1537],
  ["MCO", "Orlando", 28.4312, -81.3081],
  ["EWR", "Newark", 40.6895, -74.1745],
  ["CLT", "Charlotte", 35.2144, -80.9473],
  ["PHX", "Phoenix", 33.4342, -112.0116],
  ["IAH", "Houston Intercontinental", 29.9902, -95.3368],
  ["MIA", "Miami", 25.7959, -80.287],
  ["BOS", "Boston", 42.3656, -71.0096],
  ["MSP", "Minneapolis", 44.8848, -93.2223],
  ["DTW", "Detroit", 42.2162, -83.3554],
  ["PHL", "Philadelphia", 39.8744, -75.2424],
  ["LGA", "New York LaGuardia", 40.7769, -73.874],
  ["BWI", "Baltimore", 39.1754, -76.6683],
  ["SLC", "Salt Lake City", 40.7899, -111.9791],
  ["IAD", "Washington Dulles", 38.9531, -77.4565],
  ["DCA", "Washington National", 38.8512, -77.0402],
].map(([value, label, latitude, longitude]) => ({
  value: value as string,
  label: `${label as string} (${value as string})`,
  latitude: latitude as number,
  longitude: longitude as number,
}));

/** The OFAC programs offered (a title part must name one: "Russia-related Designations"). */
export const OFAC_PROGRAMS: { value: string; label: string }[] = [
  "Russia-related",
  "Iran-related",
  "Counter Terrorism",
  "Venezuela-related",
  "North Korea",
  "Cyber-related",
  "Global Magnitsky",
  "Counter Narcotics",
  "Sudan-related",
  "Burma-related",
].map((p) => ({ value: p, label: p }));

const UN_HQ = { latitude: 40.7489, longitude: -73.968 };

/** Cities with a temperature market (spec 0019 AC-19): NWS joins in the US ones. */
export const CITIES: { value: string; label: string; latitude: number; longitude: number }[] = [
  ["new-york", "New York", 40.7128, -74.006],
  ["chicago", "Chicago", 41.8781, -87.6298],
  ["los-angeles", "Los Angeles", 34.0522, -118.2437],
  ["miami", "Miami", 25.7617, -80.1918],
  ["london", "London", 51.5074, -0.1278],
  ["paris", "Paris", 48.8566, 2.3522],
  ["berlin", "Berlin", 52.52, 13.405],
  ["madrid", "Madrid", 40.4168, -3.7038],
  ["rome", "Rome", 41.9028, 12.4964],
  ["tokyo", "Tokyo", 35.6762, 139.6503],
  ["delhi", "New Delhi", 28.6139, 77.209],
  ["dubai", "Dubai", 25.2048, 55.2708],
  ["sydney", "Sydney", -33.8688, 151.2093],
  ["sao-paulo", "São Paulo", -23.5505, -46.6333],
  ["cairo", "Cairo", 30.0444, 31.2357],
  ["moscow", "Moscow", 55.7558, 37.6173],
].map(([value, label, latitude, longitude]) => ({
  value: value as string,
  label: label as string,
  latitude: latitude as number,
  longitude: longitude as number,
}));

/** Countries with a conflict days market, at their capital. */
export const CONFLICT_COUNTRIES: {
  value: string;
  label: string;
  latitude: number;
  longitude: number;
}[] = [
  ["UA", "Ukraine", 50.45, 30.52],
  ["RU", "Russia", 55.76, 37.62],
  ["SD", "Sudan", 15.5, 32.56],
  ["SY", "Syria", 33.51, 36.28],
  ["IL", "Israel", 31.77, 35.21],
  ["PS", "Palestine", 31.9, 35.2],
  ["LB", "Lebanon", 33.89, 35.5],
  ["YE", "Yemen", 15.37, 44.19],
  ["MM", "Myanmar", 19.76, 96.08],
  ["CD", "DR Congo", -4.32, 15.31],
  ["SO", "Somalia", 2.05, 45.32],
  ["ML", "Mali", 12.64, -8.0],
  ["BF", "Burkina Faso", 12.37, -1.52],
  ["NG", "Nigeria", 9.08, 7.4],
  ["ET", "Ethiopia", 9.03, 38.74],
  ["PK", "Pakistan", 33.68, 73.05],
  ["AF", "Afghanistan", 34.56, 69.21],
  ["IQ", "Iraq", 33.31, 44.36],
  ["HT", "Haiti", 18.59, -72.31],
  ["MX", "Mexico", 19.43, -99.13],
  ["CO", "Colombia", 4.71, -74.07],
].map(([value, label, latitude, longitude]) => ({
  value: value as string,
  label: label as string,
  latitude: latitude as number,
  longitude: longitude as number,
}));

/** UCDP publishes about three weeks late: a conflict days market resolves then. */
export const UCDP_LAG_SECS = 21 * DAY;

/** A map preset's place, when it carries a valid one (lat and lon values). */
function placeFromValues(
  v: Record<string, string>,
): { latitude: number; longitude: number } | null {
  const latitude = Number(v.lat);
  const longitude = Number(v.lon);
  return v.lat && v.lon && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : null;
}

/** A by_date window: from today's Eastern day start to the end of the Eastern day `days` ahead. */
function byDate(nowS: number, days: number) {
  const start = easternDay(nowS).start;
  const end = easternDay(nowS + days * DAY).end;
  const iso = (ts: number) => new Date((ts + 12 * 3_600) * 1000).toISOString().slice(0, 10);
  return { start, end, firstDay: iso(start), lastDay: iso(end - DAY) };
}

function yesNo(
  question: string,
  binding: Binding,
  resolveAt: number,
  tradingClosesAt: number,
  rules: EventRules,
  category: string,
): Validation {
  return {
    ok: true,
    question,
    category,
    binding,
    outcomes: ["Yes", "No"],
    resolveAt,
    tradingClosesAt,
    event: rules,
  };
}

export const EVENT_TEMPLATES: Record<EventTemplateId, EventTemplate> = {
  executive_orders: {
    title: "Executive orders signed",
    category: "Politics",
    kind: "executive_orders",
    place: WASHINGTON,
    horizonsDays: [1, 3, 7, 14, 30],
    fields: [
      {
        key: "count",
        label: "At least this many orders",
        type: "number",
        min: 1,
        max: 30,
        step: 1,
      },
    ],
    build: (v, nowS, days) => {
      const n = Number(v.count);
      if (!Number.isInteger(n) || n < 1 || n > 30)
        return fail("The count must be a whole number from 1 to 30.");
      const w = byDate(nowS, days);
      const question = `Will Trump sign at least ${n} executive orders from ${easternDayLabel(w.start)} to ${easternDayLabel(w.end - 1)} (US Eastern)?`;
      const rules = eventRules(
        "executive_orders",
        [
          question,
          `Resolves Yes if at least ${n} executive orders are signed from ${w.firstDay} to ${w.lastDay} (signing dates, US Eastern), otherwise No.`,
          "Sources: the White House presidential actions feed (the same day) and the Federal Register (its confirmation, by signing date); the larger count counts. Proclamations, memoranda and nominations do not count.",
          `Deadline: by date. Trading stops at the end of the window, or when the count is reached (then Yes is proposed at once). A No waits 24 hours for late postings. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "executive_orders",
        metric: "order_count",
        params: {
          query: `${w.firstDay}..${w.lastDay}`,
          comparator: "gte",
          threshold: n,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Politics");
    },
  },
  vote_result: {
    title: "A bill passes Congress",
    category: "Politics",
    kind: "vote_result",
    place: WASHINGTON,
    horizonsDays: [7, 14, 30, 60],
    fields: [
      {
        key: "bill",
        label: "Bill (congress/type/number)",
        type: "text",
        placeholder: "119/hr/3424",
      },
      {
        key: "chamber",
        label: "Chamber",
        type: "choice",
        options: [
          { value: "house", label: "House" },
          { value: "senate", label: "Senate" },
        ],
      },
    ],
    build: (v, nowS, days) => {
      const bill = (v.bill ?? "").trim().toLowerCase();
      const m = /^(\d{2,3})\/(hr|s|hjres|sjres|hconres|sconres|hres|sres)\/(\d{1,5})$/.exec(bill);
      if (!m) return fail("Name the bill as congress/type/number, like 119/hr/3424.");
      const chamber = v.chamber === "senate" ? "senate" : v.chamber === "house" ? "house" : null;
      if (!chamber) return fail("Pick the House or the Senate.");
      const w = byDate(nowS, days);
      const label = `${m[2]!.toUpperCase()} ${m[3]} (${m[1]}th Congress)`;
      const house = chamber === "house" ? "House" : "Senate";
      const question = `Will the ${house} pass ${label} by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "vote_result",
        [
          question,
          `Resolves Yes if the ${house} passes ${label} before the end of ${easternDayLabel(w.end - 1)} (US Eastern), otherwise No.`,
          `Source: the bill's actions on Congress.gov ("Passed/agreed to in ${house}", which carries the ${house === "Senate" ? "Senate record vote" : "roll call"}), cross checked with the House Clerk roll calls for the House.`,
          `Deadline: by date. Trading stops at the end of the window, or when the bill passes (then Yes is proposed at once). ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "congress_gov",
        metric: "passed",
        params: { query: `${bill}:${chamber}`, comparator: "gte", threshold: 1, tolerance: 0 },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Politics");
    },
  },
  poll_threshold: {
    title: "The next German poll",
    category: "Politics",
    kind: "poll_threshold",
    place: BERLIN,
    horizonsDays: [7, 14, 30],
    fields: [
      { key: "institute", label: "Institute", type: "choice", options: INSTITUTES },
      { key: "party", label: "Party", type: "choice", options: PARTIES },
      {
        key: "share",
        label: "At least this share (%)",
        type: "number",
        min: 1,
        max: 60,
        step: 0.5,
      },
    ],
    build: (v, nowS, days) => {
      const inst = INSTITUTES.find((x) => x.value === v.institute);
      const party = PARTIES.find((x) => x.value === v.party);
      const share = Number(v.share);
      if (!inst || !party) return fail("Pick an institute and a party.");
      if (!Number.isFinite(share) || share < 1 || share > 60 || Math.round(share * 2) !== share * 2)
        return fail("The share must be from 1 to 60 % in steps of 0.5.");
      const tenths = Math.round(share * 10);
      const w = byDate(nowS, days);
      const after = new Date(nowS * 1000).toISOString().slice(0, 10);
      const question = `Will the next ${inst.label} Bundestag poll show ${party.label} at ${pct1(tenths)} or more?`;
      const rules = eventRules(
        "poll_threshold",
        [
          question,
          `Resolves Yes if the first ${inst.label} Bundestag poll published after ${after} shows ${party.label} at ${pct1(tenths)} or more, otherwise No. If no such poll is published by ${easternDayLabel(w.end - 1)}, the market resolves No.`,
          "Source: DAWUM's poll database (dawum.de, ODbL), the institute's own published figure.",
          `Trading stops the moment the poll is published, and its result is proposed at once. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "dawum",
        metric: "poll_share",
        params: {
          query: `parliament=0;institute=${inst.value};party=${party.value};after=${after};until=${w.lastDay}`,
          comparator: "gte",
          threshold: tenths,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Politics");
    },
  },
  sports_result: {
    title: "A match result",
    category: "Sports",
    kind: "sports_result",
    place: null,
    eventKind: "match",
    fields: [],
    build: (_v, nowS, _days, e) => {
      if (!e) return fail("Pick an upcoming match.");
      const q = sportsQuery(e);
      if (!q) return fail("This match's source cannot settle it yet.");
      const close = e.startsAt - EVENT_CLOSE_BUFFER_SECS;
      if (close - nowS < MIN_TRADING_SECS) return fail("This match starts too soon for a market.");
      const [away, home] = teams(e.title);
      const draws = q.draws;
      const outcomes = draws
        ? [`${away} win`, "Draw", `${home} win`]
        : [`${away} win`, `${home} win`];
      const buckets: Bucket[] = draws
        ? [{ hi: 0 }, { lo: 0, hi: 1 }, { lo: 1 }]
        : [{ hi: 0 }, { lo: 0 }];
      const question = `${e.title}: who wins?`;
      const rules = eventRules(
        "sports_result",
        [
          question,
          `Resolves to the final result of ${e.title} (starting ${new Date(e.startsAt * 1000).toUTCString()}), as the official score after regulation${draws ? "" : " and any extra time"}: ${outcomes.join(", ")}.`,
          `Source: ${q.source}.`,
          `Deadline: the match. Trading stops 5 minutes before kickoff, and at once if the start moves earlier. The result is proposed at the final status. If the match is cancelled or moved past the resolve time, the market voids and positions are refunded. ${CHALLENGE}`,
        ].join("\n\n"),
        "scheduled_event",
        "void",
      );
      const binding: Binding = {
        feed_source: "sports",
        metric: "score_difference",
        params: { query: q.query, buckets, tolerance: 0 },
      };
      return {
        ok: true,
        question,
        category: "Sports",
        binding,
        outcomes,
        resolveAt: e.startsAt + q.lengthSecs,
        tradingClosesAt: close,
        event: rules,
      };
    },
  },
  econ_release: {
    title: "US inflation (CPI)",
    category: "Economy",
    kind: "econ_release",
    place: WASHINGTON,
    eventKind: "data_release",
    fields: [
      {
        key: "yoy",
        label: "At least this year over year change (%)",
        type: "number",
        min: -5,
        max: 20,
        step: 0.1,
      },
    ],
    build: (v, nowS, _days, e) => {
      if (!e) return fail("Pick an upcoming CPI release.");
      const yoy = Number(v.yoy);
      if (!Number.isFinite(yoy) || yoy < -5 || yoy > 20)
        return fail("The change must be from -5 to 20 %.");
      const tenths = Math.round(yoy * 10);
      // A release reports the month before it.
      const rel = new Date(e.startsAt * 1000);
      const ref = new Date(Date.UTC(rel.getUTCFullYear(), rel.getUTCMonth() - 1, 1));
      const month = ref.toISOString().slice(0, 7);
      const monthName = ref.toLocaleString("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      });
      const close = e.startsAt - EVENT_CLOSE_BUFFER_SECS;
      if (close - nowS < MIN_TRADING_SECS) return fail("This release is too soon for a market.");
      const question = `Will US CPI for ${monthName} be ${pct1(tenths)} or higher year over year?`;
      const rules = eventRules(
        "econ_release",
        [
          question,
          `Resolves Yes if the year over year change of the CPI for All Urban Consumers (CPI-U, not seasonally adjusted, series CUUR0000SA0) for ${monthName}, as first published on the release day, is ${pct1(tenths)} or higher, otherwise No. The change is computed from the index values and rounded to one decimal.`,
          "Source: the BLS time series (api.bls.gov), cross checked with FRED on the release day. Later revisions never change the outcome.",
          `Deadline: the release. Trading stops 5 minutes before it; the value is proposed 15 minutes after it. ${CHALLENGE}`,
        ].join("\n\n"),
        "scheduled_event",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "bls",
        metric: "cpi_yoy",
        params: {
          query: `CUUR0000SA0:yoy:${month}`,
          comparator: "gte",
          threshold: tenths,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, e.startsAt, close, rules, "Economy");
    },
  },
  hazard_storm: {
    title: "A storm reaches a category",
    category: "Weather",
    kind: "hazard",
    place: null,
    horizonsDays: [3, 7, 14],
    fields: [
      { key: "storm", label: "Active storm (NHC name)", type: "text", placeholder: "Fay" },
      { key: "category", label: "At least category", type: "number", min: 1, max: 5, step: 1 },
    ],
    build: (v, nowS, days) => {
      const storm = (v.storm ?? "").trim();
      const cat = Number(v.category);
      if (!/^[A-Za-z][A-Za-z-]{1,19}$/.test(storm)) return fail("Name an active storm, like Fay.");
      if (!Number.isInteger(cat) || cat < 1 || cat > 5) return fail("The category must be 1 to 5.");
      const w = byDate(nowS, days);
      const question = `Will storm ${storm} reach Category ${cat} by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "hazard",
        [
          question,
          `Resolves Yes if the National Hurricane Center reports ${storm} at Category ${cat} or stronger (sustained winds on the Saffir Simpson scale) before the end of ${easternDayLabel(w.end - 1)} (US Eastern), otherwise No. First observed counts: a later weakening does not undo it. If the storm dissipates first, the market resolves No.`,
          "Source: NHC current storms (nhc.noaa.gov), read every 15 minutes.",
          `Deadline: by date. Trading stops when the category is reached (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "hazards",
        metric: "storm_category",
        params: {
          query: `storm:${storm.toLowerCase()}`,
          comparator: "gte",
          threshold: cat,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Weather");
    },
  },
  hazard_kp: {
    title: "A geomagnetic storm (Kp)",
    category: "Weather",
    kind: "hazard",
    place: null,
    horizonsDays: [1, 3, 7],
    fields: [{ key: "kp", label: "At least Kp", type: "number", min: 4, max: 9, step: 1 }],
    build: (v, nowS, days) => {
      const kp = Number(v.kp);
      if (!Number.isInteger(kp) || kp < 4 || kp > 9) return fail("Kp must be 4 to 9.");
      const w = byDate(nowS, days);
      const question = `Will the planetary Kp index reach ${kp} by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "hazard",
        [
          question,
          `Resolves Yes if NOAA's planetary Kp index reaches ${kp} or more in any 3 hour period from ${easternDayLabel(w.start)} to the end of ${easternDayLabel(w.end - 1)} (US Eastern), otherwise No. First observed counts.`,
          "Source: NOAA SWPC's planetary K index product (services.swpc.noaa.gov).",
          `Deadline: by date. Trading stops when the level is reached (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "hazards",
        metric: "kp_max",
        params: {
          query: `kp:${w.start}..${w.end}`,
          comparator: "gte",
          threshold: kp * 100,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Weather");
    },
  },
  attention_views: {
    title: "Wikipedia views of a day",
    category: "Attention",
    kind: "attention",
    place: null,
    horizonsDays: [1, 2, 3],
    fields: [
      {
        key: "article",
        label: "English Wikipedia article",
        type: "text",
        placeholder: "Donald_Trump",
      },
      {
        key: "views",
        label: "More than this many views",
        type: "number",
        min: 1_000,
        max: 50_000_000,
        step: 1_000,
      },
    ],
    build: (v, nowS, days) => {
      const article = (v.article ?? "").trim().replace(/ /g, "_");
      const views = Number(v.views);
      if (!/^[\p{L}\p{N}_(),.'’-]{1,120}$/u.test(article))
        return fail("Name the article as in its URL, like Donald_Trump.");
      if (!Number.isInteger(views) || views < 1_000 || views > 50_000_000)
        return fail("The views must be 1,000 to 50,000,000.");
      // The counted day is a UTC day (Wikimedia's); it is complete the day after.
      const dayStart = Math.floor((nowS + days * DAY) / DAY) * DAY;
      const day = new Date(dayStart * 1000).toISOString().slice(0, 10).replace(/-/g, "");
      const label = new Date(dayStart * 1000).toLocaleDateString("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
        year: "numeric",
      });
      const question = `Will the Wikipedia article ${article.replace(/_/g, " ")} get more than ${views.toLocaleString("en-US")} views on ${label} (UTC)?`;
      const rules = eventRules(
        "attention",
        [
          question,
          `Resolves Yes if the English Wikipedia article ${article} has more than ${views.toLocaleString("en-US")} user views (all access, bots excluded) on ${label} (UTC), otherwise No.`,
          "Source: the Wikimedia pageviews API; a day is complete the next day.",
          `Deadline: by date. Trading stops at the start of the counted day; the count is proposed the next day. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "attention",
        metric: "wiki_views",
        params: {
          query: `wiki:en.wikipedia/${article}:${day}`,
          comparator: "gt",
          threshold: views,
          tolerance: 0,
        },
      };
      if (dayStart - nowS < MIN_TRADING_SECS) return fail("That day starts too soon.");
      return yesNo(question, binding, dayStart + DAY, dayStart, rules, "Attention");
    },
  },
  attention_stars: {
    title: "GitHub stars (first observed)",
    category: "Attention",
    kind: "attention",
    place: null,
    horizonsDays: [7, 14, 30, 60],
    fields: [
      {
        key: "repo",
        label: "Repository (owner/name)",
        type: "text",
        placeholder: "rust-lang/rust",
      },
      {
        key: "stars",
        label: "At least this many stars",
        type: "number",
        min: 100,
        max: 2_000_000,
        step: 100,
      },
    ],
    build: (v, nowS, days) => {
      const repo = (v.repo ?? "").trim();
      const stars = Number(v.stars);
      if (!/^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(repo))
        return fail("Name the repository as owner/name.");
      if (!Number.isInteger(stars) || stars < 100 || stars > 2_000_000)
        return fail("The stars must be 100 to 2,000,000.");
      const w = byDate(nowS, days);
      const question = `Will ${repo} be first observed at ${stars.toLocaleString("en-US")} GitHub stars or more by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "attention",
        [
          question,
          `Resolves Yes if the GitHub repository ${repo} is observed with ${stars.toLocaleString("en-US")} stars or more before the end of ${easternDayLabel(w.end - 1)} (US Eastern), otherwise No. First observed at or above the mark counts: a later drop does not undo it.`,
          "Source: the GitHub REST API (stargazers_count), read every 10 minutes.",
          `Deadline: by date. Trading stops when the mark is first observed (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "attention",
        metric: "github_stars",
        params: { query: `github:${repo}`, comparator: "gte", threshold: stars, tolerance: 0 },
      };
      binding.params.first_observed = true;
      return yesNo(question, binding, w.end, w.end, rules, "Attention");
    },
  },
  // Spec 0019 AC-18: the resolvable feeds of the map.
  energy_negative: {
    title: "Negative power prices",
    category: "Economy",
    kind: "energy_price",
    place: null,
    placeOf: (v) => {
      const z = POWER_ZONES.find((z) => z.value === v.zone);
      return z ? { latitude: z.latitude, longitude: z.longitude } : null;
    },
    fields: [
      { key: "zone", label: "Bidding zone", type: "choice", options: POWER_ZONES },
      {
        key: "ahead",
        label: "Delivery day",
        type: "choice",
        options: [
          { value: "1", label: "Tomorrow (Central European time)" },
          { value: "2", label: "The day after tomorrow" },
        ],
      },
    ],
    build: (v, nowS) => {
      const zone = POWER_ZONES.find((z) => z.value === v.zone);
      if (!zone) return fail("Pick a bidding zone.");
      const ahead = Number(v.ahead ?? "1");
      if (ahead !== 1 && ahead !== 2) return fail("Pick the delivery day.");
      const day = berlinDate(nowS, ahead);
      const before = berlinDate(nowS, ahead - 1);
      // The auction for day D closes at 12:00 on D-1; its prices appear about 13:00.
      const close = berlinTime(before, 11, 30);
      const resolveAt = berlinTime(before, 13, 30);
      if (close - nowS < MIN_TRADING_SECS)
        return fail("The auction for that day has closed; pick the day after.");
      const label = new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      });
      const question = `Will the day ahead power price in ${zone.label} go below zero on ${label}?`;
      const rules = eventRules(
        "energy_price",
        [
          question,
          `Resolves Yes if the day ahead auction sets a negative price (below 0 EUR/MWh) in ${zone.label} (${zone.value}) for at least one quarter hour of ${label}, Central European time, otherwise No.`,
          "Source: Energy-Charts day ahead prices (Bundesnetzagentur | SMARD.de, CC BY 4.0), the auction result published about 13:00 the day before.",
          `Deadline: trading stops at 11:30 on the day before, ahead of the 12:00 auction. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "energy_price",
        metric: "negative_intervals",
        params: {
          query: `neg:${zone.value}:${day}`,
          comparator: "gte",
          threshold: 1,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, resolveAt, close, rules, "Economy");
    },
  },
  launch_liftoff: {
    title: "A rocket launch lifts off",
    category: "Space",
    kind: "launch",
    place: null,
    placeOf: placeFromValues,
    horizonsDays: [1, 3],
    fields: [
      { key: "launch", label: "Launch", type: "hidden" },
      { key: "name", label: "Launch", type: "hidden" },
      { key: "net", label: "Planned lift off", type: "hidden" },
    ],
    build: (v, nowS, days) => {
      const id = (v.launch ?? "").trim();
      const name = (v.name ?? "").trim().slice(0, 90);
      const net = Number(v.net);
      if (!/^[0-9a-f-]{36}$/.test(id) || !name || !Number.isFinite(net))
        return fail("Pick a launch on the map (the Launches layer).");
      const close = net - 30 * 60;
      if (close - nowS < MIN_TRADING_SECS) return fail("This launch lifts off too soon.");
      const deadline = net + days * DAY;
      const question = `Will ${name} lift off by ${easternDayLabel(deadline)}?`;
      const rules = eventRules(
        "launch",
        [
          question,
          `Resolves Yes if Launch Library 2 records the launch as lifted off (a success, a failure, a partial failure or in flight) at or before ${new Date(deadline * 1000).toUTCString().replace("GMT", "UTC")}, otherwise No. A scrub or a slip past that time is No.`,
          "Source: Launch Library 2 (The Space Devs), the launch's own record.",
          `Deadline: trading stops 30 minutes before the planned lift off. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "launch",
        metric: "lifted_off",
        params: {
          query: `launch:${id}:${deadline}`,
          comparator: "gte",
          threshold: 1,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, deadline, close, rules, "Space");
    },
  },
  who_outbreak: {
    title: "A WHO outbreak report",
    category: "Health",
    kind: "outbreak",
    place: null,
    placeOf: placeFromValues,
    horizonsDays: [7, 14, 30],
    fields: [
      {
        key: "keyword",
        label: "Disease or country in the title",
        type: "text",
        placeholder: "Ebola",
      },
    ],
    build: (v, nowS, days) => {
      const keyword = (v.keyword ?? "").trim();
      if (!/^[\p{L}\p{N}() .'-]{3,40}$/u.test(keyword))
        return fail("Name a disease or a country (3 to 40 letters).");
      const w = byDate(nowS, days);
      const question = `Will WHO publish a Disease Outbreak News report on ${keyword} by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "outbreak",
        [
          question,
          `Resolves Yes if the World Health Organization publishes a Disease Outbreak News report whose title contains "${keyword}" (any case) from ${easternDayLabel(w.start)} to the end of ${easternDayLabel(w.end - 1)} (US Eastern), otherwise No.`,
          "Source: WHO Disease Outbreak News (who.int).",
          `Deadline: by date. Trading stops when such a report appears (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "outbreak",
        metric: "reports",
        params: {
          query: `who:${keyword}:${w.start}..${w.end}`,
          comparator: "gte",
          threshold: 1,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Health");
    },
  },
  ofac_designations: {
    title: "New US sanctions designations",
    category: "Politics",
    kind: "sanctions",
    place: WASHINGTON,
    horizonsDays: [7, 14, 30],
    fields: [{ key: "program", label: "Program", type: "choice", options: OFAC_PROGRAMS }],
    build: (v, nowS, days) => {
      const program = OFAC_PROGRAMS.find((p) => p.value === v.program)?.value;
      if (!program) return fail("Pick a sanctions program.");
      const w = byDate(nowS, days);
      const question = `Will OFAC announce new ${program} designations by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "sanctions",
        [
          question,
          `Resolves Yes if the US Treasury's Office of Foreign Assets Control lists a Recent Action announcing ${program} Designations (not removals) dated from ${easternDayLabel(w.start)} to ${easternDayLabel(w.end - 1)}, otherwise No.`,
          "Source: OFAC Recent Actions (ofac.treasury.gov/recent-actions).",
          `Deadline: by date. Trading stops when such an action appears (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "sanctions",
        metric: "ofac_designations",
        params: {
          query: `ofac:${program}:${w.start}..${w.end}`,
          comparator: "gte",
          threshold: 1,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Politics");
    },
  },
  un_listings: {
    title: "UN sanctions list additions",
    category: "Politics",
    kind: "sanctions",
    place: UN_HQ,
    horizonsDays: [30, 60],
    fields: [{ key: "count", label: "At least entries", type: "number", min: 1, max: 50, step: 1 }],
    build: (v, nowS, days) => {
      const n = Number(v.count);
      if (!Number.isInteger(n) || n < 1 || n > 50) return fail("The count must be 1 to 50.");
      const w = byDate(nowS, days);
      const question = `Will the UN Security Council sanctions list add at least ${n} ${n === 1 ? "entry" : "entries"} by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "sanctions",
        [
          question,
          `Resolves Yes if at least ${n} individuals or entities on the UN Security Council Consolidated List carry a listing date from ${easternDayLabel(w.start)} to ${easternDayLabel(w.end - 1)}, otherwise No.`,
          "Source: the UN Security Council Consolidated List (its XML export).",
          `Deadline: by date. Trading stops when the count is reached (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "sanctions",
        metric: "un_listings",
        params: { query: `un:${w.start}..${w.end}`, comparator: "gte", threshold: n, tolerance: 0 },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Politics");
    },
  },
  ground_stop: {
    title: "An airport ground stop",
    category: "Aviation",
    kind: "ground_stop",
    place: null,
    placeOf: (v) => {
      const a = AIRPORTS.find((a) => a.value === v.airport);
      return a ? { latitude: a.latitude, longitude: a.longitude } : null;
    },
    horizonsDays: [1, 3, 7],
    fields: [{ key: "airport", label: "Airport", type: "choice", options: AIRPORTS }],
    build: (v, nowS, days) => {
      const a = AIRPORTS.find((x) => x.value === v.airport);
      if (!a) return fail("Pick an airport.");
      const w = byDate(nowS, days);
      const question = `Will the FAA put ${a.label} under a ground stop by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "ground_stop",
        [
          question,
          `Resolves Yes if the FAA's National Airspace System status lists a ground stop at ${a.value} at any time from ${easternDayLabel(w.start)} to the end of ${easternDayLabel(w.end - 1)} (US Eastern), otherwise No.`,
          "Source: FAA NAS status (nasstatus.faa.gov), polled every 5 minutes by the engine and logged by the hour.",
          `Deadline: by date. Trading stops when a ground stop is seen (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "ground_stop",
        metric: "ground_stop_hours",
        params: {
          query: `gs:${a.value}:${w.start}..${w.end}`,
          comparator: "gte",
          threshold: 1,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Aviation");
    },
  },
  // Spec 0019 AC-19: markets on the median of several sources.
  weather_temp: {
    title: "Temperature in a city",
    category: "Weather",
    kind: "weather",
    place: null,
    placeOf: (v) => {
      const c = CITIES.find((c) => c.value === v.city);
      return c ? { latitude: c.latitude, longitude: c.longitude } : null;
    },
    horizonsDays: [1, 2, 3],
    fields: [
      { key: "city", label: "City", type: "choice", options: CITIES },
      { key: "above", label: "Warmer than (°C)", type: "number", min: -30, max: 50, step: 1 },
    ],
    build: (v, nowS, days) => {
      const c = CITIES.find((x) => x.value === v.city);
      if (!c) return fail("Pick a city.");
      const above = Number(v.above);
      if (!Number.isInteger(above) || above < -30 || above > 50)
        return fail("The temperature must be a whole number from -30 to 50.");
      // Noon UTC on the chosen day; trading stops an hour before.
      const day = new Date((nowS + days * DAY) * 1000).toISOString().slice(0, 10);
      const at =
        Date.UTC(
          Number(day.slice(0, 4)),
          Number(day.slice(5, 7)) - 1,
          Number(day.slice(8, 10)),
          12,
        ) / 1000;
      const question = `Will it be warmer than ${above} °C in ${c.label} at 12:00 UTC on ${easternDayLabel(at)}?`;
      const rules = eventRules(
        "weather",
        [
          question,
          `Resolves Yes if the current air temperature in ${c.label} read at 12:00 UTC on that day is above ${above} °C, otherwise No. The reading is the median of Open-Meteo, MET Norway and, in the United States, the nearest NWS station; at least two must answer.`,
          "Sources: Open-Meteo, MET Norway (api.met.no), NWS (api.weather.gov).",
          `Deadline: trading stops an hour before the reading. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "void",
      );
      const binding: Binding = {
        feed_source: "weather",
        metric: "temperature_centi_c",
        params: {
          query: `temp:${c.latitude},${c.longitude}`,
          comparator: "gt",
          threshold: above * 100,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, at, at - 3_600, rules, "Weather");
    },
  },
  conflict_days: {
    title: "Conflict days in a country",
    category: "Conflict",
    kind: "conflict_count",
    place: null,
    placeOf: (v) => {
      const c = CONFLICT_COUNTRIES.find((c) => c.value === v.country);
      return c ? { latitude: c.latitude, longitude: c.longitude } : null;
    },
    horizonsDays: [7],
    fields: [
      { key: "country", label: "Country", type: "choice", options: CONFLICT_COUNTRIES },
      { key: "days", label: "At least days", type: "number", min: 1, max: 7, step: 1 },
    ],
    build: (v, nowS, days) => {
      const c = CONFLICT_COUNTRIES.find((x) => x.value === v.country);
      if (!c) return fail("Pick a country.");
      const n = Number(v.days);
      if (!Number.isInteger(n) || n < 1 || n > 7) return fail("The days must be 1 to 7.");
      const w = byDate(nowS, days);
      const question = `Will ${c.label} see conflict events on at least ${n} of the days from ${easternDayLabel(w.start)} to ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "conflict_count",
        [
          question,
          `Counts the days of the window (UTC days) with conflict events in ${c.label}, once from GDELT (material conflict events) and once from UCDP (verified organized violence). The two counts must agree within one day; their mean, rounded down, then decides: Yes at ${n} days or more, otherwise No. If they differ by more, the admin decides from both.`,
          "Sources: GDELT Events and UCDP GED (candidate data, published about three weeks after the events).",
          `Deadline: trading stops at the end of the window; the market resolves about three weeks later, once UCDP covers it. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "void",
      );
      const binding: Binding = {
        feed_source: "conflict_days",
        metric: "conflict_days",
        params: {
          query: `days:${c.value}:${w.start}..${w.end}:1`,
          comparator: "gte",
          threshold: n,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end + UCDP_LAG_SECS, w.end, rules, "Conflict");
    },
  },
  // Spec 0019 AC-21: GPS interference in a 1 degree cell, from our flight readings.
  gps_jam: {
    title: "GPS interference",
    category: "Aviation",
    kind: "gps_jam",
    place: null,
    placeOf: (v) => {
      const lat = Number(v.cell_lat);
      const lon = Number(v.cell_lon);
      return Number.isInteger(lat) && Number.isInteger(lon)
        ? { latitude: lat + 0.5, longitude: lon + 0.5 }
        : null;
    },
    horizonsDays: [1, 3, 7],
    fields: [
      { key: "cell_lat", label: "Cell", type: "hidden" },
      { key: "cell_lon", label: "Cell", type: "hidden" },
      { key: "share", label: "At least % of aircraft", type: "number", min: 10, max: 90, step: 5 },
    ],
    build: (v, nowS, days) => {
      const lat = Number(v.cell_lat);
      const lon = Number(v.cell_lon);
      if (
        !Number.isInteger(lat) ||
        !Number.isInteger(lon) ||
        Math.abs(lat) >= 90 ||
        Math.abs(lon) > 180
      )
        return fail("Pick an interference cell on the map (the GPS interference layer).");
      const share = Number(v.share);
      if (!Number.isInteger(share) || share < 10 || share > 90 || share % 5 !== 0)
        return fail("The share must be 10 to 90 percent in steps of 5.");
      const w = byDate(nowS, days);
      const where = `${Math.abs(lat)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon)}° ${lon >= 0 ? "E" : "W"}`;
      const question = `Will GPS interference degrade at least ${share}% of aircraft in the cell at ${where} by ${easternDayLabel(w.end - 1)}?`;
      const rules = eventRules(
        "gps_jam",
        [
          question,
          `Resolves Yes if, in any hour from ${easternDayLabel(w.start)} to the end of ${easternDayLabel(w.end - 1)} (US Eastern), at least ${share}% of the aircraft seen in the 1 degree cell from ${lat}° to ${lat + 1}° latitude and ${lon}° to ${lon + 1}° longitude report a navigation accuracy (NACp) of 7 or below, with at least 5 aircraft seen; otherwise No.`,
          "Source: ADS-B position accuracy from adsb.lol, read by the engine every few minutes and logged by the hour.",
          `Deadline: by date. Trading stops when the share is reached (then Yes is proposed at once) or at the end of the window. ${CHALLENGE}`,
        ].join("\n\n"),
        "by_date",
        "resolve_no",
      );
      const binding: Binding = {
        feed_source: "gps_jam",
        metric: "degraded_share_bps",
        params: {
          query: `jam:${lat},${lon}:${w.start}..${w.end}`,
          comparator: "gte",
          threshold: share * 100,
          tolerance: 0,
        },
      };
      return yesNo(question, binding, w.end, w.end, rules, "Aviation");
    },
  },
};

export const isEventTemplate = (id: string): id is EventTemplateId =>
  Object.prototype.hasOwnProperty.call(EVENT_TEMPLATES, id);

/** The adapter query of a match event, whether draws exist, and how long a game runs. */
export function sportsQuery(e: Pick<EventInfo, "startsAt" | "source" | "externalRef">): {
  query: string;
  draws: boolean;
  lengthSecs: number;
  source: string;
} | null {
  const ref = e.externalRef ?? "";
  const day = new Date(e.startsAt * 1000).toISOString().slice(0, 10);
  switch (e.source) {
    case "openligadb":
      return {
        query: `openligadb:${ref}`,
        draws: true,
        lengthSecs: 2 * 3_600,
        source: "OpenLigaDB (the Bundesliga's open data)",
      };
    case "espn": {
      const [path, id] = ref.split(":");
      if (!path || !id) return null;
      return {
        query: `espn:${path}:${id}:${day.replace(/-/g, "")}`,
        draws: path.startsWith("football/nfl"),
        lengthSecs: 4 * 3_600,
        source: "ESPN's scoreboard",
      };
    }
    case "mlb":
      return {
        query: `mlb:${ref}:${day}`,
        draws: false,
        lengthSecs: 4 * 3_600,
        source: "MLB's stats API",
      };
    case "nhl":
      return {
        query: `nhl:${ref}:${day}`,
        draws: false,
        lengthSecs: 3 * 3_600,
        source: "the NHL's score API",
      };
    default:
      return null;
  }
}

/** "Away at Home" or "Home vs Away" titles as [away, home]. */
export function teams(title: string): [string, string] {
  const at = title.split(" at ");
  if (at.length === 2) return [at[0]!.trim(), at[1]!.trim()];
  const vs = title.split(" vs ");
  if (vs.length === 2) return [vs[1]!.trim(), vs[0]!.trim()];
  return ["Away", "Home"];
}

/** Where an event market sits: its event's place, its event's capital, the template's
 * place, or nowhere (the world list, spec 0017 map placement). */
export function placeOf(
  t: EventTemplate,
  event: EventInfo | null,
  values: Record<string, string> = {},
): { latitude: number; longitude: number } | null {
  const own = t.placeOf?.(values) ?? null;
  if (own) return own;
  if (event?.latitude != null && event.longitude != null)
    return { latitude: event.latitude, longitude: event.longitude };
  if (event?.country && CAPITALS[event.country]) return CAPITALS[event.country]!;
  return t.place;
}

/** Validate an event market request (the server runs exactly this). */
export function validateEvent(i: EventInput, nowS: number, event: EventInfo | null): Validation {
  const t = EVENT_TEMPLATES[i.template];
  if (!t) return fail("Unknown kind of event market.");
  const days = i.horizonDays ?? t.horizonsDays?.[0] ?? 1;
  if (t.horizonsDays && !t.horizonsDays.includes(days))
    return fail("Pick one of the offered deadlines.");
  if (
    t.eventKind &&
    (!event ||
      event.kind !== t.eventKind ||
      (event.status !== "scheduled" && event.status !== "postponed"))
  )
    return fail("Pick an upcoming event.");
  const v = t.build(i.values, nowS, days, t.eventKind ? event : null);
  if (v.ok && v.tradingClosesAt - nowS < MIN_TRADING_SECS)
    return fail("This market would close too soon.");
  return v;
}
