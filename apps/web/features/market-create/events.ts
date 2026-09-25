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
  | "attention_stars";

export type EventKind =
  | "executive_orders"
  | "vote_result"
  | "poll_threshold"
  | "sports_result"
  | "econ_release"
  | "hazard"
  | "attention";

export interface Field {
  key: string;
  label: string;
  type: "text" | "number" | "choice";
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
): { latitude: number; longitude: number } | null {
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
