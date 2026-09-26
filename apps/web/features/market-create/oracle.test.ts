import { describe, expect, it } from "vitest";
import {
  ORACLE_TEMPLATES,
  easternDay,
  easternDayLabel,
  findDuplicate,
  isOracleTemplate,
  marketIdForDraft,
  priceThreshold,
  tradingCloseFor,
  usSessionOpen,
  validateCreate,
  type CreateInput,
  type OpenMarket,
} from "./oracle";

const NOW = 1_790_150_400; // 2026-09-23T08:00:00Z
const input = (over: Partial<CreateInput> = {}): CreateInput => ({
  template: "quakes",
  name: "Tokyo",
  latitude: 35.68,
  longitude: 139.69,
  threshold: 5,
  horizonSecs: 86_400,
  ...over,
});

describe("market creation templates (spec 0009): only what a data source measures", () => {
  it("offers exactly the templates an engine adapter resolves", () => {
    expect(Object.keys(ORACLE_TEMPLATES).sort()).toEqual([
      "fires",
      "flights",
      "mention_count",
      "quake_count",
      "quakes",
      "quotes",
      "truth_posts",
    ]);
    for (const id of [
      "conflict",
      "news",
      "ships",
      "instability",
      "cables",
      "satellites",
      "airquality",
    ])
      expect(isOracleTemplate(id)).toBe(false);
  });

  it("a quake market binds to the USGS count within 500 km over the market's own window", () => {
    const v = validateCreate(input(), NOW, null);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.binding.feed_source).toBe("usgs");
    expect(v.binding.params).toMatchObject({ comparator: "gte", threshold: 1, tolerance: 0 });
    expect(v.binding.params.query).toBe(
      "minmagnitude=5.0&starttime=2026-09-23T08:00:00Z&endtime=2026-09-24T08:00:00Z&latitude=35.68&longitude=139.69&maxradiuskm=500",
    );
    expect(v.question).toBe(
      "Will a magnitude 5.0+ earthquake be recorded within 500 km of Tokyo before Sep 24, 2026, 08:00 UTC?",
    );
    expect(v.resolveAt).toBe(NOW + 86_400);
    expect(v.tradingClosesAt).toBe(NOW + 86_400 - 3_600);
  });

  it("a price market binds the symbol with the threshold in e6 and a 0.5 % sample tolerance", () => {
    const v = validateCreate(
      input({ template: "quotes", name: "NVDA", threshold: 230 }),
      NOW,
      227.4,
    );
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.binding).toEqual({
      feed_source: "quotes",
      metric: "price",
      params: { query: "NVDA", comparator: "gt", threshold: 230_000_000, tolerance: 1_150_000 },
    });
    expect(v.question).toContain("Will NVDA trade above $230 on");
    // The question names an instrument by its display name; the binding keeps the symbol.
    const named = validateCreate(
      input({ template: "quotes", name: "bitcoin", label: "Bitcoin", threshold: 88_200 }),
      NOW,
      86_664.31,
    );
    expect(named.ok && named.question).toBe(
      "Will Bitcoin trade above $88,200 on Sep 24, 2026, 08:00 UTC?",
    );
    expect(named.ok && named.binding.params.query).toBe("bitcoin");
  });

  it("refuses a price market without a live price, and thresholds outside the band or off the step", () => {
    expect(
      validateCreate(input({ template: "quotes", name: "NVDA", threshold: 230 }), NOW, null),
    ).toMatchObject({ ok: false });
    expect(
      validateCreate(input({ template: "quotes", name: "NVDA", threshold: 1_000 }), NOW, 227.4),
    ).toMatchObject({ ok: false });
    expect(validateCreate(input({ threshold: 5.05 }), NOW, null)).toMatchObject({ ok: false });
    expect(validateCreate(input({ threshold: 9.5 }), NOW, null)).toMatchObject({ ok: false });
  });

  it("refuses a resolve time the template does not offer, an empty name and a bad location", () => {
    expect(validateCreate(input({ horizonSecs: 60 }), NOW, null)).toMatchObject({ ok: false });
    expect(validateCreate(input({ name: "  " }), NOW, null)).toMatchObject({ ok: false });
    expect(validateCreate(input({ latitude: 95 }), NOW, null)).toMatchObject({ ok: false });
  });

  it("fires bind to a ~100 km box and flights to a 100 nm circle, both counted", () => {
    const f = validateCreate(
      input({ template: "fires", threshold: 50, horizonSecs: 2 * 86_400 }),
      NOW,
      null,
    );
    expect(f.ok && f.binding.feed_source).toBe("firms");
    // The 24 hour window before resolve is pinned by its end, and trading stops when it opens.
    const [box, end] = (f.ok ? f.binding.params.query : "").split(";end=");
    expect(box!.split(",").map(Number)).toEqual([138.582, 34.78, 140.798, 36.58]);
    expect(Number(end)).toBe(NOW + 2 * 86_400);
    expect(f.ok && f.tradingClosesAt).toBe(NOW + 86_400);
    // A one day fires market would have no trading period at all.
    expect(
      validateCreate(input({ template: "fires", threshold: 50, horizonSecs: 86_400 }), NOW, null),
    ).toMatchObject({ ok: false });
    const a = validateCreate(
      input({ template: "flights", threshold: 200, horizonSecs: 3_600 }),
      NOW,
      null,
    );
    expect(a.ok && a.binding).toEqual({
      feed_source: "adsb",
      metric: "aircraft_count",
      params: { query: "35.68,139.69,100", comparator: "gt", threshold: 200, tolerance: 20 },
    });
  });

  it("keeps price thresholds within 5 % of the live price, and refuses sub cent instruments", () => {
    const b = priceThreshold(227.4); // step 1
    expect([b.min, b.max, b.default]).toEqual([217, 238, 227]);
    expect(
      validateCreate(input({ template: "quotes", name: "NVDA", threshold: 238 }), NOW, 227.4),
    ).toMatchObject({ ok: true });
    expect(
      validateCreate(input({ template: "quotes", name: "NVDA", threshold: 250 }), NOW, 227.4),
    ).toMatchObject({ ok: false });
    expect(priceThreshold(0.1015).step).toBe(0.001); // no cent floor: DOGE keeps a fine grid
    expect(
      validateCreate(
        input({ template: "quotes", name: "shiba-inu", threshold: 0 }),
        NOW,
        0.0000125,
      ),
    ).toMatchObject({
      ok: false,
      error: "This instrument's price is too small for a price market.",
    });
  });

  it("snaps a count threshold onto its step, so the engine gets an integer", () => {
    const v = validateCreate(
      input({ template: "flights", threshold: 200.000009, horizonSecs: 3_600 }),
      NOW,
      null,
    );
    expect(v.ok && v.binding.params.threshold).toBe(200);
  });

  it("lets a stock market stop trading and resolve only inside a New York session", () => {
    // 2026-09-23 08:00 UTC is 04:00 in New York: closed.
    const stock = input({ template: "quotes", name: "NVDA", threshold: 230, kind: "stock" });
    expect(validateCreate(stock, NOW, 227.4)).toMatchObject({ ok: false });
    // Wednesday 15:00 UTC (11:00 New York) plus one day: Thursday 11:00, closing 10:00. Open.
    const wed = NOW + 7 * 3_600;
    expect(validateCreate(stock, wed, 227.4)).toMatchObject({ ok: true });
    // Friday plus one day is Saturday: closed.
    expect(validateCreate(stock, wed + 2 * 86_400, 227.4)).toMatchObject({ ok: false });
    expect(usSessionOpen(Date.UTC(2026, 10, 26, 15) / 1000)).toBe(false); // Thanksgiving
  });

  it("closes trading before resolve by a twenty fourth of the horizon, within 5 min and 1 h", () => {
    expect(tradingCloseFor(NOW + 3_600, NOW)).toBe(NOW + 3_600 - 300);
    expect(tradingCloseFor(NOW + 86_400, NOW)).toBe(NOW + 86_400 - 3_600);
  });

  it("derives the market id the engine opens for a draft", () => {
    expect(marketIdForDraft(7n)).toBe(4_503_599_627_370_503n);
  });
});

describe("truth_posts, the first event market (spec 0017 AC-2, AC-8, AC-28)", () => {
  const truth = (over: Partial<CreateInput> = {}): CreateInput => ({
    template: "truth_posts",
    name: "Donald J. Trump",
    latitude: 38.8977,
    longitude: -77.0365,
    threshold: 15,
    horizonSecs: 0,
    ...over,
  });

  it("counts a US Eastern day, daylight saving time included", () => {
    // 2026-09-24T13:18:56Z lies in the EDT day Sep 24 (04:00Z to 04:00Z).
    expect(easternDay(1_790_255_936)).toEqual({ start: 1_790_222_400, end: 1_790_308_800 });
    // Nov 1, 2026 ends daylight saving time: a 25 hour day.
    const fall = easternDay(1_793_550_000);
    expect(fall).toEqual({ start: 1_793_505_600, end: 1_793_595_600 });
    // Mar 8, 2026 starts it: a 23 hour day.
    expect(easternDay(1_772_990_000)).toEqual({ start: 1_772_946_000, end: 1_773_028_800 });
    expect(easternDayLabel(fall.end - 1)).toBe("Nov 1, 2026");
  });

  it("binds the mirror's count over the day with the window and trades until its end", () => {
    const v = validateCreate(truth({ horizonSecs: 86_400 }), NOW, null);
    if (!v.ok) throw new Error(v.error);
    // NOW is Sep 23 04:00 ET, so "tomorrow" is the Eastern day Sep 24.
    expect(v.resolveAt).toBe(1_790_308_800);
    expect(v.tradingClosesAt).toBe(v.resolveAt);
    expect(v.question).toBe(
      "Will Trump post at least 15 times on Truth Social on Sep 24, 2026 (US Eastern)?",
    );
    expect(v.outcomes).toEqual(["Yes", "No"]);
    expect(v.binding).toEqual({
      feed_source: "truthsocial_mirror",
      metric: "post_count",
      params: {
        query: "1790222400..1790308800",
        comparator: "gte",
        threshold: 15,
        tolerance: 0,
        window_start: 1_790_222_400,
        window_end: 1_790_308_800,
        tz: "America/New_York",
      },
    });
    expect(v.event?.kind).toBe("truth_posts");
    expect(v.event?.deadlineKind).toBe("by_date");
    expect(v.event?.cancelRule).toBe("resolve_no");
    expect(v.event?.rulesText).toContain("replies");
    expect(v.event?.rulesText).toContain("at least 15 posts");
  });

  it("keeps thresholds whole and offers only today and the next two days", () => {
    expect(validateCreate(truth({ threshold: 0 }), NOW, null).ok).toBe(false);
    expect(validateCreate(truth({ threshold: 101 }), NOW, null).ok).toBe(false);
    expect(validateCreate(truth({ horizonSecs: 3 * 86_400 }), NOW, null).ok).toBe(false);
    expect(validateCreate(truth({ boundaries: [5, 10] }), NOW, null).ok).toBe(false);
    // A data market carries no event rules.
    const q = validateCreate(input(), NOW, null);
    expect(q.ok && q.event).toBeUndefined();
  });
});

describe("mention_count, words in a speech (spec 0017 AC-3, AC-7)", () => {
  const speech = {
    id: "12",
    kind: "speech" as const,
    title: "the UN General Assembly speech",
    subject: "Donald Trump",
    startsAt: NOW + 86_400,
    endsAt: NOW + 86_400 + 3_600,
    latitude: 40.7489,
    longitude: -73.968,
    country: "US",
    status: "scheduled" as const,
    source: "admin",
    externalRef: "https://www.whitehouse.gov/briefings-statements/schedule",
  };
  const mention = (over: Partial<CreateInput> = {}): CreateInput => ({
    template: "mention_count",
    name: speech.title,
    latitude: speech.latitude,
    longitude: speech.longitude,
    threshold: 3,
    horizonSecs: 0,
    eventId: "12",
    word: "Iran",
    ...over,
  });

  it("closes trading 5 minutes before the start and resolves at the end", () => {
    const v = validateCreate(mention(), NOW, null, speech);
    if (!v.ok) throw new Error(v.error);
    expect(v.tradingClosesAt).toBe(speech.startsAt - 300);
    expect(v.resolveAt).toBe(speech.endsAt);
    expect(v.question).toBe(
      'Will Donald Trump say "iran" at least 3 times in the UN General Assembly speech?',
    );
    expect(v.binding.params).toMatchObject({
      word: "iran",
      speaker: "Donald Trump",
      comparator: "gte",
      threshold: 3,
      scheduled_event_id: 12,
      event_end: speech.endsAt,
    });
    expect(v.event).toMatchObject({
      kind: "mention_count",
      deadlineKind: "scheduled_event",
      cancelRule: "resolve_no",
    });
    expect(v.event?.rulesText).toContain("plural");
  });

  it("an event without an end is taken to last two hours", () => {
    const v = validateCreate(mention(), NOW, null, { ...speech, endsAt: null });
    expect(v.ok && v.resolveAt).toBe(speech.startsAt + 7_200);
  });

  it("refuses no event, a past or soon event, a bad word and a bad count", () => {
    expect(validateCreate(mention(), NOW, null, null).ok).toBe(false);
    expect(validateCreate(mention(), NOW, null, { ...speech, status: "cancelled" }).ok).toBe(false);
    expect(validateCreate(mention(), NOW, null, { ...speech, startsAt: NOW + 600 }).ok).toBe(false);
    for (const word of ["", "a b c d", "war!", "x".repeat(41)])
      expect(validateCreate(mention({ word }), NOW, null, speech).ok).toBe(false);
    expect(validateCreate(mention({ word: "United Nations" }), NOW, null, speech).ok).toBe(true);
    expect(validateCreate(mention({ threshold: 0 }), NOW, null, speech).ok).toBe(false);
    expect(validateCreate(mention({ threshold: 2.5 }), NOW, null, speech).ok).toBe(false);
  });
});

describe("a second quake template and the duplicate check (spec 0019 AC-11)", () => {
  it("counts M4+ quakes near the place, as yes/no or ranges", () => {
    const v = validateCreate(input({ template: "quake_count", threshold: 3 }), NOW, null);
    if (!v.ok) throw new Error(v.error);
    expect(v.question).toContain("at least 3 earthquakes of magnitude 4.0+");
    expect(v.binding).toMatchObject({
      feed_source: "usgs",
      metric: "quake_count",
      params: { comparator: "gte", threshold: 3 },
    });
    expect(v.binding.params.query).toContain("minmagnitude=4.0&");
    const r = validateCreate(input({ template: "quake_count", boundaries: [2, 5] }), NOW, null);
    if (!r.ok) throw new Error(r.error);
    expect(r.outcomes).toEqual(["Fewer than 2", "2 to 4", "5 or more"]);
  });

  const open = (over: Partial<OpenMarket> = {}): OpenMarket => ({
    marketId: "4503599627370900",
    question: "Will a magnitude 5.0+ earthquake be recorded within 500 km of Tokyo?",
    feedSource: "usgs",
    metric: "quake_count",
    query: "minmagnitude=5.0&starttime=x&endtime=y&latitude=35.68&longitude=139.69&maxradiuskm=500",
    latitude: 35.68,
    longitude: 139.69,
    resolveAt: NOW + 86_400,
    tradingClosesAt: NOW + 86_000,
    ...over,
  });

  it("finds an open market of the same template nearby within the horizon", () => {
    const v = validateCreate(input({ latitude: 35.0, longitude: 139.0 }), NOW, null);
    if (!v.ok) throw new Error(v.error);
    const at = { latitude: 35.0, longitude: 139.0 };
    expect(findDuplicate(v.binding, at, v.resolveAt, 86_400, NOW, [open()])?.marketId).toBe(
      "4503599627370900",
    );
    // Another magnitude floor, another question.
    expect(
      findDuplicate(v.binding, at, v.resolveAt, 86_400, NOW, [
        open({ query: "minmagnitude=4.0&maxradiuskm=500" }),
      ]),
    ).toBeNull();
    // Too far away, too far apart in time, or no longer trading.
    expect(
      findDuplicate(v.binding, at, v.resolveAt, 86_400, NOW, [
        open({ latitude: 43.06, longitude: 141.35 }),
      ]),
    ).toBeNull();
    expect(
      findDuplicate(v.binding, at, v.resolveAt, 86_400, NOW, [
        open({ resolveAt: NOW + 3 * 86_400 }),
      ]),
    ).toBeNull();
    expect(
      findDuplicate(v.binding, at, v.resolveAt, 86_400, NOW, [open({ tradingClosesAt: NOW - 1 })]),
    ).toBeNull();
  });

  it("matches a price market by its instrument, not its place", () => {
    const binding = {
      feed_source: "quotes",
      metric: "price",
      params: { query: "BTC", comparator: "gt" as const, threshold: 1, tolerance: 0 },
    };
    const btc = open({
      feedSource: "quotes",
      metric: "price",
      query: "btc",
      latitude: 0,
      longitude: 0,
    });
    expect(
      findDuplicate(binding, { latitude: 50, longitude: 8 }, NOW + 86_400, 86_400, NOW, [btc]),
    ).toBe(btc);
    expect(
      findDuplicate(binding, { latitude: 50, longitude: 8 }, NOW + 86_400, 86_400, NOW, [
        { ...btc, query: "ETH" },
      ]),
    ).toBeNull();
  });
});
