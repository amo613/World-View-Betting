import { describe, expect, it } from "vitest";
import { cardFields, trackKind } from "./card-fields";

describe("map card field sets (spec 0016 AC-15): the ingest props keys, in order", () => {
  it("a flight shows callsign, kind, type, registration, altitude, speed and heading from the ingest keys", () => {
    const rows = cardFields("flights", {
      reg: "N458QS",
      kind: "Civil",
      type: "E55P",
      gs_kt: 274,
      alt_ft: 7625,
      source: "adsb.lol",
      heading: 326,
      callsign: "EJA458",
      military: 0,
    });
    expect(rows.map((r) => r.key)).toEqual([
      "callsign",
      "military",
      "type",
      "reg",
      "alt_ft",
      "gs_kt",
      "heading",
    ]);
    expect(rows.find((r) => r.key === "military")?.value).toBe("civil");
    expect(rows.find((r) => r.key === "alt_ft")?.value).toBe("7,625 ft");
    expect(rows.find((r) => r.key === "heading")?.value).toBe("326°");
  });

  it("a ship formats speed, course and the observed time; missing keys are skipped", () => {
    const rows = cardFields("ships", {
      name: "LET IT BE",
      ship_type: "Pleasure craft",
      flag: "GR",
      mmsi: 237810700,
      sog_kt: 0,
      cog: 360,
      heading: null,
      destination: "ALIMOS",
      nearest_port: "Piraeus",
      observed_at: 1_790_094_827,
    });
    expect(rows.map((r) => r.key)).toEqual([
      "name",
      "ship_type",
      "flag",
      "mmsi",
      "sog_kt",
      "cog",
      "destination",
      "nearest_port",
      "observed_at",
    ]);
    expect(rows.find((r) => r.key === "observed_at")?.value).toMatch(/2026 .* UTC$/);
  });

  it("quakes, fires and air quality carry their units", () => {
    expect(
      cardFields("quakes", {
        mag: 2.5,
        depth_km: 7.8,
        place: "33 km WSW of Mentone, Texas",
        time: 1_790_093_241,
        url: "u",
      }).map((r) => r.value),
    ).toEqual(["M 2.5", "7.8 km", "33 km WSW of Mentone, Texas", expect.stringMatching(/UTC$/)]);
    expect(
      cardFields("fires", {
        confidence: 0.6,
        frp_mw: 1.6,
        satellite: "N20",
        acq_time: "2026-09-22T14:20:00Z",
      }).map((r) => r.value),
    ).toEqual(["60%", "1.6 MW", "N20", "2026-09-22 14:20:00 UTC"]);
    expect(
      cardFields("airquality", {
        city: "Beijing",
        pm25: 76.6,
        us_aqi: 163,
        category: "Unhealthy",
      }).map((r) => r.value),
    ).toEqual(["Beijing", "163", "Unhealthy", "76.6 µg/m³"]);
  });

  it("a UCDP conflict point shows its violence type, sides, deaths, place, dates and source (spec 0017 AC-30)", () => {
    const rows = cardFields("conflict", {
      source: "UCDP GED",
      event_type: "State based conflict",
      actors: "Government of Nigeria vs IS",
      place: "Wulgo town, Borno State",
      dyad: "Government of Nigeria - IS",
      deaths: "12 (10 to 15)",
      deaths_best: 12,
      civilians: 0,
      location_precision: "exact location",
      dates: "2025-08-21",
      date_precision: "exact day",
      headline: "Troops repel attack in Borno",
      office: "Zagazola; Vanguard",
      source_date: "2025-08-21; 2025-08-23",
      sources: 2,
      month: "2025-08",
    });
    expect(rows.map((r) => r.key)).toEqual([
      "event_type",
      "actors",
      "place",
      "dyad",
      "deaths",
      "civilians",
      "location_precision",
      "dates",
      "date_precision",
      "headline",
      "office",
      "source_date",
      "sources",
    ]);
    // A GDELT point keeps its own rows only.
    expect(
      cardFields("conflict", {
        event_type: "Material conflict",
        actors: "A / B",
        place: "X",
        articles: 3,
        goldstein: -5,
        source: "GDELT Events",
      }).map((r) => r.key),
    ).toEqual(["event_type", "actors", "place", "articles", "goldstein"]);
  });

  it("a quote pin shows symbol, name, price, change and agreeing sources", () => {
    const rows = cardFields("quotes", {
      symbol: "nvda",
      name: "NVIDIA",
      price: 181.25,
      change_pct: -1.234,
      sources_agreeing: 3,
      instrument_id: "5",
    });
    expect(rows.map((r) => r.value)).toEqual(["NVDA", "NVIDIA", "181.25", "-1.23%", "3"]);
  });

  it("static infrastructure shows name, kind and the bundled notes; unknown layers show nothing", () => {
    expect(
      cardFields("bases", {
        name: "Naval Base Norfolk",
        detail: "USA; largest naval base in the world (Virginia).",
      }).map((r) => r.label),
    ).toEqual(["Name", "Notes"]);
    expect(cardFields("instability", { score: 71 })).toEqual([]);
  });

  it("only flights and satellites offer a track", () => {
    expect(trackKind("flights")).toBe("history");
    expect(trackKind("satellites")).toBe("orbit");
    expect(trackKind("ships")).toBeNull();
  });
});
