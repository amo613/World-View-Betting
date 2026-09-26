// The markets a user can create (spec 0009): only templates whose question is
// exactly what an engine feed adapter measures, so every market resolves from its
// data and never gets stuck. One source for the dialog's preview and the server's
// validation; the engine publishes the resulting binding unchanged and its keeper
// resolves from it (apps/engine/src/publish.rs, keeper/mod.rs). Pure, no I/O.
//
import { EVENT_CLOSE_BUFFER_SECS, eventEnd, type EventInfo } from "@/features/events/types";

// Adapter contracts (apps/engine/src/feeds, quotes/adapter.rs):
//   quotes  query = instrument symbol          -> price in e6 (two sources must agree)
//   usgs    query = FDSN filter string          -> count of matching earthquakes
//   firms   query = "west,south,east,north;end=<unix>" -> detections in the 24 h before end
//   adsb    query = "lat,lon,radius_nm"         -> airborne aircraft in that circle now, the
//                                                  median of adsb.lol, adsb.fi and OpenSky
//   truthsocial_mirror query = "<start>..<end>" -> posts in that window (spec 0017 AC-8);
//           these event markets resolve by proposal (the engine's agent), not `resolve`

/** Every market opens at 50/50, so its threshold must leave the outcome in doubt
 * (spec 0009 AC-4, the AI factory's undecidedness gate): within 5 % of the price. */
export const PRICE_BAND = 0.05;
/** Below a cent the four decimal thresholds cannot sit meaningfully near the price. */
export const MIN_PRICE = 0.01;

const decimalsOf = (step: number) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
const snap = (v: number, step: number, from = 0) =>
  Number((from + Math.round((v - from) / step) * step).toFixed(decimalsOf(step)));

/** A price threshold inside the band around the live price, on a step of a
 * hundredth of the price's magnitude (at least 0.0001, the question's precision). */
export function priceThreshold(price: number): {
  min: number;
  max: number;
  step: number;
  default: number;
  unit: string;
} {
  const magnitude = 10 ** Math.floor(Math.log10(price));
  const step = Math.max(0.0001, magnitude / 100);
  return {
    min: snap(Math.ceil((price * (1 - PRICE_BAND)) / step) * step, step),
    max: snap(Math.floor((price * (1 + PRICE_BAND)) / step) * step, step),
    step,
    default: snap(price, step),
    unit: "$",
  };
}

// NYSE and Nasdaq (every stock instrument): a stock's price is frozen outside the
// regular session, so a stock market must stop trading and resolve inside one.
const US_HOLIDAYS = new Set([
  "2026-01-01",
  "2026-01-19",
  "2026-02-16",
  "2026-04-03",
  "2026-05-25",
  "2026-06-19",
  "2026-07-03",
  "2026-09-07",
  "2026-11-26",
  "2026-12-25",
  "2027-01-01",
  "2027-01-18",
  "2027-02-15",
  "2027-03-26",
  "2027-05-31",
  "2027-06-18",
  "2027-07-05",
  "2027-09-06",
  "2027-11-25",
  "2027-12-24",
]);
const US_EARLY_CLOSE = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);
const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** True inside the regular US session (9:30 to 16:00 New York, 13:00 on early closes). */
export function usSessionOpen(ts: number): boolean {
  const parts = NEW_YORK.formatToParts(new Date(ts * 1000));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? "";
  const day = `${get("year")}-${get("month")}-${get("day")}`;
  if (get("weekday") === "Sat" || get("weekday") === "Sun" || US_HOLIDAYS.has(day)) return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= 9 * 60 + 30 && minutes < (US_EARLY_CLOSE.has(day) ? 13 : 16) * 60;
}

export type OracleTemplateId =
  "quotes" | "quakes" | "quake_count" | "fires" | "flights" | "truth_posts" | "mention_count";

const HOUR = 3_600;
const DAY = 24 * HOUR;

/** Creations per signed in user per day (spec 0009 COMMUNITY_MAX_CREATES, devnet value). */
export const COMMUNITY_MAX_CREATES = 20;
export const COMMUNITY_WINDOW_SECS = DAY;

export interface CreateInput {
  template: OracleTemplateId;
  /** The event, place or instrument symbol the market is about. */
  name: string;
  /** How the question names it when that differs from `name` (an instrument's display name). */
  label?: string;
  /** A price market's instrument kind: a stock trades only in its exchange's session. */
  kind?: "stock" | "crypto";
  latitude: number;
  longitude: number;
  threshold: number;
  /** A range market (spec 0018 AC-9): 2..7 ascending boundaries make 3..8 outcomes,
   * one per half open bucket; absent for a yes/no market on `threshold`. */
  boundaries?: number[];
  horizonSecs: number;
  /** An event market's scheduled event (spec 0017 AC-3) and the word it counts. */
  eventId?: string;
  word?: string;
}

/** One outcome's half open bucket [lo, hi) of the observed value; an open end is absent. */
export interface Bucket {
  lo?: number;
  hi?: number;
}

export interface Binding {
  feed_source: string;
  metric: string;
  params: {
    query: string;
    /** A yes/no market: outcome 0 when `value <comparator> threshold` holds. */
    comparator?: "gt" | "gte";
    threshold?: number;
    /** A range market: the bucket the value falls in is the outcome (apps/engine db.rs). */
    buckets?: Bucket[];
    tolerance: number;
    /** A counted window (spec 0017 "Value sourcing": params.window_start, window_end, tz). */
    window_start?: number;
    window_end?: number;
    tz?: string;
    /** A mention market (spec 0017 AC-7): the word or phrase, who says it, the event. */
    word?: string;
    speaker?: string;
    event_title?: string;
    event_date?: string;
    event_end?: number;
    scheduled_event_id?: number;
    /** An attention mark that counts once seen (spec 0017 AC-15). */
    first_observed?: boolean;
  };
}

/** How an event market resolves (spec 0017 AC-1, AC-2): a proposal with evidence, a
 * challenge window and disputes, under the rules shown on the market. */
export interface EventRules {
  kind:
    | "truth_posts"
    | "mention_count"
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
    | "gps_jam"
    | "free_form";
  deadlineKind: "by_date" | "scheduled_event";
  cancelRule: "resolve_no" | "void";
  rulesText: string;
}

/** The most boundaries a range market takes: 7 make the 8 outcomes a pool allows. */
export const MAX_BOUNDARIES = 7;

interface Bounds {
  min: number;
  max: number;
  step: number;
}

interface OracleTemplate {
  category: string;
  /** The offered resolve times; for a windowed template, which window (0 = the current one). */
  horizonsSecs: number[];
  /** The dialog's starting threshold (a price market starts at the live price). */
  defaultThreshold: number;
  /** When trading stops, when it is not the default a little before resolve: a
   * window count stops trading when its window opens, so nobody trades a count
   * that is already accruing. */
  tradingClose?: (resolveAt: number, nowS: number) => number;
  /** The threshold's allowed range; quotes derive it from the live price. */
  bounds: (price: number | null) => Bounds | null;
  question: (name: string, threshold: number, resolveAt: number) => string;
  binding: (i: CreateInput, nowS: number, resolveAt: number) => Binding;
  /** A count over a fixed window (a US Eastern day): the market resolves at the
   * window's end and trades until then (a by_date market, spec 0017 AC-28). */
  window?: (i: CreateInput, nowS: number) => { start: number; end: number };
  /** An event market: it resolves by proposal under these rules (spec 0017). */
  event?: (
    question: string,
    threshold: number,
    window: { start: number; end: number },
  ) => EventRules;
  /** Where the market sits on the map when its subject has no event place. */
  place?: { name: string; latitude: number; longitude: number };
  /** A market on a scheduled event (spec 0017 AC-3): times, question and rules come
   * from the event; trading closes 5 minutes before it starts. */
  forEvent?: (
    i: CreateInput,
    e: EventInfo,
    threshold: number,
  ) => {
    question: string;
    binding: Binding;
    rules: EventRules;
    resolveAt: number;
    tradingClosesAt: number;
  };
  /** A template whose threshold is the observed value itself can offer ranges. */
  ranges?: {
    question: (name: string, resolveAt: number) => string;
    /** The observed value a boundary stands for (a price in e6, a count as is). */
    scale: (v: number) => number;
    /** The outcome labels of the buckets the boundaries make. */
    labels: (boundaries: number[]) => string[];
  };
}

const money = (v: number) => `$${v.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;

/** Labels of the buckets `boundaries` make: below the first, between neighbours, and
 * at or above the last. A count bucket ends one below its upper boundary. */
export function rangeLabels(
  boundaries: number[],
  fmt: (v: number) => string,
  counts: boolean,
): string[] {
  const upper = (v: number) => (counts ? fmt(v - 1) : fmt(v));
  const labels = [counts ? `Fewer than ${fmt(boundaries[0]!)}` : `Below ${fmt(boundaries[0]!)}`];
  for (let k = 0; k + 1 < boundaries.length; k++)
    labels.push(`${fmt(boundaries[k]!)} to ${upper(boundaries[k + 1]!)}`);
  labels.push(`${fmt(boundaries[boundaries.length - 1]!)} or more`);
  return labels;
}

/** Turn a yes/no binding into a range binding over the scaled boundaries. */
function withBuckets(b: Binding, boundaries: number[], scale: (v: number) => number): Binding {
  const cuts = boundaries.map(scale);
  const buckets: Bucket[] = [{ hi: cuts[0]! }];
  for (let k = 0; k + 1 < cuts.length; k++) buckets.push({ lo: cuts[k]!, hi: cuts[k + 1]! });
  buckets.push({ lo: cuts[cuts.length - 1]! });
  return { ...b, params: { query: b.params.query, buckets, tolerance: b.params.tolerance } };
}

const iso = (ts: number) => new Date(ts * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
const fixed = (v: number, d: number) => Number(v.toFixed(d));

/** "Sep 24, 2026, 14:00 UTC": the resolve time in the question is absolute and in UTC. */
export function utcLabel(ts: number): string {
  return `${new Date(ts * 1000).toLocaleString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} UTC`;
}

/** The US Eastern day holding `ts`: [its midnight, the next midnight) in unix seconds,
 * daylight saving time included (the offset is read from the zone at that instant). */
export function easternDay(ts: number): { start: number; end: number } {
  const parts = NEW_YORK.formatToParts(new Date(ts * 1000));
  const get = (t: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === t)?.value ?? 0);
  const midnightAt = (y: number, m: number, d: number) => {
    // The UTC instant whose New York wall clock reads y-m-d 00:00.
    const guess = Date.UTC(y, m - 1, d) / 1000;
    const offset = (t: number) => {
      const p = NEW_YORK.formatToParts(new Date(t * 1000));
      const g = (k: Intl.DateTimeFormatPartTypes) =>
        Number(p.find((x) => x.type === k)?.value ?? 0);
      return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")) / 1000 - t;
    };
    const first = guess - offset(guess);
    return guess - offset(first);
  };
  const y = get("year");
  const m = get("month");
  const d = get("day");
  return { start: midnightAt(y, m, d), end: midnightAt(y, m, d + 1) };
}

/** "Sep 25, 2026": an Eastern day by any instant inside it. */
export function easternDayLabel(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const easternTime = (ts: number) =>
  `${new Date(ts * 1000).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} ET`;

const clampLat = (v: number) => Math.max(-90, Math.min(90, v));
const clampLon = (v: number) => Math.max(-180, Math.min(180, v));

export const ORACLE_TEMPLATES: Record<OracleTemplateId, OracleTemplate> = {
  quotes: {
    category: "Markets",
    horizonsSecs: [DAY, 7 * DAY, 30 * DAY],
    defaultThreshold: 0, // the live price, from priceThreshold
    bounds: (price) => (price !== null && price >= MIN_PRICE ? priceThreshold(price) : null),
    question: (name, threshold, resolveAt) =>
      `Will ${name} trade above $${threshold.toLocaleString("en-US", { maximumFractionDigits: 4 })} on ${utcLabel(resolveAt)}?`,
    ranges: {
      question: (name, resolveAt) => `Where will ${name} trade on ${utcLabel(resolveAt)}?`,
      scale: (v) => Math.round(v * 1_000_000),
      labels: (b) => rangeLabels(b, money, false),
    },
    binding: (i) => {
      const e6 = Math.round(i.threshold * 1_000_000);
      // Three readings a few seconds apart must agree within 0.5 % (a moving price is not a glitch).
      return {
        feed_source: "quotes",
        metric: "price",
        params: {
          query: i.name,
          comparator: "gt",
          threshold: e6,
          tolerance: Math.round(e6 * 0.005),
        },
      };
    },
  },
  quakes: {
    category: "Earthquakes",
    horizonsSecs: [DAY, 3 * DAY, 7 * DAY, 30 * DAY],
    defaultThreshold: 5,
    // Once a qualifying quake is in, the result is known: the engine then suspends
    // trading at once (apps/engine/src/keeper/early.rs).
    bounds: () => ({ min: 3, max: 9, step: 0.1 }),
    question: (name, threshold, resolveAt) =>
      `Will a magnitude ${threshold.toFixed(1)}+ earthquake be recorded within 500 km of ${name} before ${utcLabel(resolveAt)}?`,
    binding: (i, nowS, resolveAt) => ({
      feed_source: "usgs",
      metric: "quake_count",
      params: {
        query: `minmagnitude=${i.threshold.toFixed(1)}&starttime=${iso(nowS)}&endtime=${iso(resolveAt)}&latitude=${fixed(clampLat(i.latitude), 3)}&longitude=${fixed(clampLon(i.longitude), 3)}&maxradiuskm=500`,
        comparator: "gte",
        threshold: 1,
        tolerance: 0,
      },
    }),
  },
  // The second quake template (spec 0019 AC-11): how many M4+ quakes, yes/no or ranges.
  quake_count: {
    category: "Earthquakes",
    horizonsSecs: [DAY, 3 * DAY, 7 * DAY, 30 * DAY],
    defaultThreshold: 3,
    bounds: () => ({ min: 1, max: 100, step: 1 }),
    question: (name, threshold, resolveAt) =>
      `Will at least ${threshold} earthquakes of magnitude 4.0+ be recorded within 500 km of ${name} before ${utcLabel(resolveAt)}?`,
    ranges: {
      question: (name, resolveAt) =>
        `How many earthquakes of magnitude 4.0+ will be recorded within 500 km of ${name} before ${utcLabel(resolveAt)}?`,
      scale: (v) => v,
      labels: (b) => rangeLabels(b, (v) => String(v), true),
    },
    binding: (i, nowS, resolveAt) => ({
      feed_source: "usgs",
      metric: "quake_count",
      params: {
        query: `minmagnitude=4.0&starttime=${iso(nowS)}&endtime=${iso(resolveAt)}&latitude=${fixed(clampLat(i.latitude), 3)}&longitude=${fixed(clampLon(i.longitude), 3)}&maxradiuskm=500`,
        comparator: "gte",
        threshold: i.threshold,
        tolerance: 0,
      },
    }),
  },
  fires: {
    category: "Wildfires",
    // The counted window is the last day before resolve and trading stops when it
    // opens, so a market needs more than a day to have a trading period at all.
    horizonsSecs: [2 * DAY, 3 * DAY, 7 * DAY],
    defaultThreshold: 50,
    tradingClose: (resolveAt) => resolveAt - DAY,
    bounds: () => ({ min: 5, max: 500, step: 5 }),
    question: (name, threshold, resolveAt) =>
      `Will NASA FIRMS count more than ${threshold} fire detections within about 100 km of ${name} in the 24 hours before ${utcLabel(resolveAt)}?`,
    ranges: {
      question: (name, resolveAt) =>
        `How many fire detections will NASA FIRMS count within about 100 km of ${name} in the 24 hours before ${utcLabel(resolveAt)}?`,
      scale: (v) => v,
      labels: (b) => rangeLabels(b, (v) => String(v), true),
    },
    binding: (i, _nowS, resolveAt) => {
      // About 100 km each way: 0.9 degrees of latitude, widened for longitude by the latitude.
      const dLat = 0.9;
      const dLon = 0.9 / Math.max(Math.cos((i.latitude * Math.PI) / 180), 0.2);
      const box = [
        clampLon(i.longitude - dLon),
        clampLat(i.latitude - dLat),
        clampLon(i.longitude + dLon),
        clampLat(i.latitude + dLat),
      ].map((v) => fixed(v, 3));
      return {
        feed_source: "firms",
        metric: "fire_count",
        params: {
          // The window's end pins it: read late, it still counts the same 24 hours.
          query: `${box.join(",")};end=${resolveAt}`,
          comparator: "gt",
          threshold: i.threshold,
          tolerance: Math.max(1, Math.round(i.threshold / 50)),
        },
      };
    },
  },
  flights: {
    category: "Aviation",
    horizonsSecs: [HOUR, 6 * HOUR, DAY],
    defaultThreshold: 200,
    bounds: () => ({ min: 10, max: 2_000, step: 10 }),
    question: (name, threshold, resolveAt) =>
      `Will more than ${threshold} aircraft be airborne within 100 nautical miles of ${name} on ${utcLabel(resolveAt)}?`,
    ranges: {
      question: (name, resolveAt) =>
        `How many aircraft will be airborne within 100 nautical miles of ${name} on ${utcLabel(resolveAt)}?`,
      scale: (v) => v,
      labels: (b) => rangeLabels(b, (v) => String(v), true),
    },
    binding: (i) => ({
      feed_source: "adsb",
      metric: "aircraft_count",
      // One reading, the median of three sources (spec 0017); the tolerance stays in the binding hash.
      params: {
        query: `${fixed(clampLat(i.latitude), 3)},${fixed(clampLon(i.longitude), 3)},100`,
        comparator: "gt",
        threshold: i.threshold,
        tolerance: Math.max(3, Math.round(i.threshold / 10)),
      },
    }),
  },
  truth_posts: {
    category: "Politics",
    // The US Eastern day counted: today, tomorrow or the day after.
    horizonsSecs: [0, DAY, 2 * DAY],
    defaultThreshold: 15,
    bounds: () => ({ min: 1, max: 100, step: 1 }),
    window: (i, nowS) => easternDay(nowS + i.horizonSecs),
    place: { name: "Donald J. Trump", latitude: 38.8977, longitude: -77.0365 },
    question: (_name, threshold, resolveAt) =>
      `Will Trump post at least ${threshold} times on Truth Social on ${easternDayLabel(resolveAt - 1)} (US Eastern)?`,
    binding: (i, nowS) => {
      const w = easternDay(nowS + i.horizonSecs);
      return {
        feed_source: "truthsocial_mirror",
        metric: "post_count",
        params: {
          query: `${w.start}..${w.end}`,
          comparator: "gte",
          threshold: i.threshold,
          tolerance: 0,
          window_start: w.start,
          window_end: w.end,
          tz: "America/New_York",
        },
      };
    },
    event: (question, threshold, w) => ({
      kind: "truth_posts",
      deadlineKind: "by_date",
      cancelRule: "resolve_no",
      rulesText: [
        `${question}`,
        `Resolves Yes if Donald J. Trump's Truth Social account (@realDonaldTrump) publishes at least ${threshold} posts from ${easternTime(w.start)} until ${easternTime(w.end)}, otherwise No.`,
        "Source: the public mirror trumpstruth.org (its RSS feed of @realDonaldTrump), polled every 10 minutes and every minute once the count is within 2 of the threshold. Every post seen is stored as evidence.",
        "What counts: the account's own posts, quote posts and reposts, each post once by its Truth Social id, with its timestamp inside the window. A post deleted after it was seen still counts.",
        "What does not count: replies, and posts outside the window.",
        `Deadline: by date. Trading stops when the count reaches ${threshold} (then Yes is proposed at once) or at the end of the window. Otherwise the result is proposed 20 minutes after the window ends (the mirror's lag), and a 2 hour challenge window follows in which position holders can dispute it.`,
        "If the count is not reached by the deadline, the market resolves No.",
      ].join("\n\n"),
    }),
  },
  mention_count: {
    category: "Politics",
    horizonsSecs: [0], // the event sets the times
    defaultThreshold: 3,
    bounds: () => ({ min: 1, max: 100, step: 1 }),
    question: (name, threshold) => `Will ${name} be said at least ${threshold} times?`,
    binding: (i) => ({
      feed_source: "transcripts",
      metric: "mention_count",
      params: { query: i.name, tolerance: 0 },
    }),
    forEvent: (i, e, threshold) => {
      const word = (i.word ?? "").trim().toLowerCase();
      const speaker = e.subject ?? "Donald Trump";
      const end = eventEnd(e);
      const question = `Will ${speaker} say "${word}" at least ${threshold} times in ${e.title}?`;
      return {
        question,
        resolveAt: end,
        tradingClosesAt: e.startsAt - EVENT_CLOSE_BUFFER_SECS,
        binding: {
          feed_source: "transcripts",
          metric: "mention_count",
          params: {
            query: `${e.id}:${word}`,
            comparator: "gte",
            threshold,
            tolerance: 0,
            word,
            speaker,
            event_title: e.title,
            event_date: new Date(e.startsAt * 1000).toISOString().slice(0, 10),
            event_end: end,
            scheduled_event_id: Number(e.id),
          },
        },
        rules: {
          kind: "mention_count",
          deadlineKind: "scheduled_event",
          cancelRule: "resolve_no",
          rulesText: [
            question,
            `Resolves Yes if ${speaker} says "${word}" at least ${threshold} times in ${e.title} (starting ${easternTime(e.startsAt)}), otherwise No.`,
            "Counting: the transcript's words in lower case, split on anything that is not a letter or a digit (a hyphen splits). The word counts with its plural (s, es) and its possessive ('s, s'), never another form or a compound (\"warfare\" is not \"war\"). A phrase counts as consecutive words. Only the speaker's own words count.",
            "Sources, in order: the Roll Call Factbase transcript (speaker segmented), then the captions of a full speech upload on YouTube. The same outcome on both is proposed; different outcomes go to the admin. Without a full speech upload 6 hours after the event, Factbase alone counts; without Factbase at half the grace, the captions alone count. A transcript counts once two fetches an hour apart match.",
            "Deadline: the event. Trading stops 5 minutes before it starts, and at once if the start moves earlier. The result is proposed once a stable transcript exists, and a 2 hour challenge window follows in which position holders can dispute it.",
            "If the event is cancelled or moved past the resolve time, the market resolves No.",
          ].join("\n\n"),
        },
      };
    },
  },
};

export const isOracleTemplate = (id: string): id is OracleTemplateId =>
  Object.prototype.hasOwnProperty.call(ORACLE_TEMPLATES, id);

/** Trading closes a twenty fourth of the horizon before resolve, between 5 minutes
 * and 1 hour (the same rule as apps/engine/src/publish.rs trading_close_for). */
export function tradingCloseFor(resolveAt: number, nowS: number): number {
  const horizon = Math.max(resolveAt - nowS, 0);
  return resolveAt - Math.min(Math.max(Math.floor(horizon / 24), 300), 3_600);
}

export type Validation =
  | {
      ok: true;
      question: string;
      category: string;
      binding: Binding;
      /** "Yes"/"No", or one label per range bucket. */
      outcomes: string[];
      resolveAt: number;
      tradingClosesAt: number;
      /** An event market's kind and rules (spec 0017). */
      event?: EventRules;
    }
  | { ok: false; error: string };

const onStep = (v: number, b: Bounds) =>
  Math.abs(Math.round((v - b.min) / b.step) * b.step + b.min - v) < b.step * 1e-6;

/** Server side validation of a create request (spec 0009 AC-3): only typed params,
 * inside the template's bounds; everything else is derived here, never taken from the client. */
/** A counted word or phrase: 1 to 3 words of letters, digits, hyphens or apostrophes. */
export const MENTION_WORD = /^[\p{L}\p{N}'’-]+( [\p{L}\p{N}'’-]+){0,2}$/u;
/** The engine opens a market only with at least 10 minutes of trading left (publish.rs). */
export const MIN_TRADING_SECS = 600;

export function validateCreate(
  i: CreateInput,
  nowS: number,
  price: number | null,
  event: EventInfo | null = null,
): Validation {
  const t = ORACLE_TEMPLATES[i.template];
  if (!t)
    return {
      ok: false,
      error: "This kind of market cannot be created: no data source resolves it.",
    };
  if (t.forEvent) {
    if (!event) return { ok: false, error: "Pick an upcoming event." };
    if (event.status !== "scheduled" && event.status !== "postponed")
      return { ok: false, error: "This event is not upcoming any more." };
    const word = (i.word ?? "").trim();
    if (!MENTION_WORD.test(word) || word.length > 40)
      return { ok: false, error: "Give a word or a short phrase (up to 3 words)." };
    const b = t.bounds(null)!;
    if (!Number.isInteger(i.threshold) || i.threshold < b.min || i.threshold > b.max)
      return { ok: false, error: `The count must be a whole number from ${b.min} to ${b.max}.` };
    const f = t.forEvent({ ...i, word }, event, i.threshold);
    if (f.tradingClosesAt - nowS < MIN_TRADING_SECS)
      return { ok: false, error: "This event starts too soon for a market." };
    return {
      ok: true,
      question: f.question,
      category: t.category,
      binding: f.binding,
      outcomes: ["Yes", "No"],
      resolveAt: f.resolveAt,
      tradingClosesAt: f.tradingClosesAt,
      event: f.rules,
    };
  }
  const name = i.name.trim();
  if (!name || name.length > 120)
    return { ok: false, error: "The market needs a name (at most 120 characters)." };
  if (
    !Number.isFinite(i.latitude) ||
    !Number.isFinite(i.longitude) ||
    Math.abs(i.latitude) > 90 ||
    Math.abs(i.longitude) > 180
  ) {
    return { ok: false, error: "The location is not valid." };
  }
  if (!t.horizonsSecs.includes(i.horizonSecs))
    return { ok: false, error: "Pick one of the offered resolve times." };
  if (i.template === "quotes" && price !== null && price < MIN_PRICE) {
    return { ok: false, error: "This instrument's price is too small for a price market." };
  }
  const bounds = t.bounds(price);
  if (!bounds)
    return {
      ok: false,
      error: "No live price for this instrument right now; try again in a minute.",
    };
  const inBounds = (v: number) =>
    Number.isFinite(v) && v >= bounds.min && v <= bounds.max && onStep(v, bounds);
  const ranged = i.boundaries !== undefined;
  if (ranged) {
    const b = i.boundaries!;
    if (!t.ranges) return { ok: false, error: "This kind of market is yes/no only." };
    if (b.length < 2 || b.length > MAX_BOUNDARIES)
      return {
        ok: false,
        error: `A range market needs 2 to ${MAX_BOUNDARIES} boundaries (3 to 8 outcomes).`,
      };
    if (!b.every(inBounds) || !b.every((v, k) => k === 0 || v > b[k - 1]!)) {
      return {
        ok: false,
        error: `Boundaries must rise, each between ${bounds.min} and ${bounds.max} in steps of ${bounds.step}.`,
      };
    }
  } else if (!inBounds(i.threshold)) {
    return {
      ok: false,
      error: `The threshold must be between ${bounds.min} and ${bounds.max} in steps of ${bounds.step}.`,
    };
  }
  const window = t.window?.(i, nowS);
  const resolveAt = window ? window.end : nowS + i.horizonSecs;
  const tradingClosesAt = window
    ? window.end
    : (t.tradingClose?.(resolveAt, nowS) ?? tradingCloseFor(resolveAt, nowS));
  // A stock's price freezes when its exchange closes: trading must stop and the
  // market resolve inside one session, or the result is known while trading is open.
  if (i.kind === "stock" && !(usSessionOpen(tradingClosesAt) && usSessionOpen(resolveAt))) {
    return {
      ok: false,
      error:
        "The stock exchange is closed at this resolve time, so the price would be fixed while trading is still open. Pick another resolve time.",
    };
  }
  // Exactly on the step grid: a count is an integer the engine can compare exactly.
  const shown = i.label?.trim() || name;
  if (ranged && t.ranges) {
    const boundaries = i.boundaries!.map((v) => snap(v, bounds.step, bounds.min));
    const base = t.binding({ ...i, name, threshold: boundaries[0]! }, nowS, resolveAt);
    return {
      ok: true,
      question: t.ranges.question(shown, resolveAt),
      category: t.category,
      binding: withBuckets(base, boundaries, t.ranges.scale),
      outcomes: t.ranges.labels(boundaries),
      resolveAt,
      tradingClosesAt,
    };
  }
  const threshold = snap(i.threshold, bounds.step, bounds.min);
  const question = t.question(shown, threshold, resolveAt);
  return {
    ok: true,
    question,
    category: t.category,
    binding: t.binding({ ...i, name, threshold }, nowS, resolveAt),
    outcomes: ["Yes", "No"],
    resolveAt,
    tradingClosesAt,
    event: window && t.event ? t.event(question, threshold, window) : undefined,
  };
}

/** The deterministic market id the engine opens for a draft (publish.rs MARKET_ID_BASE + id). */
export const marketIdForDraft = (draftId: bigint): bigint => (1n << 52n) + draftId;

/** The templates a clicked map event offers (spec 0019 AC-11), first the default;
 * with the yes/no and ranges shapes each event has 2 or 3 ways to ask. */
export const TEMPLATE_CHOICES: Partial<Record<string, { id: OracleTemplateId; label: string }[]>> =
  {
    quakes: [
      { id: "quakes", label: "A strong quake" },
      { id: "quake_count", label: "How many quakes" },
    ],
  };

/** How far apart two markets of a source may sit and still ask the same thing (km);
 * null: the subject is the query itself (an instrument). */
const DUPLICATE_RADIUS_KM: Record<string, number | null> = {
  quotes: null,
  usgs: 500,
  firms: 100,
  adsb: 185,
};

/** An open market as the duplicate check sees it. */
export interface OpenMarket {
  marketId: string;
  question: string;
  feedSource: string;
  metric: string | null;
  query: string | null;
  latitude: number | null;
  longitude: number | null;
  resolveAt: number;
  tradingClosesAt: number;
}

const km = (aLat: number, aLon: number, bLat: number, bLon: number) => {
  const r = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * r) / 2) ** 2 +
    Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** A USGS query's magnitude floor: an M5+ market and an M4+ count ask different things. */
const minMagnitude = (q: string | null) => /minmagnitude=([\d.]+)/.exec(q ?? "")?.[1] ?? null;

/** An open market that already asks this (spec 0019 AC-11): the same source and
 * metric, still trading, about the same instrument (or quake floor) and within the
 * source's radius, resolving within a quarter of the requested horizon (at least an
 * hour) of the new resolve time. The nearest in time wins. Pure. */
export function findDuplicate(
  binding: Binding,
  at: { latitude: number; longitude: number },
  resolveAt: number,
  horizonSecs: number,
  nowS: number,
  open: OpenMarket[],
): OpenMarket | null {
  const source = binding.feed_source;
  if (!(source in DUPLICATE_RADIUS_KM)) return null;
  const radius = DUPLICATE_RADIUS_KM[source] ?? null;
  const slack = Math.max(HOUR, horizonSecs / 4);
  const hits = open.filter((m) => {
    if (m.feedSource !== source || m.metric !== binding.metric || m.tradingClosesAt <= nowS)
      return false;
    if (Math.abs(m.resolveAt - resolveAt) > slack) return false;
    if (radius === null)
      return (m.query ?? "").toLowerCase() === binding.params.query.toLowerCase();
    if (source === "usgs" && minMagnitude(m.query) !== minMagnitude(binding.params.query))
      return false;
    return (
      m.latitude !== null &&
      m.longitude !== null &&
      km(at.latitude, at.longitude, m.latitude, m.longitude) <= radius
    );
  });
  hits.sort((a, b) => Math.abs(a.resolveAt - resolveAt) - Math.abs(b.resolveAt - resolveAt));
  return hits[0] ?? null;
}
