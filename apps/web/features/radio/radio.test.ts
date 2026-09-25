import { describe, expect, it } from "vitest";
import {
  hostOf,
  isAllowedCatalogHost,
  isPlayableStation,
  RADIO_BROWSER_HOST_SUFFIX,
} from "./guard";
import { clusterStations, haversineKm, nearHere } from "./near";
import type { Station } from "./types";

const station = (over: Partial<Station> & Pick<Station, "uuid" | "lat" | "lon">): Station => ({
  name: over.uuid,
  country: "Testland",
  url: "https://s.example/stream",
  favicon: null,
  hasGeo: true,
  https: true,
  ...over,
});

describe("host allow-list guard (AC-5)", () => {
  it("parses the host out of a url", () => {
    expect(hostOf("https://de1.api.radio-browser.info:443/json/servers")).toBe(
      "de1.api.radio-browser.info",
    );
    expect(hostOf("not a url")).toBeNull();
  });

  it("allows only https api.radio-browser.info subdomains", () => {
    expect(isAllowedCatalogHost(`https://de1.${RADIO_BROWSER_HOST_SUFFIX}/json/stations`)).toBe(
      true,
    );
    expect(isAllowedCatalogHost(`https://${RADIO_BROWSER_HOST_SUFFIX}/json/stations`)).toBe(true);
    expect(isAllowedCatalogHost("http://de1.api.radio-browser.info/json/stations")).toBe(false); // not https
    expect(isAllowedCatalogHost("https://evil.example.com/json/stations")).toBe(false); // wrong host
    expect(isAllowedCatalogHost("https://api.radio-browser.info.evil.com/x")).toBe(false); // suffix spoof
  });
});

describe("playability filter (AC-1, AC-7)", () => {
  it("requires https, geo info, and a non-empty stream url", () => {
    expect(isPlayableStation(station({ uuid: "a", lat: 0, lon: 0 }))).toBe(true);
    expect(isPlayableStation(station({ uuid: "b", lat: 0, lon: 0, https: false }))).toBe(false);
    expect(isPlayableStation(station({ uuid: "c", lat: 0, lon: 0, hasGeo: false }))).toBe(false);
    expect(isPlayableStation(station({ uuid: "d", lat: 0, lon: 0, url: "" }))).toBe(false);
  });
});

describe("near here (AC-3)", () => {
  const stations: Station[] = [
    station({ uuid: "berlin", lat: 52.52, lon: 13.4 }),
    station({ uuid: "munich", lat: 48.14, lon: 11.58 }),
    station({ uuid: "nyc", lat: 40.71, lon: -74.0 }),
    station({ uuid: "http_only", lat: 52.5, lon: 13.4, https: false }),
  ];

  it("measures great-circle distance", () => {
    expect(Math.round(haversineKm(0, 0, 0, 1))).toBe(111); // ~111km per degree at the equator
  });

  it("returns the closest playable stations within the radius, nearest first", () => {
    const near = nearHere(stations, 52.52, 13.4, 600, 10).map((n) => n.station.uuid);
    expect(near).toEqual(["berlin", "munich"]);
  });

  it("respects the limit", () => {
    const near = nearHere(stations, 52.52, 13.4, 10_000, 1);
    expect(near).toHaveLength(1);
    expect(near[0]?.station.uuid).toBe("berlin");
  });
});

describe("grid clustering (AC-1)", () => {
  it("groups nearby stations into one cell with a count and a centroid", () => {
    const stations: Station[] = [
      station({ uuid: "a", lat: 52.5, lon: 13.4 }),
      station({ uuid: "b", lat: 52.51, lon: 13.41 }),
      station({ uuid: "c", lat: -33.87, lon: 151.21 }),
    ];
    const clusters = clusterStations(stations, 5);
    expect(clusters).toHaveLength(2);
    const total = clusters.reduce((sum, c) => sum + c.count, 0);
    expect(total).toBe(3);
  });

  it("excludes non-playable stations from clustering", () => {
    const stations: Station[] = [station({ uuid: "a", lat: 0, lon: 0, https: false })];
    expect(clusterStations(stations, 5)).toHaveLength(0);
  });
});
